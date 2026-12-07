import { afterEach, describe, expect, it, vi } from "vitest";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import { LocalApi, LocalApiError, hostAllowed, keyMatches, newLocalApiKey, type LocalApiDeps } from "../src/core/localApi";
import { RuntimeLeaseManager } from "../src/core/lease";
import { SETTINGS_SCHEMA, readBool, readSetting } from "../src/shared/settingsSchema";

// made at run time: no key-shaped text is kept in the repository
const KEY = newLocalApiKey();

/** A stand-in model server, given to the API as its fetch: answers chat completions, streaming or not. */
function upstream() {
  const bodies: Array<Record<string, unknown>> = [];
  const hold: { stream?: ReadableStreamDefaultController<Uint8Array>; aborted?: boolean } = {};
  const enc = new TextEncoder();
  const chunk = (model: string, t: string) => enc.encode(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: { content: t } }] })}\n\n`);
  const fetchFn = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { stream?: boolean; model: string; hang?: boolean };
    bodies.push(body);
    if (!body.stream) {
      return new Response(JSON.stringify({ id: "c1", object: "chat.completion", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(chunk(body.model, "hel"));
        if (body.hang) {
          hold.stream = c;
          init.signal?.addEventListener("abort", () => { hold.aborted = true; c.error(new Error("aborted")); });
          return;
        }
        // split mid-line: the API must still rename whole lines
        const rest = new TextDecoder().decode(chunk(body.model, "lo"));
        c.enqueue(enc.encode(rest.slice(0, 20)));
        c.enqueue(enc.encode(rest.slice(20)));
        c.enqueue(enc.encode("data: [DONE]\n\n"));
        c.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { fetchFn, bodies, hold };
}

const running: Array<() => Promise<unknown>> = [];
afterEach(async () => { while (running.length) await running.pop()!(); });

async function make(over: Partial<LocalApiDeps> = {}) {
  const up = upstream();
  const lease = new RuntimeLeaseManager();
  const opened: string[] = [];
  const deps: LocalApiDeps = {
    key: async () => KEY,
    models: async () => [{ id: "qwen-npu", name: "Qwen" }],
    open: async (model, _signal) => {
      if (model && model !== "qwen-npu") throw new LocalApiError(404, "not installed", "model_not_found");
      const l = lease.acquire("api", "test", () => api.preempt());
      if (!l) throw new LocalApiError(503, "busy", "npu_busy");
      opened.push(model ?? "(default)");
      return { endpoint: "http://127.0.0.1:18181/v1", served: "C:/cache/qwen-served-ref", release: l.release };
    },
    fetchFn: up.fetchFn,
    ...over,
  };
  const api = new LocalApi(deps);
  const st = await api.start(0);
  running.push(() => api.stop());
  const port = st.port!;
  return { api, st, up, lease, opened, port };
}

/** A raw request, so the Host and Origin headers are exactly what the test says. */
function raw(port: number, method: string, p: string, headers: Record<string, string>, body?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: p, headers, agent: false }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (c) => { text += c; }).on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

const auth = { Authorization: `Bearer ${KEY}` };
const json = { ...auth, "Content-Type": "application/json" };
/** A request with the default Host (127.0.0.1:port). */
const call = (port: number, method: string, p: string, headers: Record<string, string> = {}, body?: string) => raw(port, method, p, { Host: `127.0.0.1:${port}`, ...headers }, body);
/** A streaming request whose response is read as it arrives. */
function streamChat(port: number, body: unknown) {
  const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/v1/chat/completions", headers: json, agent: false });
  const response = new Promise<http.IncomingMessage>((resolve, reject) => { req.on("response", resolve); req.on("error", reject); });
  req.end(JSON.stringify(body));
  return { req, response };
}
const chat = (port: number, body: unknown, headers: Record<string, string> = json) => call(port, "POST", "/v1/chat/completions", headers, typeof body === "string" ? body : JSON.stringify(body));

describe("local API: settings", () => {
  it("is off by default, on port 18190, declared once in the schema", () => {
    expect(readBool({}, "localApiEnabled")).toBe(false);
    expect(readSetting({}, "localApiPort")).toBe(18190);
    const keys = SETTINGS_SCHEMA.map((e) => e.key);
    expect(keys.filter((k) => k === "localApiEnabled")).toHaveLength(1);
  });

  it("keys are long and random", () => {
    const a = newLocalApiKey();
    expect(a).toMatch(/^mkmn-[A-Za-z0-9_-]{43}$/);
    expect(newLocalApiKey()).not.toBe(a);
  });
});

describe("local API: binding and the off state", () => {
  it("listens on 127.0.0.1 only", async () => {
    const { api, st } = await make();
    expect(st.state).toBe("listening");
    expect(st.url).toBe(`http://127.0.0.1:${st.port}/v1`);
    const addr = (api as unknown as { server: http.Server }).server.address() as net.AddressInfo;
    expect(addr.address).toBe("127.0.0.1");
    // no other address of this PC answers
    const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal);
    if (lan) {
      await expect(new Promise((resolve, reject) => {
        const s = net.connect({ host: lan.address, port: st.port! }, () => { s.destroy(); resolve("connected"); });
        s.on("error", reject);
      })).rejects.toThrow();
    }
  });

  it("off: nothing listens, open connections are cut", async () => {
    const { api, port, up } = await make();
    expect((await call(port, "GET", "/v1/models", auth)).status).toBe(200);
    // an answer streaming when the switch goes off is cut too
    const open = streamChat(port, { model: "qwen-npu", stream: true, hang: true, messages: [{ role: "user", content: "hi" }] });
    const res = await open.response;
    await vi.waitFor(() => expect(up.hold.stream).toBeTruthy());
    const off = await api.stop();
    expect(off).toMatchObject({ state: "off", port: null, url: null });
    await new Promise<void>((resolve) => { res.on("close", () => resolve()); res.resume(); });
    await expect(call(port, "GET", "/v1/models", auth)).rejects.toThrow(/ECONNREFUSED/);
  });

  it("a port in use is reported, not thrown", async () => {
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", () => r()));
    const port = (blocker.address() as net.AddressInfo).port;
    try {
      const api = new LocalApi({ key: async () => KEY, models: async () => [], open: async () => { throw new Error("unused"); } });
      const st = await api.start(port);
      expect(st.state).toBe("error");
      expect(st.error).toContain(`Port ${port} is used by another program`);
    } finally {
      blocker.close();
    }
  });
});

