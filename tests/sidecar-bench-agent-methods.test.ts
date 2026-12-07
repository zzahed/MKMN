import { describe, expect, it, vi } from "vitest";
import { SidecarDispatcher } from "../src/sidecar/protocol";
import { registerBench, type BenchDeps } from "../src/sidecar/register/bench";
import { registerAgent } from "../src/sidecar/register/agent";
import type { CatalogEntry } from "../src/shared/types";

const respond = async (d: SidecarDispatcher, method: string, ...args: unknown[]) => {
  const r = await d.respond({ t: "req", id: "1", method, args });
  if (!r.ok) throw new Error(r.error);
  return r.result as any;
};

describe("the benchmark methods", () => {
  const foundryEntry = { id: "foundry:phi", repo: "Phi-4-mini", name: "Phi" } as unknown as CatalogEntry;
  function setup(over: Partial<BenchDeps> = {}) {
    const runner = {
      testedKeys: () => new Set(["phi"]),
      state: () => ({ runDir: null }),
      results: () => [{ key: "a", tests: [{ id: "t", answer: "long answer", thinking: "long thought", score: 1 }] }],
      exportReport: vi.fn(async () => null),
      importMeasured: vi.fn(() => ({ ok: true })),
      stop: vi.fn(),
    };
    const deps: BenchDeps = {
      benchRunner: () => runner as never,
      currentBench: () => runner as never,
      startBench: vi.fn(async () => ({ ok: true })),
      benchRoot: () => "C:/bench",
      benchRosterAll: async () => [{ key: "phi", entryId: "foundry:phi" }, { key: "gone", entryId: "nowhere" }] as never,
      foundryHost: async () => ({ cached: async () => [{ alias: "PHI-4-MINI" }] }) as never,
      allEntries: () => [foundryEntry],
      isFoundryEntry: (e) => e.id.startsWith("foundry:"),
      geniexExe: () => { throw new Error("no geniex"); },
      write: vi.fn(async () => {}),
      ...over,
    };
    const d = new SidecarDispatcher();
    registerBench(d, deps);
    return { d, deps, runner };
  }

  it("marks a Foundry model installed from Foundry's own cache, and says the GenieX inventory is unknown", async () => {
    const { d } = setup();
    const r = await respond(d, "benchRoster");
    expect(r.inventoryKnown).toBe(false);
    expect(r.targets[0]).toMatchObject({ key: "phi", tested: true, installed: true, installedUnknown: false });
    expect(r.targets[1]).toMatchObject({ installed: false, installedUnknown: false });
    expect(r.folder).toBe("C:/bench");
    expect(Object.keys(r.costs)).toEqual(["launch", "express", "quick", "full"]);
  });

  it("reports Foundry models as unknown when Foundry or its cache cannot be read", async () => {
    const missing = setup({ foundryHost: async () => null });
    expect((await respond(missing.d, "benchRoster")).targets[0].installedUnknown).toBe(true);
    const broken = setup({ foundryHost: async () => ({ cached: async () => { throw new Error("x"); } }) as never });
    expect((await respond(broken.d, "benchRoster")).targets[0].installedUnknown).toBe(true);
  });

  it("strips the long texts from the results, and refuses to export an empty run", async () => {
    const { d } = setup();
    expect((await respond(d, "benchResults"))[0].tests[0]).toMatchObject({ answer: "", thinking: "", score: 1 });
    expect(await respond(d, "benchExport")).toEqual({ ok: false, error: "No finished model yet: there is nothing to export." });
    const done = setup();
    done.runner.exportReport.mockResolvedValueOnce({ dir: "D", report: "R", html: "H", files: ["f"] } as never);
    expect(await respond(done.d, "benchExport")).toEqual({ ok: true, dir: "D", report: "R", html: "H", files: ["f"] });
  });

  it("reveals a file or the results folder through the host, and says when it could not", async () => {
    const { d, deps } = setup();
    const revealed = respond(d, "benchReveal", null);
    await vi.waitFor(() => expect(deps.write).toHaveBeenCalled());
    const req = (deps.write as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(req).toMatchObject({ method: "revealPath", args: ["C:/bench"] });
    d.resolveHostResponse({ t: "res", id: req.id, ok: true, result: null });
    expect(await revealed).toBe(true);
    const failed = respond(d, "benchReveal", "C:/bench/report.md");
    await vi.waitFor(() => expect((deps.write as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2));
    const req2 = (deps.write as ReturnType<typeof vi.fn>).mock.calls[1][0];
    expect(req2.args).toEqual(["C:/bench/report.md"]);
    d.resolveHostResponse({ t: "res", id: req2.id, ok: false, error: "no explorer" });
    expect(await failed).toBe(false);
  });

  it("starts, stops and imports through the runner", async () => {
    const { d, deps, runner } = setup();
    expect(await respond(d, "benchStart", { mode: "quick" })).toEqual({ ok: true });
    expect(deps.startBench).toHaveBeenCalledWith({ mode: "quick" });
    await respond(d, "benchStop");
    expect(runner.stop).toHaveBeenCalled();
    expect(await respond(d, "benchImportResults")).toEqual({ ok: true });
    expect(await respond(d, "benchState")).toEqual({ runDir: null });
  });
});

describe("the Computer Use methods", () => {
  function setup() {
    const agentRuns = new Map<string, AbortController>();
    const docEditReviews = new Map<string, (ok: boolean) => void>();
    const runAgent = vi.fn(async () => {}), runDocEditAgent = vi.fn(async () => {});
    const d = new SidecarDispatcher();
    registerAgent(d, { agentRuns, docEditReviews, runAgent, runDocEditAgent });
    return { d, agentRuns, docEditReviews, runAgent, runDocEditAgent };
  }

  it("starts runs with their arguments as the right types", async () => {
    const s = setup();
    await respond(s.d, "agentRun", 7, "42", null, undefined);
    expect(s.runAgent).toHaveBeenCalledWith("7", 42, "", "");
    await respond(s.d, "agentDocEdit", "r", "C:/a.docx", "fix", "m");
    expect(s.runDocEditAgent).toHaveBeenCalledWith("r", "C:/a.docx", "fix", "m");
  });

  it("stops one run by id, or every run when no id is given", async () => {
    const s = setup();
    const a = new AbortController(), b = new AbortController();
    s.agentRuns.set("a", a); s.agentRuns.set("b", b);
    await respond(s.d, "agentStopRun", "a");
    expect([a.signal.aborted, b.signal.aborted]).toEqual([true, false]);
    await respond(s.d, "agentStopRun", "");
    expect(b.signal.aborted).toBe(true);
  });

  it("settles a review once, approving only a true answer", async () => {
    const s = setup();
    const decide = vi.fn();
    s.docEditReviews.set("r", decide);
    await respond(s.d, "agentDocEditDecide", "r", "yes");
    await respond(s.d, "agentDocEditDecide", "r", true);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith(false);
  });
});
