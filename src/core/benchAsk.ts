import type { CatalogEntry, ChatStats } from "../shared/types";
import type { BenchTest } from "./bench";
import { ref as entryRef } from "./catalog";
import { Gateway } from "./harness/gateway";
import { applyEffort, effectiveEffort, thinkingSupport } from "./effort";
import type { BenchHost } from "./benchHost";

/**
 * Foundry Local sizes the attention cache of a model on the NPU as the prompt plus `max_tokens`, and the NPU runs the prompt in blocks of 64:
 * with a small limit (the 12 and 16 the checks ask for) the last block runs past the cache and the daemon dies (GroupQueryAttention:
 * "seqlens_k out of range", "total_sequence_length must be at least kv_sequence_length"). A model stops at its end token anyway, so a
 * higher limit costs nothing for a short answer.
 */
export const FOUNDRY_MIN_TOKENS = 256;

export const engineOf = (entry: CatalogEntry) => (entry.id.startsWith("foundry:") ? "Foundry Local" : "GenieX");

/** One request, collected. `level` is the thinking level for models that have one. */
export async function benchAsk(h: BenchHost, entry: CatalogEntry, endpoint: string, messages: BenchTest["messages"], maxTokens: number, level: ReturnType<typeof effectiveEffort>, signal: AbortSignal, timeoutMs = 300_000, onDelta?: (kind: "answer" | "thinking", text: string, stats: { chunks: number; ttftSec: number | null; tps: number | null }) => void, modelRef?: string, samplingOverride?: Partial<typeof entry.sampling>) {
  if (signal.aborted) throw new Error("stopped"); // an abort that happened before this call is not announced to a listener added after it
  const refused = h.v.refused;
  const e = applyEffort(level, messages, entry);
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  signal.addEventListener("abort", onAbort);
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let answer = "";
  let thinking = "";
  let stats: ChatStats | null = null;
  const t0 = performance.now();
  let tFirst: number | null = null;
  let chunks = 0;
  try {
    // the gateway: the 45 s stall window, the refused-fields memory and the usage report stay in one place
    for await (const ev of new Gateway().stream({
      // B03: the SERVED model reference (what the server reported it serves), never a
      // catalog spelling reconstructed from the entry — the server and the completions
      // call must name the same exact artifact.
      endpoint, model: modelRef ?? entryRef(entry), messages: e.messages, id: "bench",
      sampling: { ...entry.sampling, ...samplingOverride, max_tokens: engineOf(entry) === "Foundry Local" ? Math.max(maxTokens, FOUNDRY_MIN_TOKENS) : maxTokens }, signal: ac.signal, body: e.body,
      thinkOpen: thinkingSupport(entry) === "always", fetchFn: h.d.fetchFn, identity: false, // the bench prompts are frozen datasets: measured as written
      refused: refused.get(engineOf(entry)) ?? refused.set(engineOf(entry), new Set()).get(engineOf(entry)),
      onDropped: (fields, said) => h.log(`${engineOf(entry)} refused ${fields.join(", ")} (${said.replace(/\s+/g, " ").slice(0, 160)}): left out of the requests from now on.`)
    })) {
      if (ev.type === "answer" || ev.type === "thinking") {
        if (ev.type === "answer") answer += ev.text; else thinking += ev.text;
        chunks++;
        const now = performance.now();
        tFirst ??= now;
        const gen = (now - tFirst) / 1000;
        onDelta?.(ev.type, ev.text, { chunks, ttftSec: Math.round(((tFirst - t0) / 1000) * 100) / 100, tps: gen > 0.4 && chunks > 3 ? Math.round(((chunks - 1) / gen) * 10) / 10 : null });
      } else if (ev.type === "done") stats = ev.stats;
    }
  } catch (err) {
    if (signal.aborted) throw new Error("stopped", { cause: err });
    if (ac.signal.aborted) throw new Error(`no answer after ${Math.round(timeoutMs / 1000)} s`, { cause: err });
    throw err;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
  return { answer: answer.trim(), thinking, stats };
}

/** The same short request every time: how fast the model writes right now. */
export async function speedProbe(h: BenchHost, entry: CatalogEntry, endpoint: string, signal: AbortSignal, model?: string): Promise<number | null> {
  try {
    const r = await benchAsk(h, entry, endpoint, [{ role: "user", content: "Write the numbers from 1 to 120 separated by commas, and nothing else." }], 200, effectiveEffort("off", thinkingSupport(entry)), signal, 90_000, undefined, model);
    return r.stats?.tokPerSec ?? null;
  } catch (e) {
    if ((e as Error).message === "stopped") throw e;
    return null;
  }
}
