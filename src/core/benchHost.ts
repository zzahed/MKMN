import type { CatalogEntry } from "../shared/types";
import type { BenchTarget } from "./bench";
import type { BenchDeps, BenchState } from "./benchState";

/**
 * What the parts of a benchmark run share with the BenchRunner that drives them: its dependencies, its state and log, the stop
 * signal of the run, and the values one step of the run leaves for another (the warm-up for the end of the run, the placement
 * check for the monitor). The runner is the only maker of a host; the parts take it as their first argument.
 */

/** The run's working values, kept by the runner and read and written by its parts. */
export interface BenchVars {
  /** The model being installed or tested right now, so a stop can cancel its download. */
  entry: CatalogEntry | null;
  lastNpu: { util: number | null; memGB: number | null };
  probing: boolean;
  placing: boolean;
  liveTps: number | null;
  lastCpu: { times: Record<string, number> }[] | null;
  warmDone: boolean;
  warmTotal: number;
  runStartedAt: number;
  /** Bumped once per model-server start attempt: the attempt that owns the server is the newest one. */
  startSeq: number;
  warmSeries: { t: number; tps: number | null }[];
  refStartTps: number | null;
  /** The model that warmed the NPU up: kept until the end so its speed can be measured again. */
  ref: { target: BenchTarget; entry: CatalogEntry; installedByUs: boolean; keep: boolean } | null;
  /** What each engine refused, by engine: learnt once, then not sent again for the rest of the run. */
  refused: Map<string, Set<string>>;
}

export interface BenchHost {
  readonly d: BenchDeps;
  readonly v: BenchVars;
  /** The stop signal of the run in progress, read when it is needed (a new run has a new one). */
  signal(): AbortSignal | undefined;
  state(): BenchState;
  set(p: Partial<BenchState>): void;
  log(line: string): void;
}

export const newVars = (): BenchVars => ({ entry: null, lastNpu: { util: null, memGB: null }, probing: false, placing: false, liveTps: null, lastCpu: null, warmDone: false, warmTotal: 0, runStartedAt: 0, startSeq: 0, warmSeries: [], refStartTps: null, ref: null, refused: new Map<string, Set<string>>() });

/**
 * A reading that must carry the NPU memory. The frequent live samples may use the host's
 * own sample (no PowerShell, no memory), but the memory-record points cannot: they read
 * the dedicated memory probe when one is given.
 */
export function memProbe(h: BenchHost) {
  return (h.d.probeMemory ?? h.d.probe)();
}

export function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((res) => { const t = setTimeout(res, ms); signal.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true }); });
}

/** After a server was stopped the NPU can keep memory for a while (2 to 3 GB were seen after a failed load): the next load starts on a NPU that is free, up to 30 s. */
export async function waitNpuFree(h: BenchHost, signal: AbortSignal) {
  const d = h.d;
  if (d.loadRetryMs === 0) return;
  const t0 = Date.now();
  let mem: number | null = null;
  while (!signal.aborted && Date.now() - t0 < (d.npuWaitMs ?? 30_000)) {
    mem = (await memProbe(h).catch(() => ({ util: null, memGB: null }))).memGB;
    if (mem === null || mem < 0.5) break;
    await pause(1000, signal);
  }
  if (mem !== null && mem >= 0.5) {
    h.log(`  the NPU still holds ${mem} GB after ${Math.round((d.npuWaitMs ?? 30_000) / 1000)} s.`);
    // the cheap way first: a server left running that is not ours holds the memory most of the time
    const closed = signal.aborted ? [] : await (d.closeStray?.() ?? Promise.resolve([])).catch(() => []);
    if (closed.length) {
      h.log(`  closed ${closed.length} server${closed.length === 1 ? "" : "s"} left running: ${closed.join(", ")}.`);
      await pause(3000, signal);
      mem = (await memProbe(h).catch(() => ({ util: null, memGB: null }))).memGB;
    }
  }
  if (mem !== null && mem >= 0.5) {
    if (!signal.aborted && (await d.canResetNpu?.().catch(() => false))) {
      h.log("  resetting the NPU…");
      const r = await d.resetNpu!().catch((e) => ({ ok: false, message: (e as Error).message }));
      h.log(`  ${r.message}`);
    }
  }
  else if (Date.now() - t0 > 2500) h.log(`  the NPU was free again after ${Math.round((Date.now() - t0) / 1000)} s.`);
}

/** A promise that gives up after `ms`, or as soon as the run is stopped: a server that never comes up must not hold the run. */
export function within<T>(h: BenchHost, p: Promise<T>, ms: number, msg: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  let lost = false;
  const seq = ++h.v.startSeq; // the attempt this start belongs to: a newer start (a retry) owns the server from then on
  const signal = h.signal();
  return Promise.race([
    p,
    new Promise<never>((_, rej) => {
      timer = setTimeout(() => { lost = true; rej(new Error(msg)); }, ms);
      signal?.addEventListener("abort", () => { lost = true; rej(new Error("stopped")); }, { once: true });
    })
  ]).finally(() => {
    clearTimeout(timer);
    if (lost) {
      // the race gave up on the startup, but the start itself cannot be cancelled: a server that comes up late
      // must not be left holding the NPU and RAM after a stop (it is stopped as soon as it exists). A newer
      // start (the retry ladder) owns the server by then, so its attempt number decides.
      void p.then(
        () => { if (h.signal()?.aborted && h.v.startSeq === seq) void h.d.stopServer().catch(() => undefined); },
        () => undefined
      );
    }
  });
}
