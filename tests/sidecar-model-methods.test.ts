import { describe, expect, it, vi, beforeEach } from "vitest";
import { SidecarDispatcher } from "../src/sidecar/protocol";
import { registerModels, type ModelDeps } from "../src/sidecar/register/models";
import { DYNAMIC_DATA } from "../src/core/dynamic-data";
import { packParts } from "../src/core/dynamic";
import type { CatalogEntry } from "../src/shared/types";

/**
 * The sidecar's model methods: installing one model (with the other name of a native
 * bundle, and the GGUF of the same model when this chip has no bundle), a whole Dynamic
 * pack (stopping at a cancellation), removing models, and the checks each method makes
 * on what the window sends before anything runs.
 */

const entry = (o: Partial<CatalogEntry>): CatalogEntry => ({ id: "m", name: "M", repo: "org/m", quant: "Q4_0", engine: "llama_cpp", role: "chat", architecture: "x", sizeGB: 1, recommendedContext: 4096, sampling: {}, ...o } as unknown as CatalogEntry);

let deps: ModelDeps;
let events: Array<{ name: string; payload: any }>;
let d: SidecarDispatcher;
const call = async (method: string, ...args: unknown[]) => {
  const r = await d.respond({ t: "req", id: "1", method, args });
  if (!r.ok) throw new Error(r.error);
  return r.result as any;
};

beforeEach(() => {
  events = [];
  deps = {
    hf: { search: vi.fn(async (q: string) => [{ id: q }]), browse: vi.fn(async () => { throw new Error("rate limited"); }) },
    docker: { models: vi.fn(async () => []), tags: vi.fn(async () => []) },
    nativeBundles: vi.fn(async () => { throw new Error("offline"); }),
    chatHardware: vi.fn(async () => ({ ramGB: 16 })),
    hardware: vi.fn(async () => ({ ramGB: 16 })),
    settings: () => ({}),
    saveCustom: vi.fn(),
    customModels: () => [entry({ id: "custom:1" })],
    refreshInstalledOnly: vi.fn(async () => [entry({ id: "local:2" })]),
    pulls: new Map(),
    foundryDownloads: new Map(),
    installEntry: vi.fn(async () => ({ ok: true })),
    installPackModel: vi.fn(async () => ({ done: true, failures: [] })),
    installFoundryEntry: vi.fn(async () => ({ ok: true })),
    uninstallFoundryEntry: vi.fn(async () => ({ ok: true, message: "gone" })),
    checkNewModel: vi.fn(async () => {}),
    removeGeniexModel: vi.fn(async () => ({ ok: true, out: " removed \n" })),
    geniexExe: () => "geniex.exe",
    emitEvent: (name: string, payload: unknown) => { events.push({ name, payload }); },
    recordEvidence: vi.fn(async () => undefined),
    installedEntries: vi.fn(async () => []),
    isFoundryEntry: (e: CatalogEntry) => e.id.startsWith("foundry:"),
    allEntries: () => [],
    speedFile: () => "speeds.json",
    readJson: (<T>(_f: string, fb: T) => fb) as ModelDeps["readJson"],
    write: vi.fn(async () => {}),
  } as unknown as ModelDeps;
  d = new SidecarDispatcher();
  registerModels(d, deps);
});

