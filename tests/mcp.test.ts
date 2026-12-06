import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { McpClient, httpTransport, sseMessages, streamTransport, toolResultText, type McpTransport } from "../src/core/mcp";
import { MAX_MCP_CALLS_PER_ROUND, MAX_MCP_RESULT, MAX_MCP_TOOLS, MCP_INSTRUCTIONS, mcpApproval, mcpInstructions, mcpResult, parseMcpCalls } from "../src/core/mcpTools";
import { APPROVAL_SHOWN } from "../src/core/approval";
import { orchestrate } from "../src/core/orchestrate";
import { INSTRUCTION_BLOCKS, assembleInstructions } from "../src/core/prompts";
import { prepareTurn } from "../src/core/chatPrepare";
import { McpManager, cmdQuote, launchOf, type Opener } from "../src/sidecar/mcp";
import { readSetting } from "../src/shared/settingsSchema";
import { argsFromText, enabledMcpServers, storedMcpServers, envFromText, mcpIdOf, mcpServerProblem, type McpServer, type McpTool } from "../src/shared/mcp";
import type { ChatEvent, ChatMessage, Settings } from "../src/shared/types";

type Rpc = { id?: number; method?: string; params?: Record<string, unknown> };
type Handler = (m: Rpc) => unknown | undefined;

/** An in-memory MCP server: `handle` answers each request (undefined = never answers). */
function fakeServer(handle: Handler) {
  const sent: Rpc[] = [];
  let deliver: (m: unknown) => void = () => undefined;
  let closer: (r: string) => void = () => undefined;
  const transport: McpTransport = {
    async send(m) {
      sent.push(m as Rpc);
      const r = m as Rpc;
      if (r.method && r.id !== undefined) {
        const res = handle(r);
        if (res !== undefined) queueMicrotask(() => deliver({ jsonrpc: "2.0", id: r.id, ...(res as object) }));
      }
    },
    onMessage: (cb) => { deliver = cb; },
    onClose: (cb) => { closer = cb; },
    close: () => closer("Closed."),
  };
  return { transport, sent, push: (m: unknown) => deliver(m), end: (r: string) => closer(r) };
}

const TOOLS = [
  { name: "read_file", description: "Read a file.", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "now", description: "The time.", inputSchema: { type: "object" } },
];

function standard(extra?: Handler): Handler {
  return (m) => {
    const x = extra?.(m);
    if (x !== undefined) return x;
    if (m.method === "initialize") return { result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } };
    if (m.method === "tools/list") return { result: { tools: TOOLS } };
    if (m.method === "tools/call") return { result: { content: [{ type: "text", text: `ran ${String(m.params?.name)} ${JSON.stringify(m.params?.arguments)}` }] } };
    return { error: { code: -32601, message: "no such method" } };
  };
}

