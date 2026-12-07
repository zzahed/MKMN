// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { BenchDashboard } from "../src/renderer/BenchDashboard";
import { summarize, type ModelResult } from "../src/core/bench";
import type { BenchLive, BenchState } from "../src/core/benchRunner";

/**
 * The benchmark as it runs: each step says what it is doing, the model's words stream in
 * with honest token figures, the machine's readings are drawn, and once a model is done
 * the results and charts appear and the report can be exported.
 */

afterEach(() => { cleanup(); vi.useRealTimers(); });

const fake = (name: string, tps: number): ModelResult => {
  const tests = ["math", "code_python", "writing_en"].map((section, i) => ({ id: section, section: section as never, title: section, score: (i + 1) / 3, note: "", answer: "a", thinking: "", asked: { maxTokens: 1, effort: null }, ttftSec: 1, tokPerSec: tps, tokens: 10, totalSec: 1, finish: "stop" }));
  return { key: name, name, ref: name, sizeGB: 2 + tps / 10, paramsB: 4, source: "Dynamic 4B", thinking: "none", mode: "quick", startedAt: "", finishedAt: "x", wasInstalled: false, installSec: 10, coldStartSec: 5, npuMemGB: null, tests, summary: summarize(tests), placement: { runsOn: "npu" } as never } as unknown as ModelResult;
};

const base: BenchState = {
  running: true, phase: "testing", runDir: null, summaryFile: null, mode: "quick", modelIndex: 1, modelCount: 3, current: "Qwen 4B",
  testIndex: 2, testCount: 4, currentTest: "Arithmetic", startedAt: Date.now() - 90_000, rows: [], log: [], percent: 7.5, elapsedSec: 3725,
  etaSec: 95, series: [], currentTests: [], currentSizeGB: 2, warmupLeftSec: null, phaseStartedAt: Date.now() - 5000, warmupPending: true,
};

let listeners: { live?: (l: BenchLive) => void; install?: (p: unknown) => void };
function mount(state: Partial<BenchState>, results: ModelResult[] = [], phase = "Testing") {
  listeners = {};
  (window as unknown as { mkmn: unknown }).mkmn = {
    onBenchLive: (cb: (l: BenchLive) => void) => { listeners.live = cb; return () => {}; },
    onInstall: (cb: (p: unknown) => void) => { listeners.install = cb; return () => {}; },
    benchResults: async () => results,
  };
  const onStop = vi.fn(), exportReport = vi.fn();
  const r = render(createElement(BenchDashboard, { state: { ...base, ...state }, phase, onStop, exportReport }));
  return { ...r, onStop, exportReport };
}

