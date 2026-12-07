// The local API: an OpenAI-compatible address other programs on this PC can call,
// answered by the local model MKMN runs on the NPU.
//
// Private by default: it listens only while the person turns it on, only on
// 127.0.0.1, and every request needs the install's key. A request from a web page
// (it carries an Origin header, or is a CORS preflight) is refused even with the
// key, and no Access-Control-* header is ever sent. The Host header must name the
// loopback address and this port, so a public name pointed at 127.0.0.1 (DNS
// rebinding) is refused too. Two routes: GET /v1/models and POST /v1/chat/completions.
//
// The model is reached through `open`, which the sidecar fills with the same path
// its own chats take (the runtime lease, then ensureServer: the one-engine handoff
// and the GenieX version gate). The person's own chats come first: `preempt`
// stops every answer in progress.

import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";

export const LOCAL_API_HOST = "127.0.0.1";
export const LOCAL_API_MAX_BODY = 4 * 1024 * 1024;
/** Seconds a busy answer asks the caller to wait before trying again. */
export const LOCAL_API_RETRY_SEC = 5;

export type LocalApiState = "off" | "listening" | "error";

export interface LocalApiStatus {
  state: LocalApiState;
  port: number | null;
  /** The base address a client is given ("http://127.0.0.1:18190/v1"), or null when off. */
  url: string | null;
  /** Why it is not listening, in one sentence, when state is "error". */
  error: string | null;
  /** Requests answered since it was turned on. */
  served: number;
}

/** A request that cannot be answered: its HTTP status, message and OpenAI error code. */
export class LocalApiError extends Error {
  constructor(public status: number, message: string, public code: string) { super(message); }
}

export interface OpenedModel {
  /** The model server's OpenAI base ("http://127.0.0.1:18181/v1"). */
  endpoint: string;
  /** The name the model server knows the model by. */
  served: string;
  release(): void;
}

export interface LocalApiDeps {
  /** The install's key, read for every request (a new key works at once). */
  key(): Promise<string>;
  /** The local models a caller may name. */
  models(): Promise<Array<{ id: string; name?: string }>>;
  /** Takes the NPU for one request and starts the model; throws LocalApiError (busy, unknown model). */
  open(model: string | undefined, signal: AbortSignal): Promise<OpenedModel>;
  fetchFn?: typeof fetch;
}

/** A new key: "mkmn-" and 32 random bytes in base64url. */
export function newLocalApiKey(): string {
  return `mkmn-${randomBytes(32).toString("base64url")}`;
}

/** Whether the Authorization header carries the key, compared in constant time. Every key has the
 *  same length (a random value, not a password), so checking the length first tells nothing. */
export function keyMatches(header: string | undefined, key: string): boolean {
  if (!key || typeof header !== "string") return false;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!m) return false;
  const given = Buffer.from(m[1], "utf8");
  const wanted = Buffer.from(key, "utf8");
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/** Whether the Host header names this server: the loopback address or localhost, on this port. */
export function hostAllowed(host: string | undefined, port: number): boolean {
  if (!host) return false;
  const h = host.trim().toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) { res.end(); return; }
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
  res.end(text);
}

function sendError(res: http.ServerResponse, status: number, message: string, code: string, headers: Record<string, string> = {}): void {
  const type = status === 401 ? "authentication_error" : status === 403 ? "permission_error" : status === 429 || status === 503 ? "server_busy" : status >= 500 ? "server_error" : "invalid_request_error";
  sendJson(res, status, { error: { message, type, code } }, headers);
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let n = 0;
    req.on("data", (b: Buffer) => {
      n += b.length;
      if (n > LOCAL_API_MAX_BODY) { reject(new LocalApiError(413, `The request is larger than ${LOCAL_API_MAX_BODY / 1024 / 1024} MB.`, "request_too_large")); req.resume(); return; }
      parts.push(b);
    });
    req.on("end", () => resolve(Buffer.concat(parts)));
    req.on("error", reject);
  });
}

/** Puts the caller's model name back in one server-sent line; other lines pass as they are. */
function renameLine(line: string, model: string): string {
  if (!line.startsWith("data:")) return line;
  const data = line.slice(5).trim();
  if (!data.startsWith("{")) return line;
  try {
    const j = JSON.parse(data) as Record<string, unknown>;
    if (typeof j.model === "string") j.model = model;
    return `data: ${JSON.stringify(j)}`;
  } catch { return line; }
}

export class LocalApi {
  private server: http.Server | null = null;
  private st: LocalApiStatus = { state: "off", port: null, url: null, error: null, served: 0 };
  private inFlight = new Set<AbortController>();

  constructor(private deps: LocalApiDeps) {}

  status(): LocalApiStatus { return { ...this.st }; }