describe("the MCP client", () => {
  it("does the handshake, lists tools and calls one", async () => {
    const s = fakeServer(standard());
    const c = new McpClient("files", s.transport);
    await c.initialize("1.2.3");
    expect(s.sent[0]).toMatchObject({ method: "initialize", params: { clientInfo: { name: "MKMN", version: "1.2.3" } } });
    expect(s.sent[1]).toEqual({ jsonrpc: "2.0", method: "notifications/initialized" });
    const tools = await c.listTools();
    expect(tools.map((t) => `${t.server}/${t.name}`)).toEqual(["files/read_file", "files/now"]);
    expect(await c.callTool("read_file", { path: "a.txt" })).toBe('ran read_file {"path":"a.txt"}');
  });

  it("follows the pages of the tool list", async () => {
    const s = fakeServer(standard((m) => m.method === "tools/list"
      ? { result: m.params?.cursor ? { tools: [TOOLS[1]] } : { tools: [TOOLS[0]], nextCursor: "p2" } } : undefined));
    const c = new McpClient("x", s.transport);
    expect((await c.listTools()).map((t) => t.name)).toEqual(["read_file", "now"]);
  });

  it("a tool that reports isError throws its text; an error response throws its message", async () => {
    const s = fakeServer(standard((m) => m.method === "tools/call"
      ? m.params?.name === "bad" ? { result: { isError: true, content: [{ type: "text", text: "no such file" }] } } : { error: { code: -32602, message: "unknown tool" } }
      : undefined));
    const c = new McpClient("x", s.transport);
    await expect(c.callTool("bad", {})).rejects.toThrow("no such file");
    await expect(c.callTool("other", {})).rejects.toThrow("unknown tool");
  });

  it("a request that is never answered times out", async () => {
    vi.useFakeTimers();
    try {
      const s = fakeServer(() => undefined);
      const c = new McpClient("x", s.transport, 1000);
      const p = c.request("tools/list");
      const check = expect(p).rejects.toThrow("did not answer within 1 seconds");
      await vi.advanceTimersByTimeAsync(1001);
      await check;
    } finally {
      vi.useRealTimers();
    }
  });

  it("a server that stops fails what is waiting, and later requests", async () => {
    const s = fakeServer(() => undefined);
    const c = new McpClient("x", s.transport);
    const p = c.request("tools/list");
    s.end("The program ended (exit code 1).");
    await expect(p).rejects.toThrow("The tool server stopped: The program ended (exit code 1).");
    await expect(c.request("tools/list")).rejects.toThrow("stopped");
    expect(c.closed).toBe(true);
  });

  it("refuses the server's own requests (sampling, roots) instead of leaving them hanging", async () => {
    const s = fakeServer(standard());
    new McpClient("x", s.transport);
    s.push({ jsonrpc: "2.0", id: 7, method: "sampling/createMessage", params: {} });
    await Promise.resolve();
    expect(s.sent.at(-1)).toMatchObject({ id: 7, error: { code: -32601 } });
  });

  it("turns a result's parts into text", () => {
    expect(toolResultText({ content: [{ type: "text", text: "a" }, { type: "image", mimeType: "image/png", data: "x" }, { type: "resource", resource: { uri: "file:///b", text: "b" } }] }).text)
      .toBe("a\n[image image/png: not shown]\nb");
    expect(toolResultText({ structuredContent: { n: 1 } }).text).toBe('{"n":1}');
  });
});

describe("the stdio transport", () => {
  it("reads one message per line, across chunks, and skips lines that are not JSON", async () => {
    const stdout = new EventEmitter();
    const written: string[] = [];
    let exit: (r: string) => void = () => undefined;
    const kill = vi.fn();
    const t = streamTransport({
      stdin: { write: (s: string, cb?: (e?: Error | null) => void) => { written.push(s); cb?.(); return true; } },
      stdout: { on: (ev: "data", cb: (d: Buffer | string) => void) => { stdout.on(ev, cb); return stdout; } },
      onExit: (cb) => { exit = cb; },
      kill,
    });
    const got: unknown[] = [];
    t.onMessage((m) => got.push(m));
    stdout.emit("data", '{"jsonrpc":"2.0","id":1,');
    stdout.emit("data", '"result":{}}\nnot json\n{"id":2}\n');
    expect(got).toEqual([{ jsonrpc: "2.0", id: 1, result: {} }, { id: 2 }]);
    await t.send({ a: 1 });
    expect(written).toEqual(['{"a":1}\n']);
    const closed = vi.fn();
    t.onClose(closed);
    exit("ended");
    expect(closed).toHaveBeenCalledWith("ended");
    expect(kill).toHaveBeenCalled();
    await expect(t.send({})).rejects.toThrow("not running");
  });
});