describe("local API: auth, Host and CORS", () => {
  it("every route needs the key", async () => {
    const { st } = await make();
    const host = { Host: `127.0.0.1:${st.port}` };
    for (const [method, p] of [["GET", "/v1/models"], ["POST", "/v1/chat/completions"], ["GET", "/nothing"]] as const) {
      const none = await raw(st.port!, method, p, host);
      expect(none.status).toBe(401);
      expect(none.headers["www-authenticate"]).toBe("Bearer");
      expect(JSON.parse(none.text).error.code).toBe("invalid_api_key");
      const wrong = await raw(st.port!, method, p, { ...host, Authorization: "Bearer mkmn-wrong" });
      expect(wrong.status).toBe(401);
    }
  });

  it("compares the key exactly", () => {
    expect(keyMatches(`Bearer ${KEY}`, KEY)).toBe(true);
    expect(keyMatches(`bearer ${KEY}`, KEY)).toBe(true);
    expect(keyMatches(`Bearer ${KEY}x`, KEY)).toBe(false);
    expect(keyMatches(KEY, KEY)).toBe(false);
    expect(keyMatches(undefined, KEY)).toBe(false);
    expect(keyMatches("Bearer ", "")).toBe(false);
    expect(keyMatches("Bearer x", "")).toBe(false);
  });

  it("refuses a Host that is not the loopback address on this port (DNS rebinding)", async () => {
    const { st } = await make();
    expect((await raw(st.port!, "GET", "/v1/models", { ...auth, Host: "evil.example:" + st.port })).status).toBe(403);
    expect((await raw(st.port!, "GET", "/v1/models", { ...auth, Host: "127.0.0.1:1" })).status).toBe(403);
    expect((await raw(st.port!, "GET", "/v1/models", { ...auth, Host: `localhost:${st.port}` })).status).toBe(200);
    expect(hostAllowed(undefined, 1)).toBe(false);
  });

  it("refuses web pages: preflight and any Origin, even with the key; never sends CORS headers", async () => {
    const { st } = await make();
    const host = { Host: `127.0.0.1:${st.port}` };
    const pre = await raw(st.port!, "OPTIONS", "/v1/chat/completions", { ...host, Origin: "https://example.com", "Access-Control-Request-Method": "POST" });
    expect(pre.status).toBe(403);
    const withOrigin = await raw(st.port!, "GET", "/v1/models", { ...host, ...auth, Origin: "http://127.0.0.1:5173" });
    expect(withOrigin.status).toBe(403);
    expect(JSON.parse(withOrigin.text).error.code).toBe("origin_refused");
    for (const r of [pre, withOrigin]) {
      expect(Object.keys(r.headers).some((h) => h.startsWith("access-control-"))).toBe(false);
    }
  });
});

