import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { SidecarDispatcher } from "../src/sidecar/protocol";
import { registerVoice } from "../src/sidecar/register/voice";
import { registerTasks } from "../src/sidecar/register/tasks";
import { defaultVoiceModel } from "../src/core/voiceModels";
import { JsonStore } from "../src/core/library";
import { runtimeLease } from "../src/core/lease";
import type { ScheduledTask, VoiceSettings } from "../src/shared/types";

const respond = async (d: SidecarDispatcher, method: string, ...args: unknown[]) => {
  const r = await d.respond({ t: "req", id: "1", method, args });
  if (!r.ok) throw new Error(r.error);
  return r.result as any;
};

describe("the voice methods", () => {
  const stt = defaultVoiceModel("stt"), tts = defaultVoiceModel("tts");
  let installed: Set<string>;
  let settings: VoiceSettings;
  let voice: any;
  let ensure: ReturnType<typeof vi.fn>;
  let d: SidecarDispatcher;
  const call = (m: string, ...a: unknown[]) => respond(d, m, ...a);

  beforeEach(() => {
    installed = new Set();
    settings = { sttModelId: null, ttsModelId: null, ttsSid: 2, ttsSpeed: 1.1, minLevel: 0.01 } as unknown as VoiceSettings;
    voice = {
      isInstalled: (m: { id: string }) => installed.has(m.id),
      models: vi.fn(() => ["list"]),
      status: vi.fn(() => ({ stt: false, tts: false })),
      download: vi.fn(async (id: string) => { installed.add(id); }),
      cancelDownload: vi.fn(),
      remove: vi.fn(async () => {}),
      transcribe: vi.fn(async (s: Float32Array, rate: number, partial: boolean) => ({ text: `${s.length}@${rate}${partial ? "~" : ""}` })),
      speak: vi.fn(async () => {}),
      cancelSpeak: vi.fn(),
    };
    ensure = vi.fn(async () => {});
    d = new SidecarDispatcher();
    registerVoice(d, {
      voice,
      voiceSettings: () => settings,
      saveSettings: (patch) => { settings = { ...settings, ...(patch.voice as object) }; return { voice: settings } as never; },
      ensureVoice: ensure as never,
    });
  });

  it("reads samples sent as an array, as numbered keys, or as a typed array, and refuses anything else", async () => {
    expect(await call("transcribe", [0.1, 0.2], 0)).toEqual({ text: "2@16000" });
    expect(await call("transcribe", { 0: 0.5, 1: 0.5, 2: 0.5, extra: "x" }, 8000, true)).toEqual({ text: "3@8000~" });
    await expect(call("transcribe", {}, 16000)).rejects.toThrow("No audio samples arrived.");
    await expect(call("transcribe", "abc", 16000)).rejects.toThrow("No audio samples arrived.");
    // the speech model is loaded first when it is not running
    expect(ensure).toHaveBeenCalled();
    voice.status.mockReturnValue({ stt: true, tts: true });
    ensure.mockClear();
    await call("transcribe", [1], 16000);
    expect(ensure).not.toHaveBeenCalled();
  });

  it("forgets the chosen model when it is removed, and only that one", async () => {
    settings = { ...settings, sttModelId: "a", ttsModelId: "b" };
    await call("voiceRemove", "a");
    expect(settings).toMatchObject({ sttModelId: null, ttsModelId: "b" });
    await call("voiceRemove", "zzz");
    expect(settings).toMatchObject({ ttsModelId: "b" });
  });

  it("lists the speech models still to install", async () => {
    expect(await call("voiceNeeds", ["stt", "tts"])).toEqual([{ kind: "stt", model: stt }, { kind: "tts", model: tts }]);
    installed.add(stt.id);
    settings = { ...settings, sttModelId: stt.id, ttsModelId: "not-a-model" };
    expect((await call("voiceNeeds", ["stt", "tts"])).map((n: any) => n.kind)).toEqual(["tts"]);
    expect(await call("voiceNeeds", "nonsense")).toEqual([]);
  });

  it("installs and chooses the default models, and stops at one that would not install", async () => {
    expect(await call("voiceQuickInstall", ["stt", "tts"])).toEqual({ ok: true });
    expect(settings).toMatchObject({ sttModelId: stt.id, ttsModelId: tts.id });
    installed.clear();
    voice.download.mockImplementation(async () => {});
    expect(await call("voiceQuickInstall", ["tts"])).toEqual({ ok: false, error: `${tts.name} could not be installed.` });
  });

  it("speaks with the chosen voice and speed, loading the voice first when needed", async () => {
    await call("speak", 7, "hello");
    expect(voice.speak).toHaveBeenCalledWith("7", "hello", 2, 1.1);
    expect(ensure).toHaveBeenCalledTimes(1);
  });

  it("keeps saved voice numbers within their limits and reloads only when a model setting changed", async () => {
    await call("saveVoice", { minLevel: 99, waitMs: -5 });
    expect(settings.minLevel).toBe(0.125);
    expect(settings.waitMs).toBe(500);
    expect(ensure).not.toHaveBeenCalled();
    await call("saveVoice", { sttLanguage: "ar" });
    expect(ensure).toHaveBeenCalledTimes(1);
  });

  it("answers the status even when the voice could not load", async () => {
    ensure.mockRejectedValueOnce(new Error("no model"));
    expect(await call("voiceApply")).toEqual({ stt: false, tts: false });
    await call("voiceCancelDownload", 1);
    await call("cancelSpeak", 2);
    await call("voiceDownload", 3);
    expect(voice.cancelDownload).toHaveBeenCalledWith("1");
    expect(voice.cancelSpeak).toHaveBeenCalledWith("2");
    expect(voice.download).toHaveBeenCalledWith("3");
    expect(await call("voiceModels")).toEqual(["list"]);
  });
});