describe("the HTTP transport", () => {
  it("posts each message, keeps the session id, and reads JSON and event-stream answers", async () => {
    const calls: { headers: Record<string, string>; body: string }[] = [];
    let n = 0;
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push({ headers: init?.headers as Record<string, string>, body: String(init?.body) });
      n++;
      if (n === 1) return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), { headers: { "content-type": "application/json", "mcp-session-id": "S1" } });
      if (n === 2) return new Response(null, { status: 202 });
      return new Response('event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[]}}\n\n', { headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const t = httpTransport("https://example.test/mcp", { headers: { Authorization: "Bearer T" }, fetchFn });
    const got: unknown[] = [];
    t.onMessage((m) => got.push(m));
    await t.send({ id: 1, method: "initialize" });
    await t.send({ method: "notifications/initialized" });
    await t.send({ id: 2, method: "tools/list" });
    expect(got).toEqual([{ jsonrpc: "2.0", id: 1, result: {} }, { jsonrpc: "2.0", id: 2, result: { tools: [] } }]);
    expect(calls[0].headers["Mcp-Session-Id"]).toBeUndefined();
    expect(calls[1].headers["Mcp-Session-Id"]).toBe("S1");
    expect(calls[2].headers.Authorization).toBe("Bearer T");
  });

  it("says when the token was refused", async () => {
    const t = httpTransport("https://example.test/mcp", { fetchFn: (async () => new Response("", { status: 401 })) as unknown as typeof fetch });
    await expect(t.send({ id: 1, method: "initialize" })).rejects.toThrow("check its token");
  });

  it("reads several events of one stream", () => {
    expect(sseMessages('data: {"a":1}\n\n: keep-alive\n\ndata: {"b":2}\r\n\r\n')).toEqual([{ a: 1 }, { b: 2 }]);
  });
});

describe("the <mcp_call> blocks", () => {
  it("reads the tool and its JSON arguments; a cut-off block is ignored", () => {
    const text = 'Let me look.\n<mcp_call tool="files/read_file">{"path": "a.txt"}</mcp_call>\n<mcp_call tool="clock/now"></mcp_call><mcp_call tool="x/y">{"cut';
    expect(parseMcpCalls(text)).toEqual([
      { server: "files", tool: "read_file", args: { path: "a.txt" } },
      { server: "clock", tool: "now", args: {} },
    ]);
  });

  it("marks arguments that are not one JSON object, and caps the calls per answer", () => {
    expect(parseMcpCalls('<mcp_call tool="a/b">[1]</mcp_call><mcp_call tool="a/c">{nope}</mcp_call>').map((c) => c.invalid))
      .toEqual(["The arguments must be one JSON object.", "The arguments are not valid JSON."]);
    const many = Array.from({ length: 6 }, (_, i) => `<mcp_call tool="a/t${i}">{}</mcp_call>`).join("");
    expect(parseMcpCalls(many)).toHaveLength(MAX_MCP_CALLS_PER_ROUND);
    expect(parseMcpCalls('<mcp_call tool="noslash">{}</mcp_call>')).toEqual([]);
  });

  it("lists at most the tool cap, with each tool's arguments", () => {
    const tools: McpTool[] = Array.from({ length: 30 }, (_, i) => ({ server: "s", name: `t${i}`, description: "d", inputSchema: TOOLS[0].inputSchema }));
    const text = mcpInstructions(tools);
    expect(text.startsWith(MCP_INSTRUCTIONS)).toBe(true);
    expect(text).toContain("- s/t0 (path: string): d");
    expect(text).not.toContain(`s/t${MAX_MCP_TOOLS}`);
  });

  it("a long result is cut and says so", () => {
    const r = mcpResult({ server: "s", tool: "t", args: {} }, "x".repeat(MAX_MCP_RESULT + 10));
    expect(r).toContain("[cut: ");
    expect(r.startsWith('<mcp_result tool="s/t">')).toBe(true);
  });
});

describe("the approval of a call", () => {
  it("shows the server, the tool and the whole arguments", () => {
    const a = mcpApproval({ server: "files", tool: "read_file", args: { path: "a.txt" } }, "Files");
    expect(a).toEqual({ ok: true, text: 'Server: Files\nTool: read_file\n\nArguments:\n{\n  "path": "a.txt"\n}' });
  });

  it("refuses arguments too long to show whole, instead of showing part of them", () => {
    const a = mcpApproval({ server: "files", tool: "write_file", args: { content: "x".repeat(APPROVAL_SHOWN) } }, "Files");
    expect(a.ok).toBe(false);
  });
});

