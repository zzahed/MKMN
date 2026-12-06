import { describe, expect, it, vi } from "vitest";
import {
  FoundryHost, findFoundry, loadedVariant, parseCacheLocationJson, parseCacheLocationText, parseConfigJson, parseConfigText,
  parseDiagnosticsJson, parseModelInfoJson, parseModelInfoText, parseServerStatusJson, parseServerStatusText, parseVersion,
  type FoundryRunner
} from "../src/core/foundryHost";

/**
 * Foundry Local driven through its CLI: every answer below is what a version of the CLI
 * prints, fed to the host through a scripted runner, so the host's reading of it (JSON
 * first, the text table when there is no JSON, the older `service` group, refusals) is
 * checked without Foundry installed.
 */

type Reply = { code: number; out: string; notFound?: boolean } | Error;
function scripted(replies: Record<string, Reply | Reply[]>): { run: FoundryRunner; calls: string[] } {
  const calls: string[] = [];
  const queues = new Map(Object.entries(replies).map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]]));
  const run: FoundryRunner = async (args) => {
    const key = args.join(" ");
    calls.push(key);
    const q = queues.get(key);
    const r = q ? (q.length > 1 ? q.shift()! : q[0]) : { code: 1, out: "unknown command" };
    if (r instanceof Error) throw r;
    return r;
  };
  return { run, calls };
}
const okFetch = (body: unknown = { data: [] }, ok = true) => vi.fn(async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
const downFetch = vi.fn(async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;

describe("finding and naming Foundry Local", () => {
  it("prefers FOUNDRY_PATH, then the WindowsApps alias, then PATH", () => {
    expect(findFoundry({ FOUNDRY_PATH: "C:/f.exe" }, (p) => p === "C:/f.exe")).toBe("C:/f.exe");
    expect(findFoundry({ LOCALAPPDATA: "C:/L" }, (p) => p.includes("WindowsApps"))).toBe("C:/L\\Microsoft\\WindowsApps\\foundry.exe");
    expect(findFoundry({})).toBe("foundry.exe");
  });
  it("reads versions and the build it loaded", () => {
    expect(parseVersion("Foundry 0.12")).toEqual([0, 12, 0]);
    expect(parseVersion("none")).toBeNull();
    expect(parseVersion(null)).toBeNull();
    expect(loadedVariant("Loaded 'phi' (NPU  variant 'phi-qnn-npu:1') into memory")).toEqual({ device: "NPU", variant: "phi-qnn-npu:1" });
    expect(loadedVariant("Loaded")).toBeNull();
  });
});

describe("reading what the CLI prints", () => {
  it("reads the config as JSON or as its table", () => {
    expect(parseConfigJson({ settings: [{ key: "port", value: 5273, userSet: true }, { value: "x" }, null] })).toEqual([{ key: "port", value: "5273", userSet: true }]);
    expect(parseConfigJson({})).toBeNull();
    const table = "| Key | Value | Source |\n|---|---|---|\n| port | 5273 | user |\n| log-level | info | default |\n|  | x | y |\n| short |";
    expect(parseConfigText(table)).toEqual([{ key: "port", value: "5273", userSet: true }, { key: "log-level", value: "info", userSet: false }]);
    expect(parseConfigText("nothing")).toBeNull();
  });
  it("reads the cache location from JSON or from its note line", () => {
    expect(parseCacheLocationJson({ path: "C:\\c", userSet: true })).toEqual({ path: "C:\\c", userSet: true });
    expect(parseCacheLocationJson({ path: " " })).toBeNull();
    expect(parseCacheLocationText("■ note: C:\\Users\\me\\.foundry\\cache\n")).toEqual({ path: "C:\\Users\\me\\.foundry\\cache", userSet: false });
    expect(parseCacheLocationText("note: /home/me/cache")).toEqual({ path: "/home/me/cache", userSet: false });
    expect(parseCacheLocationText("nothing useful")).toBeNull();
  });
  it("reads the server status as JSON or as its table", () => {
    expect(parseServerStatusJson({ state: "Running", pid: 42, webUrls: ["http://127.0.0.1:5273", 3] })).toMatchObject({ running: true, pid: 42, webUrls: ["http://127.0.0.1:5273"] });
    expect(parseServerStatusJson({ state: "Stopped" })).toMatchObject({ running: false });
    expect(parseServerStatusJson({ running: false, state: "Running" })).toMatchObject({ running: false });
    expect(parseServerStatusJson({ other: 1 })).toBeNull();
    expect(parseServerStatusJson(null)).toBeNull();
    const text = "State     Running\nPID: 77\nStarted at   10:00\nUptime  5m\nWeb URLs http://127.0.0.1:5273 http://[::1]:5273\nLog file  C:\\f.log";
    expect(parseServerStatusText(text)).toEqual({ running: true, state: "Running", pid: 77, webUrls: ["http://127.0.0.1:5273", "http://[::1]:5273"], startedAt: "10:00", uptime: "5m", logFile: "C:\\f.log" });
    expect(parseServerStatusText("The server is not running.")).toMatchObject({ running: false, state: "stopped" });
    expect(parseServerStatusText("Running: yes")).toMatchObject({ running: true });
    expect(parseServerStatusText("")).toBeNull();
  });
  it("reads the full status report, keeping only the parts it understands", () => {
    const d = parseDiagnosticsJson({
      system: { operatingSystem: "Windows", logicalCores: 12, gpus: [{ name: "Adreno", vendor: "Qualcomm" }, { vendor: "x" }], npus: [{ name: "Hexagon" }, 5] },
      service: { state: "Running", ready: true, webUrls: ["http://a"], cliVersion: "0.12", sdkVersion: 3, other: "x" },
      models: { available: 10, loaded: 1, cached: "2" },
      connectivity: { localServiceReachable: true, modelRegistryReachable: false },
      warnings: ["slow disk", 4],
    });
    expect(d?.system?.gpus).toEqual([{ name: "Adreno", vendor: "Qualcomm", videoMemoryBytes: null }]);
    expect(d?.system?.npus).toEqual([{ name: "Hexagon", vendor: null }]);
    expect(d?.service?.versions).toEqual({ cliVersion: "0.12", sdkVersion: "3" });
    expect(d?.warnings).toEqual(["slow disk"]);
    expect(parseDiagnosticsJson({ service: { state: "x" } })?.system).toBeNull();
    expect(parseDiagnosticsJson({ unrelated: 1 })).toBeNull();
    expect(parseDiagnosticsJson("text")).toBeNull();
  });
  it("reads a model's details with each variant's execution provider", () => {
    const info = parseModelInfoJson({ model: { alias: "phi", fileSizeMb: 2048, device: "npu", supportsToolCalling: true, variants: [{ id: "phi-npu:1", device: "npu", executionProvider: "QNN", fileSizeMb: 1024, cached: true }, { displayName: "no id" }] } });
    expect(info).toMatchObject({ alias: "phi", displayName: "phi", sizeGB: 2, device: "NPU", supportsToolCalling: true });
    expect(info?.variants).toEqual([{ id: "phi-npu:1", displayName: "phi-npu:1", device: "NPU", executionProvider: "QNN", sizeGB: 1, cached: true }]);
    expect(parseModelInfoJson({ alias: "" })).toBeNull();
    const text = "| Field | Value |\n|---|---|\n| Alias | phi |\n| Model ID | phi:1 |\n| Tools | yes |\n| Empty | |";
    expect(parseModelInfoText(text)).toMatchObject({ alias: "phi", id: "phi:1", supportsToolCalling: true, variants: [] });
    expect(parseModelInfoText("| Field | Value |\n| Model ID | x |")).toBeNull();
  });
});

describe("the server", () => {
  it("starts the server, reads where it listens, and asks a ready port again until it opens", async () => {
    const { run } = scripted({ "server start": { code: 0, out: "Server ready (http://127.0.0.1:5273)" } });
    let tries = 0;
    const fetchFn = vi.fn(async () => { if (++tries < 3) throw new Error("refused"); return { ok: true, json: async () => ({}) }; }) as unknown as typeof fetch;
    const h = new FoundryHost(run, () => {}, fetchFn);
    h.readyPollMs = 1;
    expect(await h.serviceUrl()).toBe("http://127.0.0.1:5273");
    expect(h.recent.at(-1)).toContain("server start");
    // a second call reuses the address while it answers
    expect(await h.serviceUrl()).toBe("http://127.0.0.1:5273");
  });

  it("falls back to the JSON status, then restarts a daemon that answers wrongly", async () => {
    const { run, calls } = scripted({
      "server start": { code: 0, out: "started" },
      "server status": { code: 0, out: "nothing here" },
      "server status -o json": { code: 0, out: '{"webUrls":["http://127.0.0.1:6000"]}' },
      "server restart": { code: 0, out: "restarted at http://127.0.0.1:6001" },
    });
    const fetchFn = vi.fn(async (url: string) => ({ ok: url.includes("6001"), json: async () => ({}) })) as unknown as typeof fetch;
    const log = vi.fn();
    const h = new FoundryHost(run, log, fetchFn);
    expect(await h.serviceUrl()).toBe("http://127.0.0.1:6001");
    expect(calls).toContain("server restart");
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/restart brought it back/));
  });

  it("uses the older service group, and says why when nothing answers, with the last log lines", async () => {
    const { run } = scripted({
      "server start": { code: 1, out: "unknown command 'server'" },
      "service start": { code: 0, out: "" },
      "service status": { code: 1, out: "" },
      "service status -o json": new Error("boom"),
      "service restart": { code: 0, out: "" },
      "server logs -n 20": { code: 1, out: "Unrecognized command" },
      "service logs -n 20": { code: 0, out: "\x1b[31mline 1\x1b[0m\nbind failed\n" },
    });
    const h = new FoundryHost(run, () => {}, downFetch);
    h.readyWaitMs = 0;
    await expect(h.serviceUrl()).rejects.toThrow(/did not answer.*last log lines: line 1 \| bind failed/);
  });

  it("restarts with whichever group exists, and reports a failed restart", async () => {
    const h1 = new FoundryHost(scripted({ "server restart": { code: 0, out: "ok" } }).run);
    await h1.restart();
    expect(h1.recent[0]).toMatch(/server restart/);
    await expect(new FoundryHost(scripted({ "server restart": { code: 2, out: "port busy" } }).run).restart()).rejects.toThrow("port busy");
    await expect(new FoundryHost(scripted({}).run).restart()).rejects.toThrow(/does not know a server restart/);
    expect(await new FoundryHost(scripted({}).run).logs()).toBe("");
  });

  it("checks the port and idle timeout before starting, and reads the address back", async () => {
    const { run, calls } = scripted({
      "server start --port 5273 --idle-timeout 0": { code: 0, out: "" },
      "server status -o json": { code: 0, out: '{"running":true,"webUrls":["http://127.0.0.1:5273"]}' },
      "server stop": { code: 1, out: "already stopped" },
    });
    const h = new FoundryHost(run);
    expect(await h.serverAction("start", { port: 70000 })).toMatchObject({ ok: false, message: expect.stringMatching(/port must be/) });
    expect(await h.serverAction("start", { idleTimeoutMinutes: -1 })).toMatchObject({ ok: false, message: expect.stringMatching(/idle timeout/) });
    expect(await h.serverAction("start", { port: 5273, idleTimeoutMinutes: 0 })).toMatchObject({ ok: true, message: "The Foundry Local server was started." });
    expect(calls).toContain("server start --port 5273 --idle-timeout 0");
    // a stop that failed while the server still runs is reported by the server's state
    expect(await h.serverAction("stop")).toMatchObject({ ok: true, message: "already stopped" });
  });

  it("reads the server status from the text table when there is no JSON", async () => {
    const h = new FoundryHost(scripted({ "server status": { code: 0, out: "State  Stopped" } }).run);
    expect(await h.serverStatus()).toMatchObject({ running: false, state: "Stopped" });
    expect(await new FoundryHost(scripted({ "server status": { code: 3, out: "x" } }).run).serverStatus()).toBeNull();
  });

  it("returns the diagnostics as JSON, as text, or as the last words of a failure", async () => {
    expect((await new FoundryHost(scripted({ "status -o json": { code: 0, out: '{"service":{"state":"ok"}}' } }).run).diagnostics()).data).not.toBeNull();
    expect(await new FoundryHost(scripted({ status: { code: 0, out: "  all good  " } }).run).diagnostics()).toEqual({ data: null, text: "all good" });
    expect((await new FoundryHost(scripted({ status: { code: 1, out: "failed badly" } }).run).diagnostics()).data).toBeNull();
  });
});

