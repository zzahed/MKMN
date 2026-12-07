import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { SidecarDispatcher } from "../src/sidecar/protocol";
import { registerFoundry } from "../src/sidecar/register/foundry";
import { runtimeLease } from "../src/core/lease";
import { NpuOwner } from "../src/core/npuOwner";
import type { FoundryHost } from "../src/core/foundryHost";

/**
 * The Developer settings' Foundry Local methods: each checks its arguments before it
 * reaches the CLI, answers plainly when Foundry is not installed, refreshes the catalog
 * after a change to the cache or the models, and never starts a model while another
 * model task holds the runtime.
 */

const ok = { ok: true, message: "done" };
function fakeHost(over: Partial<Record<string, unknown>> = {}): FoundryHost {
  return {
    features: { version: "0.8.1" },
    loaded: "phi-4-mini",
    recent: Array.from({ length: 50 }, (_, i) => `line ${i}`),
    statusLine: () => "Foundry Local 0.8.1",
    cached: vi.fn(async () => [{ alias: "a" }, { alias: "b" }]),
    serverStatus: vi.fn(async () => ({ running: true })),
    config: vi.fn(async () => ({ k: "v" })),
    cacheLocation: vi.fn(async () => "C:/cache"),
    diagnostics: vi.fn(async () => ({ data: { s: 1 }, text: "fine" })),
    configSet: vi.fn(async () => ok),
    configReset: vi.fn(async () => ok),
    cacheSet: vi.fn(async () => ok),
    cacheRemove: vi.fn(async () => ok),
    serverAction: vi.fn(async () => ({ ...ok, server: null })),
    logs: vi.fn(async (n: number) => `last ${n}`),
    modelInfo: vi.fn(async (a: string) => ({ info: { alias: a }, text: a })),
    registerModel: vi.fn(async () => ok),
    unregisterModel: vi.fn(async () => ({ ok: false, message: "no" })),
    loadModel: vi.fn(async () => ok),
    unloadModel: vi.fn(async () => ok),
    transcribe: vi.fn(async () => ({ ok: true, text: "hello" })),
    foundryReport: vi.fn(async () => ok),
    ...over,
  } as unknown as FoundryHost;
}

let host: FoundryHost | null;
let entries: ReturnType<typeof vi.fn>;
let d: SidecarDispatcher;
let released: string[];
/** A private folder per test for the files it writes (never a guessable name in the shared temp folder). */
let scratch: string;
const call = async (method: string, ...args: unknown[]) => {
  const r = await d.respond({ t: "req", id: "1", method, args });
  if (!r.ok) throw new Error(r.error);
  return r.result as any;
};

beforeEach(() => {
  host = fakeHost();
  entries = vi.fn(async () => []);
  d = new SidecarDispatcher();
  released = [];
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "mkmn-"));
  const owner = new NpuOwner({ geniex: async () => { released.push("geniex"); }, foundry: async () => { released.push("foundry"); } });
afterEach(() => { fs.rmSync(scratch, { recursive: true, force: true }); });
  registerFoundry(d, { foundryHost: async () => host, foundryEntries: entries as never, npuOwner: owner });
});

describe("Foundry Local not installed", () => {
  beforeEach(() => { host = null; });
  it("says so from every method, in the shape each one answers", async () => {
    expect(await call("foundryStatus")).toMatchObject({ installed: false, cached: null });
    expect(await call("foundryAdmin")).toMatchObject({ installed: false, recent: [] });
    for (const m of ["foundryConfigSet", "foundryConfigReset", "foundryCacheSet", "foundryCacheRemove", "foundryModelRegister", "foundryModelUnregister", "foundryModelLoad", "foundryModelUnload"]) {
      expect(await call(m, "x")).toMatchObject({ ok: false, message: expect.stringMatching(/not installed/) });
    }
    expect(await call("foundryServer", "start")).toMatchObject({ ok: false, server: null });
    expect(await call("foundryLogs")).toBe("");
    expect(await call("foundryModelInfo", "a")).toEqual({ info: null, text: "" });
    expect(await call("foundryTranscribe", {})).toMatchObject({ ok: false, error: expect.stringMatching(/not installed/) });
    expect(await call("foundryReport")).toMatchObject({ ok: false });
  });
});