describe("local API: OpenAI routes", () => {
  it("lists the local models", async () => {
    const { port } = await make();
    const res = await call(port, "GET", "/v1/models", auth);
    expect(JSON.parse(res.text)).toEqual({ object: "list", data: [{ id: "qwen-npu", object: "model", created: 0, owned_by: "mkmn" }] });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("answers a chat without streaming, with the caller's model name", async () => {
    const { port, up } = await make();
    const res = await chat(port, { model: "qwen-npu", messages: [{ role: "user", content: "hi" }] });
    expect(res.status).toBe(200);
    const j = JSON.parse(res.text);
    expect(j.choices[0].message.content).toBe("hello");
    expect(j.model).toBe("qwen-npu");
    expect(up.bodies[0]).toMatchObject({ model: "C:/cache/qwen-served-ref" });
  });

  it("streams a chat as server-sent events", async () => {
    const { port, lease } = await make();
    const res = await chat(port, { model: "qwen-npu", stream: true, messages: [{ role: "user", content: "hi" }] });
    expect(res.headers["content-type"]).toContain("text/event-stream");
    const datas = res.text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6));
    expect(datas.at(-1)).toBe("[DONE]");
    const parts = datas.slice(0, -1).map((d) => JSON.parse(d));
    expect(parts.map((p) => p.choices[0].delta.content).join("")).toBe("hello");
    expect(parts.every((p) => p.model === "qwen-npu")).toBe(true);
    expect(lease.isBusy()).toBe(false);
  });

  it("an unknown model, a bad body and a busy NPU get OpenAI-style errors", async () => {
    const { port, lease } = await make();
    expect((await chat(port, { model: "nope", messages: [{ role: "user", content: "x" }] })).status).toBe(404);
    expect((await chat(port, "{not json")).status).toBe(400);
    expect((await chat(port, { model: "qwen-npu" })).status).toBe(400);
    expect((await chat(port, "{}", { ...auth, "Content-Type": "text/plain" })).status).toBe(415);
    expect((await call(port, "GET", "/v1/chat/completions", auth)).status).toBe(405);
    expect((await call(port, "GET", "/v1/embeddings", auth)).status).toBe(404);
    const held = lease.acquire("chat", "a chat")!;
    const busy = await chat(port, { model: "qwen-npu", messages: [{ role: "user", content: "x" }] });
    expect(busy.status).toBe(503);
    expect(busy.headers["retry-after"]).toBe("5");
    expect(JSON.parse(busy.text).error.code).toBe("npu_busy");
    held.release();
  });

  it("refuses a body over 4 MB", async () => {
    const { port, up } = await make();
    const res = await chat(port, "x".repeat(4 * 1024 * 1024 + 10)).catch(() => null);
    // the server answers 413 (or cuts the upload short): the model never sees it
    if (res) expect(res.status).toBe(413);
    expect(up.bodies).toHaveLength(0);
  });
});

describe("local API: the person's chat comes first", () => {
  it("a chat takes the NPU from a streaming answer, which ends and releases", async () => {
    const { port, lease, up } = await make();
    const res = await streamChat(port, { model: "qwen-npu", stream: true, hang: true, messages: [{ role: "user", content: "hi" }] }).response;
    await vi.waitFor(() => expect(up.hold.stream).toBeTruthy());
    expect(lease.currentOwner()?.owner).toBe("api");
    const chatLease = await lease.acquireOrPreempt("chat", "the person's chat", 5000);
    expect(chatLease?.owner).toBe("chat");
    expect(up.hold.aborted).toBe(true);
    // the caller's stream ends
    await new Promise<void>((resolve) => { res.on("end", () => resolve()); res.on("close", () => resolve()); res.resume(); });
    chatLease!.release();
  });

  it("a holder that does not give way is not preempted", async () => {
    const lease = new RuntimeLeaseManager();
    const bench = lease.acquire("bench", "benchmark")!;
    expect(await lease.acquireOrPreempt("chat", "chat", 50)).toBeNull();
    bench.release();
  });
});