describe("installing one model", () => {
  it("hands a Foundry Local model to Foundry", async () => {
    expect(await call("install", entry({ id: "foundry:phi" }))).toEqual({ ok: true });
    expect(deps.installFoundryEntry).toHaveBeenCalled();
    expect(deps.installEntry).not.toHaveBeenCalled();
  });

  it("load-tests a model once it is installed", async () => {
    expect(await call("install", entry({}))).toEqual({ ok: true });
    expect(deps.checkNewModel).toHaveBeenCalledTimes(1);
  });

  it("tries the other name of a native bundle before giving up", async () => {
    (deps.installEntry as any).mockResolvedValueOnce({ ok: false, error: "not found" }).mockResolvedValueOnce({ ok: true });
    const e = entry({ engine: "qairt", repo: "ai-hub-models/Foo", quant: "w4a16" });
    expect(await call("install", e)).toEqual({ ok: true });
    expect((deps.installEntry as any).mock.calls[1][1]).toMatch(/^qualcomm\/Foo/);
  });

  it("keeps a cancelled install cancelled, never retrying it under another name", async () => {
    (deps.installEntry as any).mockResolvedValueOnce({ ok: false, cancelled: true });
    expect(await call("install", entry({ engine: "qairt", repo: "ai-hub-models/Foo" }))).toEqual({ ok: false, cancelled: true });
    expect(deps.installEntry).toHaveBeenCalledTimes(1);
    expect(deps.checkNewModel).not.toHaveBeenCalled();
  });

  it("reports a failed plain install without looking for another build", async () => {
    (deps.installEntry as any).mockResolvedValue({ ok: false, error: "disk" });
    expect(await call("install", entry({}))).toEqual({ ok: false, error: "disk" });
    expect(deps.installPackModel).not.toHaveBeenCalled();
  });

  it("falls back to the GGUF of the same model when this chip has no bundle a pack knows", async () => {
    const native = packParts(DYNAMIC_DATA.packs["2B"]).find((m) => m.repo.startsWith("ai-hub-models/") && m.altRepos?.length)!;
    (deps.installEntry as any).mockResolvedValue({ ok: false, error: "no build for this chip" });
    expect(await call("install", entry({ engine: "qairt", repo: native.repo }))).toEqual({ ok: true });
    expect((deps.installPackModel as any).mock.calls[0][0].ref).toBe(native.ref);
    (deps.installPackModel as any).mockResolvedValueOnce({ done: false, failures: ["x"] });
    expect(await call("install", entry({ engine: "qairt", repo: native.repo }))).toEqual({ ok: false, error: "no build for this chip" });
    // a bundle no pack knows has nothing to fall back on
    expect(await call("install", entry({ engine: "qairt", repo: "ai-hub-models/Unknown" }))).toMatchObject({ ok: false });
  });

  it("cancels a GenieX pull or a Foundry download by its ref", async () => {
    const cancel = vi.fn(), abort = vi.fn();
    deps.pulls.set("a", { cancel } as never);
    deps.foundryDownloads.set("b", { abort } as never);
    await call("cancelInstall", "a");
    await call("cancelInstall", "b");
    await call("cancelInstall", "none");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("removes a model through Foundry or GenieX, trimming what GenieX said", async () => {
    expect(await call("uninstall", entry({ id: "foundry:phi" }))).toEqual({ ok: true, message: "gone" });
    expect(await call("uninstall", entry({}))).toEqual({ ok: true, message: "removed" });
    expect((deps.removeGeniexModel as any).mock.calls[0][0]).toBe("org/m:Q4_0");
  });
});

describe("finding models", () => {
  it("searches only with text", async () => {
    expect(await call("hfSearch", 5)).toEqual([]);
    expect(await call("hfSearch", "qwen")).toEqual([{ id: "qwen" }]);
  });

  it("notes each source that failed and still answers", async () => {
    const r = await call("browse", { sources: ["hf", "docker", "aihub"], sort: "recent", quants: [], levels: [], query: "" });
    expect(r.notes).toEqual(expect.arrayContaining(["Hugging Face: rate limited", "Qualcomm AI Hub: offline"]));
    expect(deps.docker.models).toHaveBeenCalledWith("updated");
    await call("browse", { sources: ["docker"], sort: "downloads", quants: [], levels: [], query: "" });
    expect(deps.docker.models).toHaveBeenLastCalledWith("pulls");
  });

  it("refuses a Docker name that is not text or too long", async () => {
    expect(await call("dockerVariants", 3)).toEqual([]);
    expect(await call("dockerVariants", "x".repeat(201))).toEqual([]);
    expect(deps.docker.tags).not.toHaveBeenCalled();
  });

  it("downloads a library only from an https address", async () => {
    expect(await call("fetchLibrary", "http://example.com/a.js")).toMatchObject({ ok: false, error: expect.stringMatching(/https/) });
    expect(await call("fetchLibrary", `https://${"a".repeat(600)}`)).toMatchObject({ ok: false });
    expect(await call("fetchLibrary", null)).toMatchObject({ ok: false });
  });

  it("lists the person's own models and the ones found installed", async () => {
    expect((await call("customEntries")).map((e: CatalogEntry) => e.id)).toEqual(["custom:1", "local:2"]);
  });
});

describe("GenieX's own model commands", () => {
  it("checks the name and the type before setting a model's type", async () => {
    expect(await call("geniexSetType", {})).toMatchObject({ ok: false, message: "Name the model first." });
    expect(await call("geniexSetType", { name: "m", type: "tts" })).toMatchObject({ ok: false, message: "The type must be llm or vlm." });
  });

  it("checks the path, the name and the type before importing a local model", async () => {
    expect(await call("geniexPullLocal", {})).toMatchObject({ ok: false, error: expect.stringMatching(/Choose a model folder/) });
    expect(await call("geniexPullLocal", { path: "Z:/does/not/exist" })).toMatchObject({ ok: false, error: expect.stringMatching(/does not exist/) });
    expect(await call("geniexPullLocal", { path: ".", name: "bad name!" })).toMatchObject({ ok: false, error: expect.stringMatching(/local\/my-model/) });
    expect(await call("geniexPullLocal", { path: ".", name: "local/m", type: "tts" })).toMatchObject({ ok: false, error: expect.stringMatching(/llm or vlm/) });
  });

  it("reports a GenieX that cannot be found as a refusal, not a crash", async () => {
    deps.geniexExe = () => { throw new Error("geniex.exe is not installed"); };
    d = new SidecarDispatcher();
    registerModels(d, deps);
    expect(await call("geniexConfigList")).toEqual({ ok: false, error: "geniex.exe is not installed" });
    expect(await call("geniexClean")).toEqual({ ok: false, message: "geniex.exe is not installed" });
  });
});

describe("Dynamic packs", () => {
  it("installs only what is missing, one model after another, and says how each went", async () => {
    const pack = DYNAMIC_DATA.packs["9B"];
    const parts = packParts(pack);
    const first = parts[0];
    (deps.installedEntries as any).mockResolvedValue([entry({ id: first.ref, repo: first.repo, name: first.name, quant: first.quant, dynamicRef: first.ref } as never)]);
    (deps.installPackModel as any).mockResolvedValueOnce({ done: false, failures: ["hf: 404", "mirror: 500"] });
    await call("installDynamic", "9B");
    const said = events.filter((e) => e.name === "dynamicInstall").map((e) => e.payload);
    expect(said.filter((p) => p.phase === "start")).toHaveLength(parts.length - 1);
    expect(said[1]).toMatchObject({ phase: "error", error: expect.stringContaining("hf: 404; mirror: 500") });
    expect(said.at(-1)).toMatchObject({ phase: "done", step: parts.length - 1, total: parts.length - 1 });
  });

  it("stops the whole pack at a cancellation", async () => {
    (deps.installPackModel as any).mockResolvedValueOnce({ done: false, failures: [], cancelled: true });
    await call("installDynamic", "9B");
    const said = events.map((e) => e.payload);
    expect(said).toHaveLength(2);
    expect(said[1]).toMatchObject({ phase: "error", cancelled: true, error: expect.stringMatching(/^Stopped before/) });
  });

  it("does nothing for a pack or a model it does not know", async () => {
    await call("installDynamic", "nope");
    await call("installDynamicModel", "nope", "x");
    await call("installDynamicModel", "9B", "not-a-ref");
    expect(events).toEqual([]);
    expect(await call("uninstallDynamic", "nope")).toEqual({ ok: false, removed: [], failed: [] });
  });

  it("installs one model of a pack and says when it failed or was stopped", async () => {
    const m = packParts(DYNAMIC_DATA.packs["9B"])[1];
    await call("installDynamicModel", "9B", m.ref);
    expect(events.map((e) => e.payload.phase)).toEqual(["start", "done"]);
    (deps.installPackModel as any).mockResolvedValueOnce({ done: false, failures: ["a"], cancelled: true });
    await call("installDynamicModel", "9B", m.ref);
    expect(events.at(-1)!.payload).toMatchObject({ error: "Stopped before the install finished.", cancelled: true });
    (deps.installPackModel as any).mockResolvedValueOnce({ done: false, failures: ["a"] });
    await call("installDynamicModel", "9B", m.ref);
    expect(events.at(-1)!.payload.error).toMatch(/from any provider\. a$/);
  });

  it("removes every installed model of a pack and lists what could not be removed", async () => {
    const parts = packParts(DYNAMIC_DATA.packs["9B"]);
    (deps.installedEntries as any).mockResolvedValue(parts.slice(0, 2).map((m) => entry({ id: m.ref, repo: m.repo, name: m.name, quant: m.quant, dynamicRef: m.ref } as never)));
    (deps.removeGeniexModel as any).mockResolvedValueOnce({ ok: true, out: "" }).mockResolvedValueOnce({ ok: false, out: "locked" });
    expect(await call("uninstallDynamic", "9B")).toEqual({ ok: false, removed: [parts[0].name], failed: [parts[1].name] });
  });

  it("reports only the speeds measured here, under the pack model's ref", async () => {
    const m = packParts(DYNAMIC_DATA.packs["9B"])[0];
    deps.allEntries = () => [entry({ id: "cat-id", dynamicRef: m.ref } as never), entry({ id: "never-timed", repo: "x/y" })];
    deps.readJson = (<T>() => ({ "cat-id": 14.5 }) as T) as ModelDeps["readJson"];
    d = new SidecarDispatcher();
    registerModels(d, deps);
    expect(await call("speedsByRef")).toEqual({ [m.ref]: 14.5 });
  });

  it("keys each compiled window by the bundle's canonical name", async () => {
    // what is found depends on the bundles installed on this PC: only the shape is checked
    for (const [k, v] of Object.entries(await call("compiledContexts"))) {
      expect(k).toMatch(/^qualcomm\//);
      expect(typeof v).toBe("number");
    }
  });
});
