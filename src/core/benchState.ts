import { type BatteryReading } from "./battery";
import { type LoadSetting } from "./npuLoad";
import type { BenchPhase } from "./benchRunner";
import type { CatalogEntry } from "../shared/types";
import type { RunsOn } from "./placement";
import { BenchMode, BenchSection, BenchTarget, ModelResult } from "./bench";

/** The benchmark's shapes: what a run is asked to do, what it shows while it runs (state, samples, live rows, result rows), and what it needs from the app (BenchDeps). */

export interface BenchConfig {
  /** Keys of the roster entries to test, in order. */
  keys: string[];
  mode: BenchMode;
  /** Leave the models that were installed for the run installed (by default each one is removed after its tests to make room). */
  keepInstalled: boolean;
  /** Continue the latest run: models that already have a finished result file are skipped. */
  resume: boolean;
  /** Minutes of non-stop writing on the biggest model before the first test, so every model is measured on a NPU that is already warm (0 = none). */
  warmupMin?: number;
}

/** One second of the run: how hard the machine works, and how fast the model writes. null = not measured (yet). */
export interface BenchSample {
  /** Seconds since the run started. */
  t: number;
  cpu: number | null;
  ramPct: number | null;
  npu: number | null;
  npuMemGB: number | null;
  tokPerSec: number | null;
}

/** What the model in front of the benchmark is saying right now. */
export interface BenchLive {
  model: string;
  testId: string;
  test: string;
  section: BenchSection;
  /** What it was asked (cut). */
  prompt: string;
  answer: string;
  thinking: string;
  /** While it writes: the number of stream chunks — an ESTIMATE of the tokens (B13), replaced by the server's verified usage when the request ends. */
  tokens: number;
  tokensEstimated: boolean;
  ttftSec: number | null;
  tokPerSec: number | null;
  elapsedSec: number;
  /** The NPU warm-up, not a test. */
  warmup?: boolean;
  /** The test is over: its score and why. */
  done: boolean;
  score?: number;
  note?: string;
}

/** A finished test of the model being tested, for the strip of coloured cells. */
export interface LiveTestRow {
  id: string;
  title: string;
  section: BenchSection;
  score: number;
  note: string;
  ttftSec: number | null;
  tokPerSec: number | null;
  skipped?: boolean;
  error?: boolean;
}

export interface BenchRow {
  key: string;
  name: string;
  sizeGB: number;
  quality: number | null;
  /** Why the model could not be tested to the end; with a quality, the model was tested in part. */
  skipReason?: string;
  runsOn: RunsOn;
  bySection: Partial<Record<BenchSection, number>>;
  ttftSec: number | null;
  tokPerSec: number | null;
  coldStartSec: number | null;
  ran: number;
  failed: number;
  error?: string;
  /** Launch check: the model loaded and answered a real prompt. */
  launched?: boolean;
  /** The window the server was started with, and the setting that was needed. */
  window?: number | null;
  loadSetting?: string;
  /** Share of the CPU cores busy while the model answered (the whole PC, not only the engine), null when not measured. */
  cpuBusyPct?: number | null;
  /** Launch check: the prompt read per second, the draw while writing and the energy of a token (battery only). */
  prefillTokPerSec?: number | null;
  genWatts?: number | null;
  mWhPerToken?: number | null;
  /** The model's result file (JSON); the Markdown one sits next to it. */
  file: string;
}

export interface BenchState {
  running: boolean;
  phase: BenchPhase;
  runDir: string | null;
  summaryFile: string | null;
  mode: BenchMode;
  modelIndex: number;
  modelCount: number;
  current: string | null;
  testIndex: number;
  testCount: number;
  currentTest: string | null;
  startedAt: number | null;
  rows: BenchRow[];
  log: string[];
  /** 0 to 100, weighted by how long each model is expected to take. */
  percent: number;
  elapsedSec: number;
  /** null until it can be told. */
  etaSec: number | null;
  /** The last few minutes, one sample a second. */
  series: BenchSample[];
  /** The tests of the model being tested so far. */
  currentTests: LiveTestRow[];
  currentSizeGB: number | null;
  /** Seconds of warm-up left, null when not warming. */
  warmupLeftSec: number | null;
  /** When the current step began (ms since the epoch), so the window can say how long it has lasted. */
  phaseStartedAt: number | null;
  /** The NPU warm-up is still to come. */
  warmupPending: boolean;
}

