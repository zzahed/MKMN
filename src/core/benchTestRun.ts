import type { CatalogEntry } from "../shared/types";
import type { BenchTest, TestResult } from "./bench";
import type { Check } from "./benchChecks";
import { effectiveEffort, thinkingSupport } from "./effort";
import type { BenchLive } from "./benchState";
import type { BenchHost } from "./benchHost";
import { benchAsk } from "./benchAsk";

/** One quality test of the benchmark: asked of the model with the room it needs, its answer streamed live and scored by its check. */

const THINK_ROOM = 1800;
/** Express answers are cut short, and a model that must think gets less room for it. */
const EXPRESS_ANSWER = 160;
const EXPRESS_THINK_ROOM = 700;

/** How the tests are asked of a model: thinking off where it can be, on for the tests that need it. */
export function effortFor(test: BenchTest, entry: CatalogEntry) {
  const support = thinkingSupport(entry);
  const want = test.think ? ("medium" as const) : ("off" as const);
  return { support, level: effectiveEffort(want, support) };
}

export function skippedResult(test: BenchTest, why: string): TestResult {
  return { id: test.id, section: test.section, title: test.title, score: 0, note: why, answer: "", thinking: "", asked: { maxTokens: 0, effort: null }, ttftSec: null, tokPerSec: null, tokens: 0, totalSec: 0, finish: null, skipped: why };
}

export async function runTest(h: BenchHost, entry: CatalogEntry, srv: { endpoint: string; nctx: number; model?: string }, test: BenchTest, signal: AbortSignal, express: boolean): Promise<TestResult> {
  const { support, level } = effortFor(test, entry);
  const promptTokens = Math.ceil(JSON.stringify(test.messages).length / 3.2);
  const thinks = support === "always" || (support === "toggle" && test.think);
  const wantRoom = (express ? Math.min(test.maxTokens, EXPRESS_ANSWER) : test.maxTokens) + (thinks ? (express ? EXPRESS_THINK_ROOM : THINK_ROOM) : 0);
  const maxTokens = Math.max(64, Math.min(wantRoom, srv.nctx - promptTokens - 160));
  const base = { id: test.id, section: test.section, title: test.title, asked: { maxTokens, effort: level } };
  const prompt = String([...test.messages].reverse().find((m) => m.role === "user")?.content ?? "").slice(0, 700);
  const t0 = performance.now();
  const live: BenchLive = { model: entry.name, testId: test.id, test: test.title, section: test.section, prompt, answer: "", thinking: "", tokens: 0, tokensEstimated: true, ttftSec: null, tokPerSec: null, elapsedSec: 0, done: false };
  let lastEmit = 0;
  const push = (force = false) => {
    const now = performance.now();
    if (!force && now - lastEmit < 90) return;
    lastEmit = now;
    live.elapsedSec = Math.round((now - t0) / 100) / 10;
    h.d.emitLive?.({ ...live });
  };
  push(true);
  h.v.liveTps = null;
  try {
    const { answer, thinking, stats } = await benchAsk(h, entry, srv.endpoint, test.messages, maxTokens, level, signal, h.d.testTimeoutMs, (kind, text, st) => {
      if (kind === "answer") live.answer += text; else live.thinking += text;
      live.tokens = st.chunks; live.tokensEstimated = true; live.ttftSec = st.ttftSec; live.tokPerSec = st.tps;
      h.v.liveTps = st.tps;
      push();
    }, srv.model);
    h.v.liveTps = null;
    let c: Check;
    try { c = test.check(answer); } catch (e) { c = { score: 0, note: `check failed: ${(e as Error).message}` }; }
    if (c.skip) return skippedResult(test, c.skip);
    live.answer = answer; live.thinking = thinking; live.done = true; live.score = c.score; live.note = c.note;
    if (stats) { live.tokens = stats.tokens; live.tokensEstimated = !!stats.tokensEstimated; live.tokPerSec = stats.tokPerSec ?? live.tokPerSec; live.ttftSec = stats.ttftSec ?? live.ttftSec; }
    push(true);
    if (!answer && thinking) c = { score: 0, note: stats?.finish === "length" ? "ran out of tokens while still thinking" : "only thought, no answer" };
    else if (!answer) c = { score: 0, note: "empty answer" };
    return { ...base, score: Math.round(c.score * 1000) / 1000, note: c.note, answer, thinking, ttftSec: stats?.ttftSec ?? null, tokPerSec: stats?.tokPerSec ?? null, tokens: stats?.tokens ?? 0, tokensEstimated: stats ? !!stats.tokensEstimated : true, totalSec: stats?.totalSec ?? 0, finish: stats?.finish ?? null };
  } catch (e) {
    h.v.liveTps = null;
    if ((e as Error).message === "stopped") throw e;
    live.done = true; live.score = 0; live.note = (e as Error).message.slice(0, 120);
    push(true);
    return { ...base, score: 0, note: "error", answer: "", thinking: "", ttftSec: null, tokPerSec: null, tokens: 0, totalSec: 0, finish: null, error: (e as Error).message.slice(0, 200) };
  }
}
