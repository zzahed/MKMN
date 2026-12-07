import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { BenchTarget, ModelResult, estimateRun, runFingerprint, slug, testCosts } from "./bench";
import { cpuBusy } from "./placement";
import { canTransition, type MachineState } from "../shared/stateMachines";
import { type BenchConfig, type BenchSample, type BenchState, type BenchDeps } from "./benchState";
import { newVars, type BenchHost } from "./benchHost";
import { exportReport as exportRun, latestRun, readResults, rowOf, rowsOf, stamp, writeModel, writeSummary } from "./benchFiles";
import { failedResult, runModel } from "./benchModel";
import { finishReference } from "./benchWarmup";
// The benchmark's shapes and the placement poll live in their own modules; their names stay importable from here.
export { type BenchConfig, type BenchSample, type BenchLive, type LiveTestRow, type BenchRow, type BenchState, type BenchDeps } from "./benchState";
export { pollPlacement } from "./benchPlacement";
// One model's run, its measurements, its requests and its files live in their own modules too (benchModel, benchMeasure,
// benchWarmup, benchTestRun, benchAsk, benchFiles); the class below drives them and stays the public API.
export { effortFor } from "./benchTestRun";
export { FOUNDRY_MIN_TOKENS } from "./benchAsk";

export { mappingFailed, serverReason } from "./npuLoad";

/** The bench registry machine names these; the runner and any screen share one list. */
export type BenchPhase = MachineState<"bench">;

export class BenchRunner {
  private st: BenchState = BenchRunner.idle();
  private ac: AbortController | null = null;
  /** Expected minutes of each model of this run, from its size: the weights of the progress. */
  private weights: number[] = [];
  private monitor: ReturnType<typeof setInterval> | null = null;
  /** The run's working values, shared with the parts of the run through `host`. */
  private v = newVars();
  /** What the parts of the run (benchModel, benchWarmup, …) see of the runner. */
  private readonly host: BenchHost;

  constructor(private d: BenchDeps) {
    this.host = {
      d,
      v: this.v,
      signal: () => this.ac?.signal,
      state: () => this.st,
      set: (p) => this.set(p),
      log: (line) => this.log(line),
    };
  }

  static idle(): BenchState {
    return { running: false, phase: "idle", runDir: null, summaryFile: null, mode: "quick", modelIndex: 0, modelCount: 0, current: null, testIndex: 0, testCount: 0, currentTest: null, startedAt: null, rows: [], log: [], percent: 0, elapsedSec: 0, etaSec: null, series: [], currentTests: [], currentSizeGB: null, warmupLeftSec: null, phaseStartedAt: null, warmupPending: false };
  }

  state(): BenchState { return this.st; }
  get running() { return this.st.running; }

  private set(p: Partial<BenchState>) {
    if (p.phase && p.phase !== this.st.phase && !canTransition("bench", this.st.phase, p.phase)) {
      throw new Error(`the benchmark cannot move from ${this.st.phase} to ${p.phase}`);
    }
    this.st = { ...this.st, ...p, ...(p.phase && p.phase !== this.st.phase ? { phaseStartedAt: Date.now() } : {}) };
    this.st = { ...this.st, ...this.progress(this.st) };
    this.d.emit(this.st);
  }

