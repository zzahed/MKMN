// The Model Context Protocol client: JSON-RPC 2.0 over a transport, the handshake, the
// tool list and one tool call. It starts no process: the sidecar (src/sidecar/mcp.ts)
// spawns a stdio server and hands its pipes to `streamTransport`; an HTTP server is
// reached with `httpTransport`. Nothing here writes to this process's stdout.

import type { McpTool } from "../shared/mcp";

export const MCP_PROTOCOL_VERSION = "2025-06-18";
/** How long one request may take before it fails (a tool call can be slow; the handshake should not be). */
export const MCP_TIMEOUT_MS = 60_000;
/** A message bigger than this ends the connection: a server is not allowed to fill the sidecar's memory. */
export const MCP_MAX_MESSAGE = 8 * 1024 * 1024;

export interface McpTransport {
  send(message: object): Promise<void>;
  /** Every message the server sends (responses, notifications, requests). */
  onMessage(cb: (message: unknown) => void): void;
  /** The connection ended (the program exited, the stream closed). */
  onClose(cb: (reason: string) => void): void;
  close(): void;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

/** Splits newline-delimited JSON as it arrives in chunks. */
export class LineSplitter {
  private buf = "";
  constructor(private readonly onLine: (line: string) => void, private readonly onTooBig: () => void) {}
  push(chunk: string): void {
    this.buf += chunk;
    for (;;) {
      const i = this.buf.indexOf("\n");
      if (i < 0) break;
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (line) this.onLine(line);
    }
    if (this.buf.length > MCP_MAX_MESSAGE) { this.buf = ""; this.onTooBig(); }
  }
}

/** A transport over a child's pipes: one JSON message per line each way (the MCP stdio transport). */
export function streamTransport(io: {
  stdin: { write(s: string, cb?: (e?: Error | null) => void): unknown };
  stdout: { on(ev: "data", cb: (d: Buffer | string) => void): unknown; setEncoding?(e: "utf8"): unknown };
  onExit(cb: (reason: string) => void): void;
  kill(): void;
}): McpTransport {
  const listeners: ((m: unknown) => void)[] = [];
  const closers: ((r: string) => void)[] = [];
  let closed = false;
  const end = (reason: string) => {
    if (closed) return;
    closed = true;
    for (const c of closers) c(reason);
    io.kill();
  };
  const splitter = new LineSplitter((line) => {
    let msg: unknown;
    try { msg = JSON.parse(line); } catch { return; } // a stray log line on the server's stdout is not a message
    for (const l of listeners) l(msg);
  }, () => end("The server sent a message that is too large."));
  io.stdout.setEncoding?.("utf8");
  io.stdout.on("data", (d) => splitter.push(String(d)));
  io.onExit((reason) => end(reason));
  return {
    send: (message) => new Promise((resolve, reject) => {
      if (closed) { reject(new Error("The server is not running.")); return; }
      io.stdin.write(`${JSON.stringify(message)}\n`, (e) => (e ? reject(e) : resolve()));
    }),
    onMessage: (cb) => { listeners.push(cb); },
    onClose: (cb) => { closers.push(cb); },
    close: () => end("Closed."),
  };
}

/** The JSON messages in a text/event-stream body (each `data:` block is one message). */
export function sseMessages(body: string): unknown[] {
  const out: unknown[] = [];
  for (const block of body.replace(/\r\n/g, "\n").split("\n\n")) {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
    if (!data.trim()) continue;
    try { out.push(JSON.parse(data)); } catch { /* a keep-alive or a broken event */ }
  }
  return out;
}

/** A transport over Streamable HTTP: every message is a POST, the reply is JSON or an event stream. */
export function httpTransport(url: string, o: { headers?: Record<string, string>; fetchFn?: typeof fetch } = {}): McpTransport {
  const fetchFn = o.fetchFn ?? fetch;
  const listeners: ((m: unknown) => void)[] = [];
  const closers: ((r: string) => void)[] = [];
  let session: string | null = null;
  let closed = false;
  const deliver = (m: unknown) => { for (const l of listeners) l(m); };
  return {
    async send(message) {
      if (closed) throw new Error("The connection is closed.");
      const res = await fetchFn(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
          ...(session ? { "Mcp-Session-Id": session } : {}),
          ...(o.headers ?? {}),
        },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(MCP_TIMEOUT_MS),
      });
      const sid = res.headers.get("mcp-session-id");
      if (sid) session = sid;
      if (res.status === 202 || res.status === 204) return;
      if (res.status === 401 || res.status === 403) throw new Error(`The server refused the request (${res.status}): check its token.`);
      if (!res.ok) throw new Error(`The server answered ${res.status}.`);
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > MCP_MAX_MESSAGE) throw new Error("The server sent a message that is too large.");
      const text = await res.text();
      if (text.length > MCP_MAX_MESSAGE) throw new Error("The server sent a message that is too large.");
      const type = res.headers.get("content-type") ?? "";
      if (type.includes("text/event-stream")) { for (const m of sseMessages(text)) deliver(m); return; }
      if (!text.trim()) return;
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { throw new Error("The server's answer is not JSON."); }
      for (const m of Array.isArray(parsed) ? parsed : [parsed]) deliver(m);
    },
    onMessage: (cb) => { listeners.push(cb); },
    onClose: (cb) => { closers.push(cb); },
    close() {
      if (closed) return;
      closed = true;
      if (session) void fetchFn(url, { method: "DELETE", headers: { "Mcp-Session-Id": session, ...(o.headers ?? {}) }, signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
      for (const c of closers) c("Closed.");
    },
  };
}