describe("the scheduled task methods", () => {
  let dir: string;
  let store: JsonStore<ScheduledTask>;
  let execute: ReturnType<typeof vi.fn>;
  let bench = false;
  let d: SidecarDispatcher;
  const call = (m: string, ...a: unknown[]) => respond(d, m, ...a);
  const task = (o: Partial<ScheduledTask> = {}): ScheduledTask => ({ id: "t1", name: "Daily", prompt: "hi", enabled: true, schedule: { kind: "interval", everyMin: 30 }, runs: [], ...o } as unknown as ScheduledTask);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mkmn-tasks-"));
    store = new JsonStore<ScheduledTask>(path.join(dir, "tasks.json"));
    execute = vi.fn(async () => {});
    bench = false;
    d = new SidecarDispatcher();
    registerTasks(d, { taskStore: store, scheduler: { execute } as never, benchRunning: () => bench });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("refuses a schedule that cannot run, and plans the next run of one that can", async () => {
    await expect(call("saveTask", task({ schedule: { kind: "once", at: 1 } as never }))).rejects.toThrow("Pick a time in the future.");
    const before = Date.now();
    const [saved] = await call("saveTask", task());
    expect(saved.nextRun).toBeGreaterThanOrEqual(before + 30 * 60_000);
    expect(saved.created).toBeGreaterThanOrEqual(before);
  });

  it("keeps the planned run and creation time when only the text changes, and clears it when disabled", async () => {
    const [first] = await call("saveTask", task());
    const [same] = await call("saveTask", task({ prompt: "changed" } as never));
    expect(same.nextRun).toBe(first.nextRun);
    expect(same.created).toBe(first.created);
    const [off] = await call("saveTask", task({ enabled: false }));
    expect(off.nextRun).toBeNull();
    // a disabled task is not checked: an old one-off time may stay
    const [stale] = await call("saveTask", task({ enabled: false, schedule: { kind: "once", at: 1 } as never }));
    expect(stale.nextRun).toBeNull();
  });

  it("deletes a task", async () => {
    await call("saveTask", task());
    expect(await call("deleteTask", "t1")).toEqual([]);
    expect(await call("tasks")).toEqual([]);
  });

  it("does not start a task while the NPU is busy, and records why", async () => {
    await call("saveTask", task());
    bench = true;
    await call("runTask", "t1");
    expect(execute).not.toHaveBeenCalled();
    expect(store.get("t1")!.runs[0]).toMatchObject({ status: "error", error: "NPU is currently busy with another task" });
    bench = false;
    const lease = runtimeLease.acquire("chat", "test")!;
    try { await call("runTask", "t1"); } finally { lease.release(); }
    expect(store.get("t1")!.runs).toHaveLength(2);
    await call("runTask", "t1");
    expect(execute).toHaveBeenCalledWith("t1");
    await call("runTask", "missing");
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("keeps at most 20 run records", async () => {
    await call("saveTask", task());
    bench = true;
    for (let i = 0; i < 25; i++) await call("runTask", "t1");
    expect(store.get("t1")!.runs).toHaveLength(20);
  });

  it("refuses a chat id that is not a short text before touching any file", async () => {
    expect(await call("forgetConversation", "")).toEqual({ journals: 0, payloads: 0 });
    expect(await call("forgetConversation", 5)).toEqual({ journals: 0, payloads: 0 });
    expect(await call("forgetConversation", "x".repeat(201))).toEqual({ journals: 0, payloads: 0 });
  });
});