  /** Percent done, time on the clock and time left. The time left is the time so far scaled by what remains, and the sizes before there is anything to scale. */
  private progress(st: BenchState): Pick<BenchState, "percent" | "elapsedSec" | "etaSec"> {
    const elapsedSec = st.startedAt ? Math.round((Date.now() - st.startedAt) / 1000) : 0;
    if (!st.running) return { percent: st.phase === "done" ? 100 : st.percent, elapsedSec: st.running ? elapsedSec : st.elapsedSec, etaSec: null };
    const w = this.weights;
    const total = w.reduce((a, b) => a + b, 0) || 1;
    const done = w.slice(0, Math.max(0, st.modelIndex - 1)).reduce((a, b) => a + b, 0);
    const cur = w[st.modelIndex - 1] ?? 0;
    const inTests = st.testCount ? Math.min(1, st.testIndex / st.testCount) : 0;
    const frac = st.phase === "installing" ? 0.05 : st.phase === "loading" ? 0.1 : st.phase === "warming" ? 0.12 + 0.4 * (this.v.warmTotal ? 1 - (st.warmupLeftSec ?? 0) / this.v.warmTotal : 0) : st.phase === "placing" ? 0.55 : st.phase === "testing" ? 0.3 + 0.68 * inTests : st.phase === "removing" ? 0.99 : 0;
    const p = Math.min(0.999, (done + cur * frac) / total);
    const left = p >= 0.02 && elapsedSec >= 20 ? (elapsedSec * (1 - p)) / p : total * 60 * (1 - p);
    return { percent: Math.round(p * 1000) / 10, elapsedSec, etaSec: Math.round(left) };
  }
  private log(line: string) {
    this.set({ log: [...this.st.log, `${new Date().toLocaleTimeString()}  ${line}`].slice(-500) });
  }

  stop() {
    if (!this.st.running) return;
    this.ac?.abort();
    if (this.v.entry) this.d.cancelInstall(this.v.entry);
    this.log("Stopping…");
  }

  /** Starts the loop in the background; the state follows through `emit`. */
  start(cfg: BenchConfig, roster: BenchTarget[]): void {
    if (cfg.mode === "launch") cfg = { ...cfg, warmupMin: 0 }; // nothing to warm up for: no speed is compared across models
    if (this.st.running) return;
    const targets = cfg.keys.flatMap((k) => roster.find((t) => t.key === k) ?? []);
    if (!targets.length) return;
    fs.mkdirSync(this.d.root, { recursive: true });
    const runDir = (cfg.resume && latestRun(this.d.root)) || path.join(this.d.root, stamp());
    fs.mkdirSync(runDir, { recursive: true });
    this.ac = new AbortController();
    this.st = { ...BenchRunner.idle(), running: true, phase: "preparing", runDir, summaryFile: path.join(runDir, "summary.md"), mode: cfg.mode, modelCount: targets.length, startedAt: Date.now(), rows: rowsOf(runDir), phaseStartedAt: Date.now(), warmupPending: (cfg.warmupMin ?? 0) > 0 };
    void this.d.machineInfo?.().then((m) => {
      const mp = path.join(runDir, "machine.json");
      // B04: resuming continues an old run — its machine metadata (chip, driver, versions
      // at the time of the first models) is history too and is not overwritten by a
      // later session's readings. A fresh run writes (or rewrites) its own.
      if (cfg.resume && fs.existsSync(mp)) { this.log("Machine metadata of the first run kept (resume)."); return; }
      fs.writeFileSync(mp, JSON.stringify(m));
      this.log(`Machine: ${m.map(([k, v]) => `${k} ${v}`).join(" · ")}`);
    }).catch(() => undefined);
    this.v.warmDone = false; this.v.warmTotal = 0; this.v.warmSeries = []; this.v.refStartTps = null; this.v.ref = null;
    this.v.runStartedAt = Date.now();
    // the biggest model warms the NPU up, so it goes first and its warm-up is followed by its own tests on the same install
    // among the models known to run here (the packs, the catalog) the biggest warms up; an untried architecture is not trusted with it
    const known = (t: BenchTarget) => (t.source.startsWith("Dynamic") || t.source === "Catalog" ? 1 : 0);
    if ((cfg.warmupMin ?? 0) > 0) targets.sort((a, b) => known(b) - known(a) || b.sizeGB - a.sizeGB);
    this.weights = targets.map((t) => Math.max(0.1, estimateRun([{ sizeGB: t.sizeGB }], cfg.mode, testCosts(cfg.mode)).totalMin));
    if ((cfg.warmupMin ?? 0) > 0 && this.weights.length) this.weights[0] += cfg.warmupMin!;
    this.startMonitor();
    this.set({});
    void this.loop(cfg, targets, runDir).catch((e) => this.log(`Stopped by an error: ${(e as Error).message}`)).finally(() => {
      this.v.entry = null;
      this.stopMonitor();
      this.set({ running: false, phase: this.ac?.signal.aborted ? "stopped" : "done", current: null, currentTest: null });
      this.d.onRunEnd?.();
    });
  }

