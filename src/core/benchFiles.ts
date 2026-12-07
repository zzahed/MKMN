import * as fs from "fs";
import * as path from "path";
import { buildExport, buildLaunchReport } from "./benchExport";
import { CANDIDATE_TAGS } from "./benchCandidates";
import { BENCH_SECTIONS, ModelResult, buildModelReport, buildReport, buildSectionReport, slug, summarize } from "./bench";
import type { BenchConfig, BenchDeps, BenchRow } from "./benchState";

/** The files of a benchmark run on the disk: a folder per run, a JSON and a Markdown file per model, the summary, and the report to publish. */

/* seconds and a little random in the folder: two runs started in the same minute must not write into the same directory */
export const stamp = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}${String(d.getSeconds()).padStart(2, "0")}-${Math.random().toString(36).slice(2, 5)}`;

export function latestRun(root: string): string | null {
  try {
    const names = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    return names.length ? path.join(root, names[names.length - 1]) : null;
  } catch { return null; }
}

export function readResults(runDir: string): ModelResult[] {
  try {
    return fs.readdirSync(runDir).filter((f) => f.endsWith(".json") && f !== "summary.json" && !f.includes(".archive-"))
      .flatMap((f) => { try { return [JSON.parse(fs.readFileSync(path.join(runDir, f), "utf8")) as ModelResult]; } catch { return []; } });
  } catch { return []; }
}

export function rowsOf(runDir: string): BenchRow[] {
  return readResults(runDir).filter((r) => r.finishedAt).map((r) => rowOf(r, path.join(runDir, `${slug(r.key)}.json`)));
}

export function rowOf(r: ModelResult, file: string): BenchRow {
  return { key: r.key, name: r.name, sizeGB: r.sizeGB, quality: r.summary.quality, skipReason: r.error && !/^stopped/.test(r.error) ? r.skipReason : undefined, runsOn: r.placement?.runsOn ?? "unknown", bySection: r.summary.bySection, ttftSec: r.summary.ttftSec, tokPerSec: r.summary.tokPerSec, coldStartSec: r.coldStartSec, ran: r.summary.ran, failed: r.summary.failed, error: r.error, launched: r.launched, window: r.launch?.window, loadSetting: r.loadSetting, cpuBusyPct: r.placement?.cpuBusyPct ?? null, prefillTokPerSec: r.launch?.prefillTokPerSec ?? null, genWatts: r.launch?.energy?.genWatts ?? null, mWhPerToken: r.launch?.energy?.mWhPerToken ?? null, file };
}

export function writeModel(runDir: string, r: ModelResult): string {
  const base = path.join(runDir, slug(r.key));
  r.summary = summarize(r.tests, r.planned ?? null);
  if (r.launched) r.summary = { ...r.summary, tokPerSec: r.launch?.tokPerSec ?? null, ttftSec: r.launch?.ttftSec ?? null, tokPerSecEstimated: r.launch?.tokensEstimated ?? r.summary.tokPerSecEstimated };
  fs.writeFileSync(`${base}.json`, JSON.stringify(r, null, 2));
  fs.writeFileSync(`${base}.md`, buildModelReport(r));
  return `${base}.json`;
}

export function writeSummary(runDir: string, cfg: BenchConfig, startedAt: string, machine: BenchDeps["machine"]) {
  const all = readResults(runDir).filter((r) => r.finishedAt);
  fs.writeFileSync(path.join(runDir, "summary.md"), buildReport(all, { startedAt, mode: cfg.mode, machine }));
  const sections = path.join(runDir, "sections");
  fs.mkdirSync(sections, { recursive: true });
  for (const sec of BENCH_SECTIONS) {
    if (all.some((r) => r.summary.bySection[sec.id] !== undefined)) fs.writeFileSync(path.join(sections, `${sec.id}.md`), buildSectionReport(sec.id, all));
  }
  fs.writeFileSync(path.join(runDir, "summary.json"), JSON.stringify(all.map((r) => ({ key: r.key, name: r.name, sizeGB: r.sizeGB, ref: r.ref, ...r.summary, coldStartSec: r.coldStartSec, installSec: r.installSec, npuMemGB: r.npuMemGB })), null, 2));
}

/**
 * Writes the report to publish into `<run>/publish`: the Markdown and the HTML versions, the charts as SVG, a CSV of every figure,
 * the statistics, and a copy of every model's and every section's file with the raw answers. Works on a run that is not finished.
 * Returns the files ACTUALLY written (relative to the publish directory), so the UI never announces an artifact that does not exist (B12).
 */
export async function exportReport(dir: string | null): Promise<{ dir: string; report: string; html: string; files: string[] } | null> {
  const listDir = (root: string, prefix = ""): string[] => {
    try {
      return fs.readdirSync(root, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? listDir(path.join(root, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]);
    } catch { return []; }
  };
  if (!dir) return null;
  const results = readResults(dir).filter((r) => r.finishedAt);
  let machine: [string, string][] = [];
  try { machine = JSON.parse(fs.readFileSync(path.join(dir, "machine.json"), "utf8")); } catch { /* not recorded */ }
  // a launch check has no quality to chart: one report, which models run and on what. Results of another mode in the same folder (a run
  // resumed in it) do not stop it, and are not mixed into it.
  const launchRes = results.filter((r) => r.mode === "launch");
  const testRes = results.filter((r) => r.mode !== "launch");
  let launchOut: { dir: string; report: string; html: string; files: string[] } | null = null;
  if (launchRes.length) {
    const pub = path.join(dir, "publish");
    fs.mkdirSync(pub, { recursive: true });
    const lr = buildLaunchReport(launchRes, { startedAt: path.basename(dir).replace("_", " "), machine });
    fs.writeFileSync(path.join(pub, "launch.md"), lr.md);
    fs.writeFileSync(path.join(pub, "launch.csv"), lr.csv);
    // a Launch-only export makes exactly these two files — no HTML, no charts
    launchOut = { dir: pub, report: path.join(pub, "launch.md"), html: path.join(pub, "launch.md"), files: ["launch.md", "launch.csv"] };
    if (!testRes.some((r) => r.summary.ran > 0)) return launchOut;
  }
  results.splice(0, results.length, ...testRes);
  if (!results.some((r) => r.summary.ran > 0)) return launchOut;
  const mode = results[0].mode;
  const out = path.join(dir, "publish");
  fs.mkdirSync(path.join(out, "charts"), { recursive: true });
  let warmup = null;
  try { warmup = JSON.parse(fs.readFileSync(path.join(dir, "warmup.json"), "utf8")); } catch { /* no warm-up in this run */ }
  const files = buildExport(results, { startedAt: path.basename(dir).replace("_", " "), mode, machine, tags: CANDIDATE_TAGS, warmup });
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(out, rel), text);
  for (const sub of ["models", "sections"]) fs.mkdirSync(path.join(out, sub), { recursive: true });
  for (const f of fs.readdirSync(dir)) if (f.endsWith(".md") && f !== "summary.md") fs.copyFileSync(path.join(dir, f), path.join(out, "models", f));
  try { for (const f of fs.readdirSync(path.join(dir, "sections"))) fs.copyFileSync(path.join(dir, "sections", f), path.join(out, "sections", f)); } catch { /* none */ }
  return { dir: out, report: path.join(out, "report.md"), html: path.join(out, "report.html"), files: listDir(out) };
}