describe("the cache and the settings", () => {
  const TABLE = "Alias      Size     Device   Loaded\nphi        2.1 GB   NPU      ●\nphi        3 GB     CPU      ○\nqwen       600 MB   CPU      ○\n";

  it("reads the cache from the text table when JSON is refused, then from `cache ls`", async () => {
    const h = new FoundryHost(scripted({ "cache list -o json": { code: 1, out: "" }, "cache list": { code: 1, out: "" }, "cache ls": { code: 0, out: TABLE } }).run);
    const rows = await h.cached();
    expect(rows?.map((r) => `${r.alias}/${r.device}/${r.loaded}`)).toEqual(["phi/NPU/true", "phi/CPU/false", "qwen/CPU/false"]);
    expect(await h.cached(true)).toHaveLength(3);
    expect(await new FoundryHost(scripted({ "cache list": { code: 0, out: "  " } }).run).cached()).toBeNull();
    // the inventory must be complete: a table without a Loaded column is not enough
    expect(await new FoundryHost(scripted({ "cache list": { code: 0, out: "Alias  Size  Device\nphi  2 GB  NPU\n" } }).run).cached(true)).toBeNull();
  });

  it("chooses the cached build for the device asked, or the best one", async () => {
    const h = new FoundryHost(scripted({ "cache list": { code: 0, out: TABLE } }).run);
    expect(await h.selectVariant("PHI", "cpu")).toEqual({ alias: "phi", device: "CPU" });
    expect(await h.selectVariant("phi", null)).toEqual({ alias: "phi", device: "NPU" });
    expect(await h.selectVariant("qwen", "npu")).toEqual({ error: "no cached NPU build of qwen (cached: CPU)" });
    expect(await h.selectVariant("llama", null)).toEqual({ error: "llama is not in the Foundry Local cache (install it first)" });
    expect(await new FoundryHost(scripted({}).run).selectVariant("x", null)).toMatchObject({ error: expect.stringMatching(/could not be read/) });
  });

  it("reads the config and cache location, JSON first", async () => {
    const h = new FoundryHost(scripted({ "config show": { code: 0, out: "| port | 1 | user |" }, "cache location": { code: 0, out: "note: C:\\c" } }).run);
    expect(await h.config()).toEqual([{ key: "port", value: "1", userSet: true }]);
    expect(await h.cacheLocation()).toEqual({ path: "C:\\c", userSet: false });
    const j = new FoundryHost(scripted({ "config show -o json": { code: 0, out: '{"settings":[]}' }, "cache location -o json": { code: 0, out: '{"path":"D:\\\\m"}' } }).run);
    expect(await j.config()).toEqual([]);
    expect(await j.cacheLocation()).toEqual({ path: "D:\\m", userSet: false });
    expect(await new FoundryHost(scripted({}).run).config()).toBeNull();
    expect(await new FoundryHost(scripted({}).run).cacheLocation()).toBeNull();
  });

  it("sets and resets only known settings with a value of sensible length", async () => {
    const { run, calls } = scripted({ "config set port 6000 --force": { code: 0, out: "" }, "config reset --force": { code: 0, out: "" }, "config reset log-level --force": { code: 4, out: "" } });
    const h = new FoundryHost(run);
    expect(await h.configSet("colour", "red")).toMatchObject({ ok: false });
    expect(await h.configSet("port", "  ")).toEqual({ ok: false, message: "A value is needed for port." });
    expect(await h.configSet("port", "9".repeat(1001))).toMatchObject({ ok: false, message: expect.stringMatching(/too long/) });
    expect(await h.configSet("port", " 6000 ")).toEqual({ ok: true, message: "port set to 6000." });
    expect(await h.configReset("colour")).toMatchObject({ ok: false });
    expect(await h.configReset()).toEqual({ ok: true, message: "All settings reset." });
    expect(await h.configReset("log-level")).toEqual({ ok: false, message: "exit 4" });
    expect(calls).toContain("config set port 6000 --force");
  });

  it("moves the cache and removes one model or all of them, unloading first", async () => {
    const { run, calls } = scripted({
      "cache cd D:\\m --force": { code: 0, out: "" },
      "cache remove phi --force": { code: 0, out: "" },
      "cache remove --force": { code: 0, out: "" },
      "cache list": { code: 0, out: TABLE },
    });
    const h = new FoundryHost(run);
    expect(await h.cacheSet("")).toMatchObject({ ok: false, message: "Choose a cache folder first." });
    expect(await h.cacheSet("x".repeat(2001))).toMatchObject({ ok: false });
    expect(await h.cacheSet("D:\\m")).toEqual({ ok: true, message: "The cache now uses D:\\m." });
    expect(await h.cacheRemove("phi")).toEqual({ ok: true, message: "removed phi" });
    expect(calls).toContain("model unload phi");
    expect(await h.cacheRemove()).toEqual({ ok: true, message: "All cached models removed." });
  });
});