  /** One sample a second of the CPU, the RAM, the NPU and the writing speed, kept for the graphs. The NPU counters take a second or two to read, so they are read every third sample, and not while the placement check reads them itself. */
  private startMonitor() {
    const cpus = this.d.cpus ?? os.cpus;
    this.v.lastCpu = cpus();
    this.v.lastNpu = { util: null, memGB: null };
    let n = 0;
    const t0 = Date.now();
    this.monitor = setInterval(() => {
      n++;
      const now = cpus();
      const cpu = this.v.lastCpu ? cpuBusy(this.v.lastCpu, now) : null;
      this.v.lastCpu = now;
      const ram = (this.d.ram ?? (() => ({ total: os.totalmem(), free: os.freemem() })))();
      if (n % 3 === 1 && !this.v.probing && !this.v.placing && this.st.phase !== "installing") {
        this.v.probing = true;
        this.d.probe().then((x) => { this.v.lastNpu = x; }).catch(() => undefined).finally(() => { this.v.probing = false; });
      }
      const sample: BenchSample = {
        t: Math.round((Date.now() - t0) / 100) / 10, cpu, ramPct: ram.total ? Math.round(((ram.total - ram.free) / ram.total) * 1000) / 10 : null,
        npu: this.v.lastNpu.util, npuMemGB: this.v.lastNpu.memGB, tokPerSec: this.v.liveTps
      };
      this.set({ series: [...this.st.series, sample].slice(-180) });
    }, this.d.monitorMs ?? 1000);
  }
  private stopMonitor() {
    if (this.monitor) clearInterval(this.monitor);
    this.monitor = null;
    this.v.liveTps = null;
  }

  /** The models of this run that are finished, as written to their files. */
  results(): ModelResult[] {
    const dir = this.st.runDir ?? latestRun(this.d.root);
    return dir ? readResults(dir).filter((r) => r.finishedAt && r.summary.ran > 0) : [];
  }

  /** Hands every finished model of the latest run to `measured` again: a completed report's results reach the Models list. */
  importMeasured(): number {
    // every finished model, launch checks included (they run no quality test): what was measured is decided by the writer
    const dir = this.st.runDir ?? latestRun(this.d.root);
    const done = dir ? readResults(dir).filter((r) => r.finishedAt) : [];
    for (const r of done) { try { this.d.measured?.(r); } catch { /* skipped */ } }
    return done.length;
  }

  /** Keys of the models tested to the end in any past run: the window leaves them unticked, so they are not run again for nothing. */
  testedKeys(): Set<string> {
    const done = new Set<string>();
    try {
      for (const e of fs.readdirSync(this.d.root, { withFileTypes: true })) {
        if (e.isDirectory()) for (const r of readResults(path.join(this.d.root, e.name))) if (r.finishedAt && r.summary?.ran > 0 && !r.error) done.add(r.key);
      }
    } catch { /* no run yet */ }
    return done;
  }


  /** A line for the log, from outside the run (what GenieX answers to --help, for instance). */
  note(line: string) { this.log(line); }