describe("local API: sidecar wiring", () => {
  async function wired(enabled: boolean) {
    const methods = new Map<string, (...a: unknown[]) => unknown>();
    const dispatcher = { register: (name: string, fn: (...a: unknown[]) => unknown) => { methods.set(name, fn); } } as unknown as import("../src/sidecar/protocol").SidecarDispatcher;
    const stored: string[] = [];
    const settings = { localApiEnabled: enabled, localApiPort: 0 } as import("../src/shared/types").Settings;
    const entries = [
      { id: "qwen-npu", name: "Qwen", cloud: undefined },
      { id: "fuse-model", name: "Fuse", cloud: "fuse" },
    ] as unknown as import("../src/shared/types").CatalogEntry[];
    const { registerLocalApi } = await import("../src/sidecar/register/localApi");
    const w = registerLocalApi(dispatcher, {
      configDir: "unused", settings: () => settings, installedEntries: async () => entries, lastLoaded: () => null,
      ensureServer: async () => ({ endpoint: "http://127.0.0.1:18181/v1", model: "served", status: () => ({ nctx: null }) }),
      refOf: (e) => e.id,
      keyStore: { read: async () => stored.at(-1) ?? null, write: async (k) => { stored.push(k); } },
    });
    running.push(() => w.stop());
    return { methods, stored, settings, w };
  }

  it("off in the settings: nothing listens and no key is made", async () => {
    const { w, stored } = await wired(false);
    expect(await w.apply()).toMatchObject({ state: "off" });
    expect(stored).toHaveLength(0);
  });

  it("on: makes the key once, lists only local models, turns off again", async () => {
    const { w, stored, methods, settings } = await wired(true);
    const st = await w.apply();
    expect(st.state).toBe("listening");
    expect(stored).toHaveLength(1);
    const key = await methods.get("localApiKey")!();
    expect(key).toBe(stored[0]);
    const res = await call(st.port!, "GET", "/v1/models", { Authorization: `Bearer ${key}` });
    expect(JSON.parse(res.text).data.map((m: { id: string }) => m.id)).toEqual(["qwen-npu"]);
    // a new key works at once and the old one stops
    const fresh = await methods.get("localApiNewKey")!();
    expect((await call(st.port!, "GET", "/v1/models", { Authorization: `Bearer ${key}` })).status).toBe(401);
    expect((await call(st.port!, "GET", "/v1/models", { Authorization: `Bearer ${fresh}` })).status).toBe(200);
    settings.localApiEnabled = false;
    expect(await w.apply()).toMatchObject({ state: "off" });
    await expect(call(st.port!, "GET", "/v1/models", { Authorization: `Bearer ${fresh}` })).rejects.toThrow(/ECONNREFUSED/);
  });
});

describe("local API: the chat path gives the API's answer way", () => {
  it("a chat turn takes the lease with acquireOrPreempt, and the API registers its preempt", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/core/chatOrchestrator.ts", "utf8")).toContain('await runtimeLease.acquireOrPreempt("chat", `Chat ${id}`)');
    expect(readFileSync("src/sidecar/register/localApi.ts", "utf8")).toMatch(/runtimeLease\.acquire\("api", [^\n]+\(\) => api\.preempt\(\)\)/);
    // the request reaches the model through ensureServer, the path that hands the NPU over and checks GenieX's version
    expect(readFileSync("src/sidecar/main.ts", "utf8")).toMatch(/registerLocalApi\(dispatcher, \{[\s\S]{0,300}ensureServer: \(entry, o\) => ensureServer\(entry, o\)/);
  });
});

describe("the internal model server is not offered to other apps", () => {
  it("Settings shows its address for diagnostics only and sends other apps to the Local API", async () => {
    const { readFileSync } = await import("node:fs");
    const view = readFileSync("src/renderer/SettingsView.tsx", "utf8");
    const section = view.slice(view.indexOf('<section id="sec-rt-endpoint"'), view.indexOf('<section id="sec-rt-local-api"'));
    expect(section.length).toBeGreaterThan(0);
    // it has no key: no copy button, no "point a client at it"
    expect(section).not.toMatch(/copyEndpoint|Cherry Studio|VS Code|any client/i);
    expect(section).toContain('section: "sec-rt-local-api"');
    const search = readFileSync("src/renderer/settingsSearch.ts", "utf8");
    const endpointRow = search.split("\n").find((l) => l.includes('"sec-rt-endpoint"'))!;
    expect(endpointRow).not.toMatch(/cherry studio|vs code|OpenAI-compatible/i);
    const apiRow = search.split("\n").find((l) => l.includes('"sec-rt-local-api"'))!;
    expect(apiRow).toMatch(/cherry studio/);
  });
});

describe("the internal GenieX servers refuse web pages' reads", () => {
  it("the router is started with --origins set to its own address, when GenieX documents the flag", async () => {
    const { originsArgs } = await import("../src/core/geniex");
    expect(originsArgs("  --origins string     Allowed CORS origins (default \"*\")", "127.0.0.1:18182")).toEqual(["--origins", "http://127.0.0.1:18182"]);
    expect(originsArgs("  --host string  Server listen address", "127.0.0.1:18182")).toEqual([]);
    expect(originsArgs("  --origins-list x", "127.0.0.1:18182")).toEqual([]);
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/sidecar/main.ts", "utf8")).toMatch(/routerSrv = new ServerManager\(\{[^\n]*originsArgs\(help, ROUTER_HOST\)/);
  });
});

describe("the local API's bridge methods", () => {
  it("are declared once in the window's API", async () => {
    const { readFileSync } = await import("node:fs");
    const api = readFileSync("src/shared/api.ts", "utf8");
    for (const m of ["localApiApply", "localApiStatus", "localApiKey", "localApiNewKey"]) {
      expect(api.split("\n").filter((line) => line.trimStart().startsWith(`${m}(`)), m).toHaveLength(1);
    }
  });
});