type RpcMessage = { jsonrpc?: string; id?: number | string | null; method?: string; result?: unknown; error?: { code?: number; message?: string } };

/** One connection to one MCP server. */
export class McpClient {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closedReason: string | null = null;

  constructor(private readonly server: string, private readonly t: McpTransport, private readonly timeoutMs = MCP_TIMEOUT_MS) {
    t.onMessage((m) => this.receive(m as RpcMessage));
    t.onClose((reason) => {
      this.closedReason = reason;
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error(`The tool server stopped: ${reason}`)); }
      this.pending.clear();
    });
  }

  get closed(): boolean { return this.closedReason !== null; }

  private receive(m: RpcMessage): void {
    if (!m || typeof m !== "object") return;
    if (m.method && m.id !== undefined && m.id !== null) {
      // a request from the server (sampling, roots, elicitation): MKMN offers none of them
      void this.t.send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Not supported by this client." } }).catch(() => undefined);
      return;
    }
    if (typeof m.id !== "number") return; // a notification (progress, a changed list): nothing waits for it
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) p.reject(new Error(String(m.error.message ?? "The tool server reported an error.")));
    else p.resolve(m.result);
  }

  request(method: string, params?: object): Promise<unknown> {
    if (this.closedReason !== null) return Promise.reject(new Error(`The tool server stopped: ${this.closedReason}`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The tool server did not answer within ${Math.round(this.timeoutMs / 1000)} seconds.`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.t.send({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }).catch((e: Error) => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      });
    });
  }

  /** The handshake: initialize, then the initialized notification. */
  async initialize(clientVersion: string): Promise<void> {
    await this.request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "MKMN", version: clientVersion },
    });
    await this.t.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  /** Every tool the server offers (following its pages, at most 20 of them). */
  async listTools(): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = (await this.request("tools/list", cursor ? { cursor } : {})) as { tools?: unknown[]; nextCursor?: unknown } | null;
      for (const t of Array.isArray(r?.tools) ? r!.tools : []) {
        const x = t as { name?: unknown; description?: unknown; inputSchema?: unknown };
        if (typeof x?.name !== "string" || !x.name) continue;
        tools.push({ server: this.server, name: x.name, description: typeof x.description === "string" ? x.description : "", inputSchema: x.inputSchema ?? { type: "object" } });
      }
      cursor = typeof r?.nextCursor === "string" && r.nextCursor ? r.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools;
  }

  /** Calls one tool; the result as text. Throws when the server or the tool reports an error. */
  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const r = await this.request("tools/call", { name, arguments: args });
    const { text, isError } = toolResultText(r);
    if (isError) throw new Error(text || "The tool reported an error.");
    return text;
  }

  close(): void { this.t.close(); }
}

/** A tools/call result as text: text parts as they are, other parts named. */
export function toolResultText(r: unknown): { text: string; isError: boolean } {
  const x = (r ?? {}) as { content?: unknown; structuredContent?: unknown; isError?: unknown };
  const parts: string[] = [];
  for (const c of Array.isArray(x.content) ? x.content : []) {
    const p = c as { type?: unknown; text?: unknown; mimeType?: unknown; resource?: { uri?: unknown; text?: unknown }; uri?: unknown; name?: unknown };
    if (p.type === "text" && typeof p.text === "string") parts.push(p.text);
    else if (p.type === "resource" && p.resource) parts.push(typeof p.resource.text === "string" ? p.resource.text : `[resource ${String(p.resource.uri ?? "")}]`);
    else if (p.type === "resource_link") parts.push(`[link ${String(p.name ?? "")} ${String(p.uri ?? "")}]`.trim());
    else if (p.type === "image" || p.type === "audio") parts.push(`[${p.type} ${String(p.mimeType ?? "")}: not shown]`);
  }
  if (!parts.length && x.structuredContent !== undefined) parts.push(JSON.stringify(x.structuredContent));
  return { text: parts.join("\n"), isError: x.isError === true };
}