describe("the tool-server manager (sidecar)", () => {
  const server: McpServer = { id: "files", name: "Files", transport: "stdio", command: "npx", args: ["-y", "srv"], enabled: true };
  function managerWith(handler: Handler = standard()) {
    const servers: ReturnType<typeof fakeServer>[] = [];
    const open: Opener = async () => { const s = fakeServer(handler); servers.push(s); return { transport: s.transport }; };
    return { m: new McpManager({ version: "1", token: async () => null, open }), servers };
  }
  const callsOf = (s: ReturnType<typeof fakeServer>) => s.sent.filter((x) => x.method === "tools/call");

  it("offers the enabled servers' tools and calls one only after approval", async () => {
    const { m, servers } = managerWith();
    const confirm = vi.fn(async () => true);
    const chat = await m.chat({ files: server, off: { ...server, id: "off", enabled: false } }, confirm);
    expect(chat!.tools.map((t) => `${t.server}/${t.name}`)).toEqual(["files/read_file", "files/now"]);
    expect(servers).toHaveLength(1);
    expect(await chat!.call({ server: "files", tool: "read_file", args: { path: "a" } })).toBe('ran read_file {"path":"a"}');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect((confirm.mock.calls[0] as unknown as string[])[2]).toContain('"path": "a"');
  });

  it("a declined call is never sent to the server", async () => {
    const { m, servers } = managerWith();
    const chat = await m.chat({ files: server }, async () => false);
    await expect(chat!.call({ server: "files", tool: "read_file", args: {} })).rejects.toThrow("declined");
    expect(callsOf(servers[0])).toEqual([]);
  });

  it("arguments too long to show are refused before the dialog", async () => {
    const { m, servers } = managerWith();
    const confirm = vi.fn(async () => true);
    const chat = await m.chat({ files: server }, confirm);
    await expect(chat!.call({ server: "files", tool: "read_file", args: { path: "x".repeat(APPROVAL_SHOWN) } })).rejects.toThrow("too long");
    expect(confirm).not.toHaveBeenCalled();
    expect(callsOf(servers[0])).toEqual([]);
  });

  it("a tool the server does not offer is refused without asking", async () => {
    const { m } = managerWith();
    const confirm = vi.fn(async () => true);
    const chat = await m.chat({ files: server }, confirm);
    await expect(chat!.call({ server: "files", tool: "rm_rf", args: {} })).rejects.toThrow("There is no tool files/rm_rf");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("no enabled server means no tools; a server that fails is left out", async () => {
    const { m } = managerWith(() => ({ error: { message: "broken" } }));
    expect(await m.chat({}, async () => true)).toBeNull();
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await m.chat({ files: server }, async () => true)).toBeNull();
    expect(err).toHaveBeenCalledWith(expect.stringContaining("[mcp] files: broken"));
    err.mockRestore();
  });

  it("Test reports the tools or the error", async () => {
    expect(await managerWith().m.test(server)).toMatchObject({ ok: true, tools: [{ name: "read_file" }, { name: "now" }] });
    expect(await managerWith(() => ({ error: { message: "nope" } })).m.test(server)).toEqual({ ok: false, error: "nope" });
    expect(await managerWith().m.test({ ...server, command: "" })).toEqual({ ok: false, error: "Enter the program to start." });
  });
});

describe("starting a stdio server", () => {
  it("starts an .exe directly and anything else through cmd.exe on Windows, quoted", () => {
    expect(launchOf({ id: "a", name: "a", transport: "stdio", command: "C:\\srv\\server.exe", args: ["--x"], enabled: true }, "win32"))
      .toEqual({ cmd: "C:\\srv\\server.exe", args: ["--x"], verbatim: false });
    const l = launchOf({ id: "a", name: "a", transport: "stdio", command: "npx", args: ["-y", "pkg", "C:\\My Docs"], enabled: true }, "win32");
    expect(l.args).toEqual(["/d", "/s", "/c", '"npx -y pkg "C:\\My Docs""']);
    expect(l.verbatim).toBe(true);
    expect(launchOf({ id: "a", name: "a", transport: "stdio", command: "npx", args: ["-y"], enabled: true }, "linux")).toEqual({ cmd: "npx", args: ["-y"], verbatim: false });
    expect(cmdQuote('a"b')).toBe('"a""b"');
    expect(cmdQuote("a&b")).toBe('"a&b"');
  });

  it("hides every window and never lets a server write to the sidecar's stdout", () => {
    const code = readFileSync("src/sidecar/mcp.ts", "utf8");
    const spawns = [...code.matchAll(/\bspawn\(/g)].length;
    expect(spawns).toBe(2);
    expect([...code.matchAll(/windowsHide: true/g)].length).toBe(spawns);
    expect(code).toContain('stdio: ["pipe", "pipe", "pipe"]');
    expect(code).not.toMatch(/process\.stdout|console\.log|stdio:\s*"inherit"/);
  });
});

describe("a real stdio server", () => {
  it("is started hidden, talks over its pipes, and stops with the manager", async () => {
    // "node" without .exe goes through cmd.exe on Windows: the quoting of a path with spaces is exercised there
    const m = new McpManager({ version: "1", token: async () => null });
    const s: McpServer = { id: "echo", name: "Echo", transport: "stdio", command: "node", args: [join(process.cwd(), "tests", "fixtures", "mcp-echo-server.mjs")], env: { ECHO_PREFIX: "> " }, enabled: true };
    try {
      expect(await m.test(s)).toMatchObject({ ok: true, tools: [{ server: "echo", name: "echo" }] });
      const chat = await m.chat({ echo: s }, async () => true);
      expect(await chat!.call({ server: "echo", tool: "echo", args: { text: "hi there" } })).toBe("> hi there");
    } finally {
      m.closeAll();
    }
  }, 20_000);

  it("a program that is not installed is reported, not thrown", async () => {
    const m = new McpManager({ version: "1", token: async () => null, timeoutMs: 5000 });
    const r = await m.test({ id: "nope", name: "Nope", transport: "stdio", command: "mkmn-no-such-program-xyz.exe", enabled: true });
    expect(r.ok).toBe(false);
    m.closeAll();
  }, 20_000);
});

describe("the tool servers in Settings", () => {
  it("checks a server entry", () => {
    expect(mcpServerProblem({ id: "files", name: "Files", transport: "stdio", command: "npx" })).toBeNull();
    expect(mcpServerProblem({ id: "Bad Id", name: "x", transport: "stdio", command: "npx" })).toMatch(/id/);
    expect(mcpServerProblem({ id: "web", name: "Web", transport: "http", url: "http://example.com/mcp" })).toMatch(/https/);
    expect(mcpServerProblem({ id: "web", name: "Web", transport: "http", url: "http://127.0.0.1:3000/mcp" })).toBeNull();
  });

  it("keeps only enabled, complete servers stored under their own id", () => {
    const ok = { id: "a", name: "A", transport: "stdio", command: "x", enabled: true };
    expect(enabledMcpServers({ a: ok, z: { ...ok }, b: { ...ok, id: "b", enabled: false }, c: { id: "c", enabled: true }, d: null, e: "x" }).map((s) => s.id)).toEqual(["a"]);
    expect(enabledMcpServers(undefined)).toEqual([]);
    expect(enabledMcpServers([ok])).toEqual([]);
  });

  it("is stored as a settings object, which the schema (and the host) accept; a list would be refused", () => {
    const stored = { mcpServers: { a: { id: "a", name: "A", transport: "stdio", command: "x", enabled: true } } } as unknown as Settings;
    expect(storedMcpServers(readSetting(stored, "mcpServers")).map((s) => s.id)).toEqual(["a"]);
    expect(readSetting({ mcpServers: [] } as unknown as Settings, "mcpServers")).toEqual({});
  });

  it("reads the form's boxes", () => {
    expect(mcpIdOf("My Files!", ["my-files"])).toBe("my-files-2");
    expect(argsFromText("-y\n\n  pkg  \n")).toEqual(["-y", "pkg"]);
    expect(envFromText("A=1\nB_2=x=y\n")).toEqual({ A: "1", B_2: "x=y" });
    expect(() => envFromText("=1")).toThrow();
  });
});

describe("tool servers in a chat turn", () => {
  it("the rules ride the request only when there are tools, and are registered with a priority", () => {
    const block = INSTRUCTION_BLOCKS.find((b) => b.name === "mcp")!;
    expect(block.covers).toBe("MCP_INSTRUCTIONS");
    const base = { artifacts: false, office: false, drawn: false, visual: null, web: false, images: false, agents: false };
    expect(assembleInstructions(base, 4000, [], false).text).not.toContain("<mcp_call");
    const tools: McpTool[] = [{ server: "files", name: "read_file", description: "Read a file.", inputSchema: TOOLS[0].inputSchema }];
    expect(assembleInstructions({ ...base, mcp: tools }, 4000, [], false).text).toContain("- files/read_file (path: string): Read a file.");
  });

  it("with tools on command, a message needs /mcp", () => {
    const msgs: ChatMessage[] = [{ role: "user", content: "/mcp read a.txt" }];
    const on = { toolsOnCommand: true } as unknown as Settings;
    expect(prepareTurn(on, msgs, {}).useMcp).toBe(true);
    expect(prepareTurn(on, msgs, {}).messages[0].content).toBe("read a.txt");
    expect(prepareTurn(on, [{ role: "user", content: "read a.txt" }], {}).useMcp).toBe(false);
    expect(prepareTurn({} as Settings, [{ role: "user", content: "read a.txt" }], {}).useMcp).toBe(true);
  });

  const stats = { ttftSec: 0, tokPerSec: 1, tokens: 1, totalSec: 0 };
  function scripted(answers: string[]) {
    const seen: ChatMessage[][] = [];
    const stream = async function* (id: string, messages: ChatMessage[]): AsyncGenerator<ChatEvent> {
      seen.push(messages);
      yield { id, type: "answer", text: answers[seen.length - 1] ?? "done" } as ChatEvent;
      yield { id, type: "done", stats } as ChatEvent;
    };
    return { stream, seen };
  }

  it("runs the call the model wrote and hands the result back", async () => {
    const { stream, seen } = scripted(['<mcp_call tool="files/read_file">{"path":"a.txt"}</mcp_call>', "The file says hello."]);
    const mcp = vi.fn(async () => "hello");
    const events: ChatEvent[] = [];
    for await (const ev of orchestrate({ id: "c", messages: [{ role: "user", content: "read a.txt" }], subagents: false, stream, mcp })) events.push(ev);
    expect(mcp).toHaveBeenCalledWith({ server: "files", tool: "read_file", args: { path: "a.txt" } });
    expect(seen).toHaveLength(2);
    expect(String(seen[1].at(-1)!.content)).toContain('<mcp_result tool="files/read_file">\nhello\n</mcp_result>');
    const cards = events.filter((e) => e.type === "agent").map((e) => (e as Extract<ChatEvent, { type: "agent" }>).agent);
    expect(cards.at(-1)).toMatchObject({ name: "Tool: files/read_file", status: "done", output: "hello" });
  });

  it("a declined call goes back to the model as a failure, and the turn goes on", async () => {
    const { stream, seen } = scripted(['<mcp_call tool="files/read_file">{"path":"a.txt"}</mcp_call>', "I could not read it."]);
    const mcp = vi.fn(async () => { throw new Error("The user declined this call."); });
    for await (const _ of orchestrate({ id: "c", messages: [{ role: "user", content: "x" }], subagents: false, stream, mcp })) { /* drain */ }
    expect(String(seen[1].at(-1)!.content)).toContain("[failed: The user declined this call.]");
  });

  it("without tool servers a block is left as text and nothing runs", async () => {
    const { stream, seen } = scripted(['<mcp_call tool="files/read_file">{}</mcp_call>']);
    for await (const _ of orchestrate({ id: "c", messages: [{ role: "user", content: "x" }], subagents: false, stream })) { /* drain */ }
    expect(seen).toHaveLength(1);
  });
});
