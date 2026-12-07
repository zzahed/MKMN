import * as fs from "fs";
import * as path from "path";
import type { CatalogEntry } from "../shared/types";
import type { BenchTarget } from "./bench";
import { effectiveEffort, thinkingSupport } from "./effort";
import type { BenchConfig, BenchLive } from "./benchState";
import type { BenchHost } from "./benchHost";
import { benchAsk, speedProbe } from "./benchAsk";

type Warmup = { minutes: number; model: string; series: { t: number; tps: number | null }[]; startTps: number | null; endTps: number | null };

/**
 * Keeps the NPU busy, writing without a pause, for `minutes`, on the biggest model of the run, so the first model measured is not
 * measured on a cold chip while the last is measured on a tired one. Windows gives no temperature for the NPU (Task Manager shows N/D),
 * so the effect is read in the speed: it is sampled through the warm-up, and again with the same short request just after it and at the end of the run.
 */
export async function warmup(h: BenchHost, entry: CatalogEntry, srv: { endpoint: string; model?: string }, minutes: number, t: BenchTarget, runDir: string, signal: AbortSignal) {
  const v = h.v;
  const total = Math.max(1, Math.round(minutes * 60));
  v.warmTotal = total;
  const end = Date.now() + total * 1000;
  const topics = ["the history of the lighthouse", "how bread is made, step by step", "the future of public transport in cities", "a day in the life of a market trader", "how the human heart works", "the rules and the history of chess", "a long travel diary through the Alps", "how electricity reaches a house"];
  h.set({ phase: "warming", warmupLeftSec: total });
  h.log(`Warming the NPU up for ${minutes} minute${minutes === 1 ? "" : "s"} on ${t.name}: it writes without stopping.`);
  v.warmSeries = [];
  let lastSet = 0, failures = 0, i = 0;
  while (Date.now() < end && !signal.aborted && failures < 3) {
    const live: BenchLive = { model: entry.name, testId: "warmup", test: "Warming up the NPU", section: "chat", prompt: `An essay about ${topics[i % topics.length]}, to keep the NPU busy.`, answer: "", thinking: "", tokens: 0, tokensEstimated: true, ttftSec: null, tokPerSec: null, elapsedSec: 0, done: false, warmup: true };
    const t0 = performance.now();
    let lastEmit = 0;
    try {
      const out = await benchAsk(h, entry, srv.endpoint, [{ role: "user", content: `Write a very long, detailed, flowing essay about ${topics[i++ % topics.length]}. Keep writing, do not summarise and do not stop early.` }], 1200, effectiveEffort("off", thinkingSupport(entry)), signal, Math.max(3000, end - Date.now() + 2000), (kind, text, st) => {
        if (kind === "answer") live.answer = (live.answer + text).slice(-4000); else live.thinking = (live.thinking + text).slice(-1500);
        live.tokens = st.chunks; live.tokensEstimated = true; live.ttftSec = st.ttftSec; live.tokPerSec = st.tps; v.liveTps = st.tps;
        const now = performance.now();
        live.elapsedSec = Math.round((now - t0) / 100) / 10;
        if (now - lastEmit > 120) { lastEmit = now; h.d.emitLive?.({ ...live }); }
        if (now - lastSet > 900) { lastSet = now; h.set({ warmupLeftSec: Math.max(0, Math.ceil((end - Date.now()) / 1000)) }); }
      }, srv.model);
      failures = 0;
      v.warmSeries.push({ t: Math.round(((Date.now() - (end - total * 1000)) / 60000) * 10) / 10, tps: out.stats?.tokPerSec ?? null });
    } catch (e) {
      const m = (e as Error).message;
      if (m === "stopped") throw e;
      if (m.startsWith("no answer after")) break; // the time is up in the middle of an essay
      failures++;
    }
    v.liveTps = null;
  }
  v.liveTps = null;
  h.set({ warmupLeftSec: null });
  if (signal.aborted) throw new Error("stopped");
  if (!v.warmSeries.length && Date.now() < end - 2000) {
    // it could not write: this model is skipped and the next one will try to warm the NPU up
    v.ref = null;
    throw new Error("did not answer during the warm-up");
  }
  v.warmDone = true;
  h.set({ warmupPending: false });
  v.refStartTps = await speedProbe(h, entry, srv.endpoint, signal, srv.model);
  h.log(`Warm-up over. Reference speed right after it: ${v.refStartTps === null ? "not measured" : `${v.refStartTps} tokens/s`}.`);
  writeWarmup(runDir, { minutes, model: t.name, series: v.warmSeries, startTps: v.refStartTps, endTps: null });
}

export function writeWarmup(runDir: string, w: Warmup) {
  try { fs.writeFileSync(path.join(runDir, "warmup.json"), JSON.stringify(w, null, 2)); } catch { /* not kept */ }
}

/** At the end of the run: the warm-up model writes the same short text again, to show whether the NPU slowed down, and is removed if it was only there for the run. */
export async function finishReference(h: BenchHost, cfg: BenchConfig, runDir: string, aborted: boolean) {
  const v = h.v;
  const ref = v.ref;
  if (!ref) return;
  v.ref = null;
  try {
    if (!aborted && v.refStartTps !== null) {
      h.set({ phase: "rechecking", current: ref.target.name, currentTest: "Same speed test as after the warm-up", testIndex: 0, testCount: 0 });
      h.log(`Measuring ${ref.target.name} again to see whether the NPU slowed down during the run…`);
      const srv = await h.d.start(ref.entry);
      const endTps = await speedProbe(h, ref.entry, srv.endpoint, h.signal()!, srv.model);
      let w: Warmup | null = null;
      try { w = JSON.parse(fs.readFileSync(path.join(runDir, "warmup.json"), "utf8")); } catch { /* none */ }
      if (w) writeWarmup(runDir, { ...w, endTps });
      h.log(`Speed at the end: ${endTps === null ? "not measured" : `${endTps} tokens/s`} (after the warm-up: ${v.refStartTps} tokens/s).`);
    }
  } catch { /* the check is a bonus: a failure must not lose the results */ } finally {
    await h.d.stopServer().catch(() => undefined);
    if (ref.installedByUs && !ref.keep) {
      h.set({ phase: "removing" });
      await h.d.uninstall(ref.entry).catch(() => undefined);
    } else if (ref.installedByUs && ref.keep) h.d.keep(ref.entry, ref.target);
  }
}