export interface BenchDeps {
  /** Where runs are written: one folder per run. */
  root: string;
  machine?: string;
  /** The catalog entry of a roster model (found, or looked up on Hugging Face). */
  resolve(t: BenchTarget): Promise<CatalogEntry>;
  /**
   * Is this entry's exact build in the cache? Tri-state: true / false / null —
   * null means the inventory could not be READ (a failed `geniex list`), which is
   * not the same as "nothing is installed": cleanup must never destroy on a guess.
   */
  isInstalled(e: CatalogEntry): Promise<boolean | null>;
  /** `alreadyInstalled` (the cache already had it) is ownership evidence: the run did not create the artifact. */
  install(e: CatalogEntry): Promise<{ ok: boolean; error?: string; alreadyInstalled?: boolean }>;
  cancelInstall(e: CatalogEntry): void;
  uninstall(e: CatalogEntry): Promise<{ ok: boolean; message: string }>;
  /** A model that stays installed after the run must be known to the app. */
  keep(e: CatalogEntry, t: BenchTarget): void;
  /** Starts (or reuses) the model server for this model and says where it is, how big its window is, and WHICH model it serves:
   * the resolved cache reference the server reports (B03) — completions are named with it, never with the catalog's spelling,
   * and the reported window is the one actually served (a compiled QAIRT window or a configured GGUF one), never a recommendation. */
  start(e: CatalogEntry, setting?: LoadSetting): Promise<{ endpoint: string; nctx: number; model?: string; backend?: string; contextKind?: "compiled" | "configurable" | null }>;
  /** A model that only loaded under this setting: kept, so the app starts it that way. */
  remember?(e: CatalogEntry, setting: LoadSetting): void;
  /** The user lets a model that does not load on the NPU alone run in hybrid mode (part on the CPU). */
  allowHybrid?(): boolean;
  /** Closes the servers of the engines that are left running and may hold the NPU (a geniex that is not ours, Foundry Local's daemon); says which. */
  closeStray?(): Promise<string[]>;
  /** How long the NPU is given to let go of its memory before something is done about it (30 s). */
  npuWaitMs?: number;
  /** The NPU can be reset without asking the user (allowed once), and the reset itself. */
  canResetNpu?(): Promise<boolean>;
  resetNpu?(): Promise<{ ok: boolean; message: string }>;
  /** Where the model was seen to run (NPU, mixed, CPU): it gets a badge. */
  placed?(e: CatalogEntry, runsOn: RunsOn): void;
  /** A model's run is finished and written: its measured speed and device go to the profile the Models list reads. */
  measured?(r: ModelResult): void;
  stopServer(): Promise<void>;
  freeDiskGB(): number | null;
  /** One reading of the battery, for the energy of a token: only on the battery. */
  battery?(): Promise<BatteryReading>;
  /** One reading of the NPU counters (of the model server's process when they name processes, else of the whole NPU). */
  probe(): Promise<{ util: number | null; memGB: number | null }>;
  /**
   * One reading that MUST carry the NPU memory: a cheap live probe may have utilization
   * without memory (the host's own sample has none), but the memory-record points — the
   * baselines, the loaded reading, the placement delta — need the counter source that
   * measures it. Defaults to `probe` where the probe already answers memory.
   */
  probeMemory?(): Promise<{ util: number | null; memGB: number | null }>;
  /** The latest lines of the model server's log. */
  serverLog(): string[];
  /** Everything readable about the engine that ran the model, when it failed: only the engines that have such a thing (Foundry Local). */
  diagnose?(entry: CatalogEntry): Promise<string[]>;
  /** What the server is started with: the benchmark measures that. */
  compute(): "npu" | "cpu";
  /** CPU times per core, as os.cpus() gives them (replaced in tests: the real load of a busy machine is not a fixture). */
  cpus?: () => { times: Record<string, number> }[];
  emit(s: BenchState): void;
  /** The words a model writes, as it writes them (not kept in the state: it changes ten times a second). */
  emitLive?(l: BenchLive): void;
  /** Chip, memory, NPU driver, Windows, GenieX and app versions, for the exported report. */
  machineInfo?(): Promise<[string, string][]>;
  /** One line on what the app expects of this model on this PC (memory needed against the NPU budget, window, format), for the log. */
  describe?(e: CatalogEntry): Promise<string>;
  /** How long one model may take before it is given up on, by test set (ms). Default: express 10, quick 35, full 80 minutes. */
  modelBudgetMs?: number;
  /** A model that writes slower than this (tokens/s, median of its first tests) is given up on. Default 1.2. */
  minTokPerSec?: number;
  /** Milliseconds between samples of the machine (1000; shorter in tests). */
  monitorMs?: number;
  /** Memory of the PC, as os.totalmem() and os.freemem() give it. */
  ram?: () => { total: number; free: number };
  fetchFn?: typeof fetch;
  now?: () => number;
  /** Time the NPU is given to let go of a model that failed to load, before one more try and before the next model (ms; 8000, shorter in tests). */
  loadRetryMs?: number;
  /** Time allowed for one test. */
  testTimeoutMs?: number;
  /** Called once when a run has ended (done, stopped or by an error): the app releases the runtime lease of the run there. */
  onRunEnd?(): void;
}