describe("models", () => {
  const cache = { "cache list": { code: 0, out: "Alias  Size  Device  Loaded\nphi  2 GB  NPU  ○\n" } };

  it("loads the cached build, takes the id from the server, and records what it loaded", async () => {
    const { run } = scripted({ ...cache, "server start": { code: 0, out: "http://127.0.0.1:5273" }, "model load phi": { code: 0, out: "Loaded 'phi' (GPU variant 'phi-gpu:2')" } });
    const log = vi.fn();
    const h = new FoundryHost(run, log, okFetch({ data: [{ id: "phi-gpu:2" }, { id: "other" }] }));
    expect(await h.loadModel("phi", "npu")).toEqual({ ok: true, message: "Loaded phi on GPU (phi-gpu:2)." });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/GPU build of phi although the npu build/));
    const loaded = await h.load("phi", null);
    expect(loaded).toEqual({ endpoint: "http://127.0.0.1:5273/v1", modelId: "phi-gpu:2", device: "GPU", variant: "phi-gpu:2", alias: "phi" });
    // no version was read: the status line says so even with a model loaded
    expect(h.statusLine()).toBe("not installed");
  });

  it("reports a device other than the one asked, and a load that failed", async () => {
    const { run } = scripted({ ...cache, "server start": { code: 0, out: "http://127.0.0.1:5273" }, "model load phi": [{ code: 0, out: "Loaded 'phi' (CPU variant 'phi-cpu')" }, { code: 1, out: "out of memory\n" }] });
    const log = vi.fn();
    const h = new FoundryHost(run, log, okFetch({ data: "nope" }));
    expect(await h.loadModel("phi", "NPU")).toEqual({ ok: true, message: "Loaded phi on CPU (phi-cpu)." });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/reporting the mismatch/));
    expect(await h.loadModel("phi")).toEqual({ ok: false, message: "Foundry Local did not load phi: out of memory" });
  });

  it("unloads and throws when the load is cancelled", async () => {
    const ac = new AbortController();
    const run: FoundryRunner = async (args) => {
      if (args[0] === "cache") return { code: 0, out: "Alias  Size  Device  Loaded\nphi  2 GB  NPU  ○\n" };
      if (args.join(" ") === "server start") return { code: 0, out: "http://127.0.0.1:5273" };
      if (args[1] === "load") { ac.abort(); return { code: 1, out: "killed" }; }
      return { code: 0, out: "" };
    };
    await expect(new FoundryHost(run, () => {}, okFetch()).load("phi", null, ac.signal)).rejects.toThrow("cancelled");
  });

  it("downloads into the cache, and says why it could not", async () => {
    const h = new FoundryHost(scripted({ "model download a": { code: 0, out: "" }, "model download b": { code: 2, out: "\nnetwork\n" } }).run);
    expect(await h.download("a")).toEqual({ ok: true });
    expect(await h.download("b")).toEqual({ ok: false, error: "network" });
    const ac = new AbortController(); ac.abort();
    expect(await h.download("b", { signal: ac.signal })).toEqual({ ok: false, error: "cancelled" });
    expect(await new FoundryHost(scripted({ "model download c": { code: 3, out: "" } }).run).download("c")).toEqual({ ok: false, error: "no answer (exit 3)" });
  });

  it("reads a model's details, JSON first", async () => {
    const h = new FoundryHost(scripted({ "model info phi": { code: 0, out: "| Alias | phi |" } }).run);
    expect(await h.modelInfo("  ")).toEqual({ info: null, text: "" });
    expect((await h.modelInfo("phi")).info?.alias).toBe("phi");
    expect((await new FoundryHost(scripted({ "model info x -o json": { code: 0, out: '{"alias":"x"}' } }).run).modelInfo("x")).info?.alias).toBe("x");
    expect((await new FoundryHost(scripted({ "model info y": { code: 5, out: "no such model" } }).run).modelInfo("y"))).toEqual({ info: null, text: "no such model" });
  });

  it("checks each part of a registration before running it", async () => {
    const { run, calls } = scripted({});
    const h = new FoundryHost(run);
    const base = { path: "C:\\m", modelId: "my:1", task: "chat-completion" };
    expect(await h.registerModel({ ...base, path: "" })).toMatchObject({ message: "Choose the model folder first." });
    expect(await h.registerModel({ ...base, path: "x".repeat(2001) })).toMatchObject({ ok: false });
    expect(await h.registerModel({ ...base, modelId: "no-version" })).toMatchObject({ message: expect.stringMatching(/<name>:<version>/) });
    expect(await h.registerModel({ ...base, task: "dance" })).toMatchObject({ message: expect.stringMatching(/task must be one of/) });
    expect(await h.registerModel({ ...base, device: "tpu" })).toMatchObject({ message: "The device must be cpu, gpu or npu." });
    expect(await h.registerModel({ ...base, contextLength: -4 })).toMatchObject({ message: expect.stringMatching(/positive whole number/) });
    expect(calls).toEqual([]);
    await h.registerModel({ ...base, displayName: "Mine", device: "NPU", executionProvider: "QNN", contextLength: 4096 });
    expect(calls[0]).toBe("model register C:\\m my:1 --task chat-completion --display-name Mine --device npu --execution-provider QNN --context-length 4096");
  });

  it("unregisters, unloads and refuses an empty name", async () => {
    const h = new FoundryHost(scripted({ "model unregister phi --yes": { code: 0, out: "" } }).run);
    expect(await h.unregisterModel(" ")).toMatchObject({ ok: false });
    expect(await h.unregisterModel("phi")).toEqual({ ok: true, message: "Unregistered phi. Its files were left in place." });
    expect(await h.unloadModel("")).toMatchObject({ ok: false });
    expect(await h.unloadModel("phi")).toEqual({ ok: true, message: "Unloaded phi." });
  });

  it("transcribes a file and reads the text from whichever field the version uses", async () => {
    const h = new FoundryHost(scripted({
      "transcribe -f a.wav -m whisper -l en -o json": { code: 0, out: '{"transcription":" hello "}' },
      "transcribe -f b.wav -o json": { code: 0, out: "plain words" },
      "transcribe -f c.wav -o json": { code: 1, out: "model not cached" },
    }).run);
    expect(await h.transcribe({ file: "" })).toMatchObject({ ok: false, error: "Choose an audio file first." });
    expect(await h.transcribe({ file: "x".repeat(2001) })).toMatchObject({ ok: false });
    expect(await h.transcribe({ file: "a.wav", model: "whisper", language: "en" })).toEqual({ ok: true, text: "hello" });
    expect(await h.transcribe({ file: "b.wav" })).toEqual({ ok: true, text: "plain words" });
    expect(await h.transcribe({ file: "c.wav" })).toEqual({ ok: false, error: "model not cached" });
  });

  it("opens a report and says what happened", async () => {
    expect(await new FoundryHost(scripted({ report: { code: 0, out: "" } }).run).foundryReport()).toEqual({ ok: true, message: "GitHub issue opened" });
    expect(await new FoundryHost(scripted({ report: { code: 1, out: "" } }).run).foundryReport()).toEqual({ ok: false, message: "exit 1" });
  });
});