  /** Starts listening on 127.0.0.1:port (a running server on another port is stopped first). */
  async start(port: number): Promise<LocalApiStatus> {
    if (this.server && this.st.port === port && this.st.state === "listening") return this.status();
    await this.stop();
    // the Host check uses the port actually bound (a request for port 0 gets one from the system)
    let bound = port;
    const server = http.createServer((req, res) => { void this.handle(req, res, bound); });
    server.headersTimeout = 30_000;
    server.requestTimeout = 0; // a long answer streams for minutes
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen({ host: LOCAL_API_HOST, port, exclusive: true }, () => { server.off("error", reject); resolve(); });
      });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const error = code === "EADDRINUSE" ? `Port ${port} is used by another program. Choose another port.` : code === "EACCES" ? `Windows does not allow port ${port}. Choose another port.` : `The local API could not start: ${(e as Error).message}`;
      this.st = { state: "error", port, url: null, error, served: 0 };
      return this.status();
    }
    this.server = server;
    const real = (server.address() as AddressInfo).port;
    bound = real;
    this.st = { state: "listening", port: real, url: `http://${LOCAL_API_HOST}:${real}/v1`, error: null, served: 0 };
    return this.status();
  }

  /** Stops listening and cuts every open connection: nothing answers afterwards. */
  async stop(): Promise<LocalApiStatus> {
    const s = this.server;
    this.server = null;
    this.preempt();
    if (s) {
      await new Promise<void>((resolve) => { s.close(() => resolve()); s.closeAllConnections(); });
    }
    this.st = { state: "off", port: null, url: null, error: null, served: 0 };
    return this.status();
  }

  /** Stops every answer in progress (the person's own chat needs the NPU). */
  preempt(): void {
    for (const ac of this.inFlight) ac.abort();
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse, port: number): Promise<void> {
    try {
      // web pages first: a CORS preflight or any request that names an Origin is refused before the key is read
      if (req.method === "OPTIONS" || req.headers.origin !== undefined) {
        return sendError(res, 403, "Requests from web pages are not accepted.", "origin_refused");
      }
      if (!hostAllowed(req.headers.host, port)) {
        return sendError(res, 403, "The Host header must be 127.0.0.1 or localhost on this port.", "host_refused");
      }
      if (!keyMatches(req.headers.authorization, await this.deps.key())) {
        return sendError(res, 401, "A valid API key is required: copy it from MKMN Settings, Developer, Local API.", "invalid_api_key", { "WWW-Authenticate": "Bearer" });
      }
      const url = (req.url ?? "/").split("?")[0].replace(/\/+$/, "");
      if (url === "/v1/models") {
        if (req.method !== "GET") return sendError(res, 405, "Use GET.", "method_not_allowed", { Allow: "GET" });
        const list = await this.deps.models();
        this.st.served++;
        return sendJson(res, 200, { object: "list", data: list.map((m) => ({ id: m.id, object: "model", created: 0, owned_by: "mkmn" })) });
      }
      if (url === "/v1/chat/completions") {
        if (req.method !== "POST") return sendError(res, 405, "Use POST.", "method_not_allowed", { Allow: "POST" });
        return await this.complete(req, res);
      }
      return sendError(res, 404, `No route ${req.method} ${url}. This server answers GET /v1/models and POST /v1/chat/completions.`, "not_found");
    } catch (e) {
      if (e instanceof LocalApiError) {
        return sendError(res, e.status, e.message, e.code, e.status === 503 ? { "Retry-After": String(LOCAL_API_RETRY_SEC) } : {});
      }
      sendError(res, 500, (e as Error).message || "The request failed.", "internal_error");
    }
  }

  private async complete(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) {
      throw new LocalApiError(415, "Send the request as application/json.", "unsupported_media_type");
    }
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse((await readBody(req)).toString("utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      body = parsed as Record<string, unknown>;
    } catch (e) {
      if (e instanceof LocalApiError) throw e;
      throw new LocalApiError(400, "The request body is not a JSON object.", "invalid_json");
    }
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      throw new LocalApiError(400, "messages must be a non-empty array.", "invalid_messages");
    }
    const asked = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;
    const ac = new AbortController();
    this.inFlight.add(ac);
    // the caller went away (or the answer was cut): the model server stops too
    const gone = () => { if (!res.writableFinished) ac.abort(); };
    res.on("close", gone);
    let opened: OpenedModel | null = null;
    try {
      opened = await this.deps.open(asked, ac.signal);
      if (ac.signal.aborted) throw new LocalApiError(503, "The NPU was needed by MKMN itself. Try again shortly.", "preempted");
      const stream = body.stream === true;
      const upstream = await (this.deps.fetchFn ?? fetch)(`${opened.endpoint.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: stream ? "text/event-stream" : "application/json" },
        body: JSON.stringify({ ...body, model: opened.served }),
        signal: ac.signal,
      }).catch((e: Error) => {
        if (ac.signal.aborted) throw new LocalApiError(503, "The answer was stopped: MKMN needed the NPU.", "preempted");
        throw new LocalApiError(502, `The model server did not answer: ${e.message}`, "upstream_unreachable");
      });
      const shown = asked ?? opened.served;
      if (!upstream.ok || !upstream.body) {
        const text = await upstream.text().catch(() => "");
        throw new LocalApiError(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502, `The model server refused the request (${upstream.status}): ${text.slice(0, 500)}`, "upstream_error");
      }
      this.st.served++;
      if (!stream) {
        const j = await upstream.json().catch(() => null) as Record<string, unknown> | null;
        if (!j) throw new LocalApiError(502, "The model server sent an answer that is not JSON.", "upstream_error");
        if (typeof j.model === "string") j.model = shown;
        return sendJson(res, 200, j);
      }
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Content-Type-Options": "nosniff" });
      const decoder = new TextDecoder();
      let rest = "";
      try {
        for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
          rest += decoder.decode(chunk, { stream: true });
          const lines = rest.split("\n");
          rest = lines.pop() ?? "";
          if (lines.length) res.write(lines.map((l) => renameLine(l, shown)).join("\n") + "\n");
        }
        if (rest) res.write(renameLine(rest, shown));
      } catch {
        // cut short (the caller left, or MKMN took the NPU back): the stream simply ends
      }
      res.end();
    } finally {
      res.off("close", gone);
      this.inFlight.delete(ac);
      opened?.release();
    }
  }
}
