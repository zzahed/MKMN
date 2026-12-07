import * as os from "os";
import type { CatalogEntry, ChatStats } from "../shared/types";
import type { SpeedRep, SpeedTrack } from "./bench";
import { cpuBusy, judgePlacement, logPlacement } from "./placement";
import { effectiveEffort, thinkingSupport } from "./effort";
import { pollPlacement } from "./benchPlacement";
import { memProbe, type BenchHost } from "./benchHost";
import { benchAsk } from "./benchAsk";

/** The two measurements of a model that are not quality tests: the fixed-workload speed track, and where the model runs. */

/**
 * B10: the fixed-workload speed track — one warm-up write, then measured repetitions of
 * the SAME prompt with FIXED sampling (greedy, seeded) and a fixed output budget, on the
 * server's actual window. Only the server's verified token usage becomes a measured
 * repetition; a chunk-derived rate is kept but flagged, and the median rests on the
 * verified ones. This is the controlled raw-throughput figure; the quality tests'
 * speeds measure real application tasks and stay apart.
 */
export async function speedTrack(h: BenchHost, entry: CatalogEntry, srv: { endpoint: string; nctx: number; model?: string }, signal: AbortSignal): Promise<SpeedTrack> {
  const prompt = "Write the numbers from 1 to 120 separated by commas, and nothing else.";
  const maxTokens = 256;
  const sampling = { temperature: 0, top_p: 1, seed: 42 };
  const reps: SpeedRep[] = [];
  const track: SpeedTrack = { prompt, maxTokens, sampling, context: srv.nctx, reps, medianTokPerSec: null, spreadPct: null };
  try {
    for (let i = 0; i <= 3; i++) {
      if (signal.aborted) break;
      try {
        const out = await benchAsk(h, entry, srv.endpoint, [{ role: "user", content: prompt }], maxTokens, effectiveEffort("off", thinkingSupport(entry)), signal, 120_000, undefined, srv.model, sampling);
        const st = out.stats;
        reps.push({
          i, cacheState: i <= 1 ? "cold" : "warm",
          tokens: st?.tokens ?? 0, tokensEstimated: st ? !!st.tokensEstimated : true,
          ttftSec: st?.ttftSec ?? null, tokPerSec: st?.tokPerSec ?? null, totalSec: st?.totalSec ?? 0
        });
      } catch (e) {
        if ((e as Error).message === "stopped") throw e;
        reps.push({ i, cacheState: i <= 1 ? "cold" : "warm", tokens: 0, tokensEstimated: true, ttftSec: null, tokPerSec: null, totalSec: 0 });
        track.note = `repetition ${i} failed: ${(e as Error).message.slice(0, 120)}`;
        break;
      }
    }
    const warm = reps.filter((x) => x.cacheState === "warm");
    const verified = warm.filter((x) => !x.tokensEstimated && x.tokPerSec !== null);
    const pool = (verified.length ? verified : warm.filter((x) => x.tokPerSec !== null)).map((x) => x.tokPerSec!);
    if (reps.length && reps.every((x) => x.i === 0)) track.note = "the warm-up write succeeded but no repetition completed";
    else if (!verified.length && pool.length) track.note = "the server sent no token usage: the figures count stream chunks (estimated)";
    else if (pool.length < 2) track.note = track.note ?? "fewer than two measured repetitions: the median is indicative only";
    if (pool.length) {
      track.medianTokPerSec = Math.round((pool.sort((a, b) => a - b)[Math.floor((pool.length - 1) / 2)] ?? 0) * 10) / 10;
      track.spreadPct = pool.length >= 2 && track.medianTokPerSec > 0 ? Math.round(((Math.max(...pool) - Math.min(...pool)) / track.medianTokPerSec) * 1000) / 10 : null;
    }
  } catch (e) {
    if ((e as Error).message === "stopped") throw e;
    track.note = `the measurement did not run: ${(e as Error).message.slice(0, 120)}`;
  }
  return track;
}

/** Generates a short text while watching the NPU counters and the CPU, then judges where the model ran. */
export async function place(h: BenchHost, entry: CatalogEntry, srv: { endpoint: string; model?: string }, baseMem: number | null, loadedMem: number | null, signal: AbortSignal, express: boolean) {
  const d = h.d;
  let peakMem = loadedMem;
  h.v.placing = true;
  // utilization from the cheap probe; the memory probe (a process per read) at most
  // every 5 s: the poll runs during the load the benchmark is timing
  const poll = pollPlacement(
    () => d.probe(),
    d.probeMemory ? () => memProbe(h) : null,
    (x) => { h.v.lastNpu = x; },
    { shouldRun: () => h.v.placing }
  );
  const cpus = d.cpus ?? os.cpus;
  const cpu0 = cpus();
  let out: { answer: string; thinking: string; stats: ChatStats | null } | null = null;
  try {
    out = await benchAsk(h, entry, srv.endpoint, [{ role: "user", content: "Write a 150-word story about a lighthouse keeper." }], express ? 70 : 220, effectiveEffort("off", thinkingSupport(entry)), signal, 120_000, undefined, srv.model);
  } catch (e) {
    if ((e as Error).message === "stopped") throw e;
  } finally {
    h.v.placing = false;
  }
  const { peakUtil, peakMem: probed } = await poll;
  // the memory the poll read joins what the load step measured (whichever saw more)
  if (probed !== null) peakMem = peakMem !== null ? Math.max(peakMem, probed) : probed;
  const cpu = cpuBusy(cpu0, cpus());
  // what the generation actually did: a model that failed or wrote nothing must not be certified as running
  // on a device from memory and activity alone
  const ok = !!out && (out.answer.length > 0 || out.thinking.length > 0 || (out.stats?.tokens ?? 0) > 0);
  return judgePlacement({
    asked: d.compute(), npuUtilPeak: peakUtil, cpuBusyPct: cpu, logHint: logPlacement(d.serverLog()), sizeGB: entry.sizeGB,
    npuMemDeltaGB: peakMem !== null && baseMem !== null ? Math.round((peakMem - baseMem) * 100) / 100 : null,
    generationSuccess: ok, generatedTokens: out?.stats?.tokens ?? null
  });
}