describe("what is in memory, and putting it down", () => {
  it("asks the server's loaded-models endpoint first, then the cache table", async () => {
    const { run } = scripted({ "server start": { code: 0, out: "http://127.0.0.1:5273" }, "cache list": { code: 0, out: "Alias  Size  Device  Loaded\nphi  2 GB  NPU  ●\n" } });
    const fetchFn = vi.fn(async (url: string) => ({ ok: true, json: async () => (url.endsWith("loadedmodels") ? ["a", { modelId: "b" }, { id: "c" }, { alias: "d" }, {}] : {}) })) as unknown as typeof fetch;
    const h = new FoundryHost(run, () => {}, fetchFn);
    expect(await h.loadedModels()).toEqual(["phi"]);
    await h.serviceUrl();
    expect(await h.loadedModels()).toEqual(["a", "b", "c", "d"]);
    // a list with an entry it could not name is not a full inventory
    expect(await h.loadedModels(true)).toEqual(["phi"]);
  });

  it("refuses a handoff it cannot prove, and unloads everything it knows of", async () => {
    await expect(new FoundryHost(scripted({}).run).releaseForHandoff()).rejects.toThrow(/could not report/);
    const loaded = "Alias  Size  Device  Loaded\nphi  2 GB  NPU  ●\n";
    const idle = "Alias  Size  Device  Loaded\nphi  2 GB  NPU  ○\n";
    const { run, calls } = scripted({ "cache list": [{ code: 0, out: loaded }, { code: 0, out: idle }] });
    await new FoundryHost(run).releaseForHandoff();
    expect(calls).toEqual(expect.arrayContaining(["model unload phi", "server stop", "service stop"]));
    const stuck = scripted({ "cache list": { code: 0, out: loaded } });
    await expect(new FoundryHost(stuck.run).releaseForHandoff()).rejects.toThrow("Foundry Local still has these models loaded: phi.");
    const quiet = scripted({ "cache list": { code: 0, out: idle } });
    await new FoundryHost(quiet.run).releaseForHandoff();
    expect(quiet.calls).not.toContain("server stop");
  });

  it("leaves an idle daemon alone, and stops one with a model in it", async () => {
    const idle = new FoundryHost(scripted({ "cache list": { code: 0, out: "Alias  Size  Device  Loaded\nphi  2 GB  NPU  ○\n" } }).run);
    expect(await idle.unloadIfLoaded()).toBe(false);
    const busy = scripted({ "cache list": { code: 0, out: "Alias  Size  Device  Loaded\nphi  2 GB  NPU  ●\n" } });
    expect(await new FoundryHost(busy.run).unloadIfLoaded()).toBe(true);
    expect(busy.calls).toContain("model unload phi");
  });

  it("says when it is not installed, idle, or which version it found", async () => {
    const h = new FoundryHost(scripted({ "--version": { code: 0, out: "0.12.1\nextra" } }).run);
    expect(h.statusLine()).toBe("not installed");
    expect(await h.discover()).toBe(true);
    expect(h.features.serverGroupKnown).toBe(true);
    expect(h.statusLine()).toBe("0.12.1 · idle");
    const missing = new FoundryHost(scripted({ "--version": { code: 1, out: "", notFound: true } }).run);
    expect(await missing.discover()).toBe(false);
    expect(missing.missing).toBe(true);
    const old = new FoundryHost(scripted({ "--version": { code: 0, out: "0.8.0" } }).run);
    await old.discover();
    expect(old.features.serverGroupKnown).toBe(false);
    expect(await new FoundryHost(scripted({ "--version": new Error("spawn failed") }).run).discover()).toBe(false);
  });
});