  private async loop(cfg: BenchConfig, targets: BenchTarget[], runDir: string) {
    const startedAt = new Date().toLocaleString();
    const signal = this.ac!.signal;
    let i = 0;
    let noLoad = 0;
    for (const t of targets) {
      i++;
      if (signal.aborted) break;
      // B04: Resume skips only work this run actually COMPLETED under the SAME
      // fingerprint — suite version, requested mode, artifact (repo + precision) and
      // engine. A failed model (an error is recorded) must be retried; a finished
      // launch check must not satisfy a Full run requested later; and a result of an
      // older suite version (or another precision) is different work, redone.
      const fingerprint = runFingerprint(t, cfg.mode);
      const previous = readResults(runDir).find((r) => r.key === t.key && r.finishedAt && !r.error && r.mode === cfg.mode && r.fingerprint === fingerprint);
      if (cfg.resume && previous) { this.log(`${t.name}: already tested in this run, skipped`); continue; }
      const stale = readResults(runDir).find((r) => r.key === t.key && r.finishedAt && (r.error || r.mode !== cfg.mode || (r.fingerprint !== undefined && r.fingerprint !== fingerprint)));
      if (cfg.resume && stale) {
        const why = stale.error ? "the last result was a failure — retrying"
          : stale.fingerprint !== undefined && stale.fingerprint !== fingerprint ? "the last result was of another suite version, mode or artifact — running the current one"
          : `the last run of it was a ${stale.mode} check — running the ${cfg.mode} suite for it`;
        this.log(`${t.name}: ${why}.`);
      }
      this.set({ modelIndex: i, current: t.name, testIndex: 0, currentTest: null, phase: "preparing", currentTests: [], currentSizeGB: t.sizeGB });
      this.log(`— ${t.name} (${t.sizeGB.toFixed(1)} GB): looking it up…`);
      // B04: a re-run under a DIFFERENT fingerprint (new suite version, other mode or
      // artifact) supersedes the old result but does not erase it: the previous file is
      // archived BEFORE the model runs (the runner writes partial results during the
      // run, which would otherwise overwrite the old file first).
      const prevFile = path.join(runDir, `${slug(t.key)}.json`);
      if (fs.existsSync(prevFile)) {
        try {
          const prev = JSON.parse(fs.readFileSync(prevFile, "utf8")) as ModelResult;
          if (prev.fingerprint !== fingerprint) {
            // a fingerprint is "suite|mode|engine|repo|quant": only filename-safe
            // characters may reach the archive's name (Windows rejects | / \ ...)
            const suffix = (prev.fingerprint ?? "legacy").replace(/[^A-Za-z0-9._-]/g, "").slice(-12) || "legacy";
            const archived = `${slug(t.key)}.archive-${suffix}.json`;
            fs.renameSync(prevFile, path.join(runDir, archived));
            this.log(`The previous result (${prev.fingerprint ?? "without a suite fingerprint"}) is kept as ${archived}.`);
          }
        } catch { /* the old file stays as it is */ }
      }
      const result = await runModel(this.host, cfg, t, runDir).catch((e): ModelResult => failedResult(t, cfg, (e as Error).message));
      const written = writeModel(runDir, result);
      try { this.d.measured?.(result); } catch { /* a profile that cannot be written never stops the run */ }
      this.set({ rows: [...this.st.rows.filter((r) => r.key !== t.key), rowOf(result, written)] });
      writeSummary(runDir, cfg, startedAt, this.d.machine);
      this.log(`${t.name}: quality ${result.summary.quality === null ? "–" : result.summary.quality.toFixed(0)}/100${result.error ? `, ${result.error}` : ""}`);
      // models that all refuse to load say something about the NPU (it can stay in a bad state after a failure), but the run goes on
      noLoad = result.skipReason === "did not load" && !result.tests.length ? noLoad + 1 : 0;
      if (noLoad === 3 && !signal.aborted && (await this.d.canResetNpu?.().catch(() => false))) {
        this.log("3 models in a row did not load: resetting the NPU…");
        const r = await this.d.resetNpu!().catch((e) => ({ ok: false, message: (e as Error).message }));
        this.log(`  ${r.message}`);
      } else if (noLoad === 3) this.log("3 models in a row did not load. If they usually load, the NPU may be in a bad state: stop the run, use Reset the NPU in Settings, Developer, then start again with resume.");
    }
    writeSummary(runDir, cfg, startedAt, this.d.machine);
    await finishReference(this.host, cfg, runDir, signal.aborted);
    if (!signal.aborted) await this.exportReport(runDir).catch(() => undefined);
  }

  /**
   * Writes the report to publish into `<run>/publish`: the Markdown and the HTML versions, the charts as SVG, a CSV of every figure,
   * the statistics, and a copy of every model's and every section's file with the raw answers. Works on a run that is not finished.
   * Returns the files ACTUALLY written (relative to the publish directory), so the UI never announces an artifact that does not exist (B12).
   */
  async exportReport(runDir?: string | null): Promise<{ dir: string; report: string; html: string; files: string[] } | null> {
    return exportRun(runDir ?? this.st.runDir ?? latestRun(this.d.root));
  }
}