describe("while the benchmark runs", () => {
  it("shows the progress, the time left and the step in plain words", () => {
    const { container, onStop } = mount({});
    expect(container.querySelector(".bd-bigpct")!.textContent).toBe("7.5%");
    expect(screen.getByText("1 h 02 min")).toBeTruthy();
    expect(screen.getByText("~1 min 35 s")).toBeTruthy();
    expect(screen.getByText("1 / 3")).toBeTruthy();
    expect(screen.getByText("Test 2 of 4: Arithmetic")).toBeTruthy();
    expect(container.querySelector('[aria-current="step"]')!.textContent).toContain("Tests");
    fireEvent.click(screen.getByText("Stop"));
    expect(onStop).toHaveBeenCalled();
    expect((screen.getByText("Export the report") as HTMLButtonElement).disabled).toBe(true);
  });

  it("says what each step is doing", () => {
    const steps: [Partial<BenchState>, RegExp][] = [
      [{ phase: "preparing" }, /Looking up Qwen 4B/],
      [{ phase: "loading" }, /Loading Qwen 4B onto the NPU/],
      [{ phase: "warming", warmupLeftSec: 30 }, /Keeping the NPU busy with Qwen 4B: 30 s left/],
      [{ phase: "warming", warmupLeftSec: null }, /finishing/],
      [{ phase: "placing" }, /NPU counters and the CPU are watched/],
      [{ phase: "removing" }, /Uninstalling Qwen 4B/],
      [{ phase: "rechecking" as never }, /Writing the same short text again/],
      [{ phase: "installing" }, /Qwen 4B/],
    ];
    for (const [s, text] of steps) {
      mount(s);
      expect(screen.getAllByText(text).length).toBeGreaterThan(0);
      cleanup();
    }
  });

  it("follows a download as it moves", () => {
    const { container } = mount({ phase: "installing" });
    act(() => listeners.install!({ ref: "q", phase: "downloading", percent: 42, line: "" }));
    expect(container.querySelector(".bd-track .fill:not(.bd-indet)")).not.toBeNull();
    expect(screen.getByText(/42%/)).toBeTruthy();
  });

  it("streams the model's words with its speed, marking an estimated token count", () => {
    const { container } = mount({});
    act(() => listeners.live!({ model: "Q", testId: "arith", test: "Arithmetic", section: "math", prompt: "17×23", answer: "535", thinking: "x".repeat(2000), tokens: 12, tokensEstimated: true, ttftSec: 0.42, tokPerSec: 18.25, elapsedSec: 2.5, done: true, score: 0.9, note: "right" } as BenchLive));
    expect(container.querySelector(".bd-out")!.textContent).toContain("535");
    expect(screen.getByText("(estimated)")).toBeTruthy();
    expect(screen.getByText("18.3")).toBeTruthy();
    expect(screen.getByText("0.42 s")).toBeTruthy();
    expect(screen.getByText(/Thinking \(2,000 characters\)/)).toBeTruthy();
    expect(container.querySelector(".bd-score.good")!.textContent).toContain("90/100");
    act(() => listeners.live!({ model: "Q", testId: "w", test: "Warm", section: "math", prompt: "", answer: "", thinking: "", tokens: 0, tokensEstimated: false, ttftSec: null, tokPerSec: null, elapsedSec: 0, warmup: true, done: true, score: 0.1 } as BenchLive));
    expect(screen.getByText(/Warming the NPU up/)).toBeTruthy();
    expect(container.querySelector(".bd-score.bad")).not.toBeNull();
  });

  it("draws the machine's readings and reads a value under the pointer", () => {
    const series = [0, 1, 2, 3].map((t) => ({ t, cpu: 20 + t, ramPct: 50, npu: t === 1 ? null : 60, npuMemGB: 3, tokPerSec: t ? 12 : null }));
    const { container } = mount({ series: [...series, { t: 4, cpu: 1, ramPct: 1, npu: null, npuMemGB: null, tokPerSec: null }] });
    expect(screen.getByText(/No NPU reading yet/)).toBeTruthy();
    const svg = container.querySelector(".bd-spark svg")!;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 50, right: 100, bottom: 50, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.mouseMove(svg, { clientX: 25 });
    expect(container.querySelector(".bd-spark-tip")!.textContent).toMatch(/n\/a · 3 s ago/);
    fireEvent.mouseLeave(svg);
    expect(container.querySelector(".bd-spark-tip")).toBeNull();
  });

  it("marks each test of the model, with errors, skips and the one in progress", () => {
    const { container } = mount({ currentTests: [
      { id: "a", title: "A", section: "math", score: 0.8, note: "ok", ttftSec: 1, tokPerSec: 10 },
      { id: "b", title: "B", section: "math", score: 0, note: "boom", ttftSec: null, tokPerSec: null, error: true },
      { id: "c", title: "C", section: "math", score: 0, note: "too small", ttftSec: null, tokPerSec: null, skipped: true },
    ] });
    const cells = [...container.querySelectorAll(".bd-cell")].map((c) => c.textContent);
    expect(cells.slice(0, 3)).toEqual(["80", "!", "–"]);
    expect(container.querySelector(".bd-cell.pending.now")).not.toBeNull();
  });

  it("shows the last lines of the log", () => {
    mount({ log: Array.from({ length: 10 }, (_, i) => `line ${i}`) });
    expect(screen.queryByText("line 2")).toBeNull();
    expect(screen.getByText("line 9").className).toBe("last");
  });

  it("goes full screen and back", () => {
    const { container } = mount({});
    fireEvent.click(screen.getByText("Full screen"));
    expect(container.querySelector(".bd.full")).not.toBeNull();
    fireEvent.click(screen.getByText("Close full screen"));
    expect(container.querySelector(".bd.full")).toBeNull();
  });
});

describe("once models are done", () => {
  const rows = [{ key: "a", name: "A", sizeGB: 2, quality: 70, runsOn: "npu", bySection: {}, ttftSec: 1, tokPerSec: 10, coldStartSec: 5, ran: 3, failed: 0 }, { key: "b", name: "B", sizeGB: 3, quality: null, skipReason: "did not load", runsOn: "cpu", bySection: {}, ttftSec: null, tokPerSec: null, coldStartSec: null, ran: 0, failed: 0 }] as never;

  it("sums up the results, lets the report be exported and switches between the charts", async () => {
    const { container, exportReport } = mount({ running: false, phase: "done", rows, percent: 100 }, [fake("A", 10), fake("B", 25)], "Done");
    expect(container.querySelector(".bd-bigpct")!.textContent).toBe("100%");
    await waitFor(() => expect(screen.getByText("best quality")).toBeTruthy());
    expect(screen.getByText("models skipped or cut short")).toBeTruthy();
    expect(screen.getByText(/B: did not load/)).toBeTruthy();
    fireEvent.click(screen.getByText("Export the report"));
    expect(exportReport).toHaveBeenCalled();
    expect(container.querySelectorAll(".bd-svg").length).toBe(2);
    fireEvent.click(screen.getByRole("tab", { name: "Speed and size" }));
    expect(screen.getByText("Correlations")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "By kind of work" }));
    expect(container.querySelector(".bd-svg.scroll")).not.toBeNull();
  });

  it("shows where a stopped run got to, and an idle panel", () => {
    const { container } = mount({ running: false, phase: "stopped", percent: 33.3, rows: [] });
    expect(container.querySelector(".bd-bigpct")!.textContent).toBe("33%");
    expect(screen.getByText("Nothing is being asked yet.")).toBeTruthy();
    expect(screen.getByText("Last model")).toBeTruthy();
    cleanup();
    const idle = mount({ running: false, phase: "idle" as never, percent: 0, rows: [] });
    expect(idle.container.querySelector(".bd-bigpct")!.textContent).toBe("0%");
  });
});