describe("Foundry Local installed", () => {
  it("reports its version, loaded model and cache size, or no size when the cache cannot be read", async () => {
    expect(await call("foundryStatus")).toEqual({ installed: true, version: "0.8.1", loaded: "phi-4-mini", cached: 2, note: "Foundry Local 0.8.1" });
    host = fakeHost({ cached: vi.fn(async () => { throw new Error("x"); }) });
    expect((await call("foundryStatus")).cached).toBeNull();
  });

  it("gathers the admin view, keeping what could be read and the last 40 lines", async () => {
    const view = await call("foundryAdmin");
    expect(view).toMatchObject({ installed: true, version: "0.8.1", cacheLocation: "C:/cache", status: { s: 1 }, statusText: "fine" });
    expect(view.recent).toHaveLength(40);
    expect(view.recent[0]).toBe("line 10");
    const fail = vi.fn(async () => { throw new Error("down"); });
    host = fakeHost({ serverStatus: fail, config: fail, cacheLocation: fail, cached: fail, diagnostics: fail });
    expect(await call("foundryAdmin")).toMatchObject({ server: null, config: null, cacheLocation: null, cache: null, status: null, statusText: "" });
  });

  it("turns missing config arguments into empty text, and resets one key or all", async () => {
    await call("foundryConfigSet");
    expect(host!.configSet).toHaveBeenCalledWith("", "");
    await call("foundryConfigReset");
    expect(host!.configReset).toHaveBeenCalledWith(undefined);
    await call("foundryConfigReset", "port");
    expect(host!.configReset).toHaveBeenCalledWith("port");
  });

  it("moves the cache only to a folder that exists, then looks at the catalog again", async () => {
    expect(await call("foundryCacheSet", "Z:/no/such/folder")).toMatchObject({ ok: false, message: expect.stringMatching(/does not exist/) });
    expect(await call("foundryCacheSet", "x".repeat(3000))).toMatchObject({ ok: false });
    expect(await call("foundryCacheSet", 42)).toMatchObject({ ok: false });
    expect(await call("foundryCacheSet", ` ${os.tmpdir()} `)).toEqual(ok);
    expect(host!.cacheSet).toHaveBeenCalledWith(os.tmpdir());
    expect(entries).toHaveBeenCalledTimes(1);
  });

  it("removes one cached model by its trimmed alias, or the whole cache", async () => {
    await call("foundryCacheRemove", "  phi  ");
    expect(host!.cacheRemove).toHaveBeenCalledWith("phi");
    await call("foundryCacheRemove", "   ");
    expect(host!.cacheRemove).toHaveBeenLastCalledWith(undefined);
    expect(entries).toHaveBeenCalledTimes(2);
  });

  it("starts, stops and restarts the server, and refuses any other action", async () => {
    expect(await call("foundryServer", "explode")).toMatchObject({ ok: false, server: { running: true } });
    host = fakeHost({ serverStatus: vi.fn(async () => { throw new Error("x"); }) });
    expect(await call("foundryServer", "explode")).toMatchObject({ server: null });
    await call("foundryServer", "start", { port: "5273", idleTimeoutMinutes: 10 });
    expect(host!.serverAction).toHaveBeenCalledWith("start", { port: 5273, idleTimeoutMinutes: 10 });
    await call("foundryServer", "stop");
    expect(host!.serverAction).toHaveBeenLastCalledWith("stop", { port: null, idleTimeoutMinutes: null });
  });

  it("reads between 1 and 2000 log lines, 50 when the count is not a number", async () => {
    expect(await call("foundryLogs")).toBe("last 50");
    expect(await call("foundryLogs", 0)).toBe("last 1");
    expect(await call("foundryLogs", 99999)).toBe("last 2000");
    expect(await call("foundryLogs", 12.9)).toBe("last 12");
  });

  it("registers a model folder that exists, with only the fields given", async () => {
    expect(await call("foundryModelRegister", { path: "Z:/missing" })).toMatchObject({ ok: false });
    expect(await call("foundryModelRegister", null)).toMatchObject({ ok: false });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mkmn-fl-"));
    try {
      await call("foundryModelRegister", { path: dir, modelId: "m", task: "chat", displayName: "M", device: "npu", executionProvider: "qnn", contextLength: "4096" });
      expect(host!.registerModel).toHaveBeenCalledWith({ path: dir, modelId: "m", task: "chat", displayName: "M", device: "npu", executionProvider: "qnn", contextLength: 4096 });
      await call("foundryModelRegister", { path: dir, displayName: 3, contextLength: null });
      expect(host!.registerModel).toHaveBeenLastCalledWith({ path: dir, modelId: "", task: "", displayName: undefined, device: undefined, executionProvider: undefined, contextLength: undefined });
      expect(entries).toHaveBeenCalledTimes(2);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it("looks at the catalog again only when an unregister worked", async () => {
    expect(await call("foundryModelUnregister", "a")).toMatchObject({ ok: false });
    expect(entries).not.toHaveBeenCalled();
    expect(await call("foundryModelInfo")).toEqual({ info: { alias: "" }, text: "" });
    expect(await call("foundryModelUnload", "a")).toEqual(ok);
    expect(await call("foundryReport")).toEqual(ok);
  });

  it("loads a model on a named device, and never while another model task holds the runtime", async () => {
    await call("foundryModelLoad", "phi", "npu");
    expect(host!.loadModel).toHaveBeenCalledWith("phi", "NPU");
    // one engine on the NPU: GenieX is put down before Foundry loads
    expect(released).toEqual(["geniex"]);
    await call("foundryModelLoad", "phi", "tpu");
    expect(host!.loadModel).toHaveBeenLastCalledWith("phi", null);
    const lease = runtimeLease.acquire("chat", "test")!;
    try {
      expect(await call("foundryModelLoad", "phi")).toMatchObject({ ok: false, message: expect.stringMatching(/model task is running/) });
      const file = path.join(scratch, "a.wav");
      fs.writeFileSync(file, "x");
      expect(await call("foundryTranscribe", { file })).toMatchObject({ ok: false, error: expect.stringMatching(/model task is running/) });
    } finally { lease.release(); }
  });

  it("transcribes an audio file that exists", async () => {
    expect(await call("foundryTranscribe", { file: "Z:/none.wav" })).toMatchObject({ ok: false, error: expect.stringMatching(/does not exist/) });
    expect(await call("foundryTranscribe", { file: os.tmpdir() })).toMatchObject({ ok: false });
    const file = path.join(scratch, "a.wav");
    fs.writeFileSync(file, "x");
    expect(await call("foundryTranscribe", { file, model: "whisper", language: 5 })).toEqual({ ok: true, text: "hello" });
    expect(host!.transcribe).toHaveBeenCalledWith({ file, model: "whisper", language: undefined });
  });

  it("gives an empty catalog when discovery fails", async () => {
    entries.mockRejectedValueOnce(new Error("x"));
    expect(await call("foundryEntries")).toEqual([]);
  });
});
