// A presentation made in steps, each one a short session: 1 plan (theme, slide list, what each slide shows), 2 the text of each slide
// within fixed limits, 3 a visual where the plan wants one (a chart or a diagram drawn by the app, a Wikimedia picture), 4 every slide
// judged — drawn and looked at when the host can draw, measured by the app's own layout check otherwise — with a fix and a second look.
// The result is the usual pptx artifact: the text form, so the person can edit it by hand and the model can change it with <edit> blocks.
import type { BuildRun, BuildStage, BuildStep, ChatEvent, ChatMessage, ChatStats } from "../shared/types";
import { withAnswer } from "./chat";
import { settle } from "./harness/settle";
import type { SettledStep } from "./harness/run";
import { textOf } from "./attachments";
import { Slide, deckHtml, layoutSlide, plain, slideProblems, themeOf, trimSlide, wikiFilesIn, type Pics, LIMITS } from "./slides";
import { figureKey, type FigureLang } from "./figures";
import type { Session } from "./build";
import { clipPhrase } from "./slides";
import { findTheme } from "./themeGen";
import { LOOK_INSTRUCTIONS, LOOK_SCHEMA, firstJson, looseLook, lookProblems, lookTweak, normalizeLook, seedOf, slideLookStyle } from "./look";
import { parseStyle } from "./slides";
import { askBrief, countFacts, infoLevel, answerOf, themeFromBrief, type Ask, type Info } from "./deckBrief";
import { keywords } from "./websearch";
import { enrichPlan, eventsIn, insightOf, partFor, slideFromPart, takeawayOf, trendTable } from "./deckFacts";
import { deckQuality } from "./deckQuality";
import { MAX_DECK_SLIDES, slideCountOf, type DeckPlan, DECK_PLANNER, deckPlannerPrompt, parsePlan, planProblems } from "./deckPlan";
import { userRequest, webSources, sourcesSlide, verifyQuotes, hasSource } from "./deckSources";
import { SLIDE_WRITER, contentProblems, saidBefore, fixInstruction, slidePrompt, parseSlideReply, slideSource, deckSource, chartIsUsable, LOOK_SLIDE, lookSlidePrompt, parseProblem } from "./deckSlides";
// What a deck is planned and written from lives in its own modules; their names stay importable from here.
export { MAX_DECK_SLIDES, wantsDeck, slideCountOf, type VisualKind, type PlanSlide, type DeckPlan, DECK_PLANNER, deckPlannerPrompt, parsePlan, planProblems } from "./deckPlan";
export { userRequest, type WebSource, webSources, sourcesSlide, exactQuote, verifyQuotes, hasSource } from "./deckSources";
export { SLIDE_WRITER, contentProblems, saidBefore, fixInstruction, slidePrompt, parseSlideReply, slideSource, deckSource, chartIsUsable, LOOK_SLIDE, lookSlidePrompt } from "./deckSlides";

export interface Candidate { file: string; description: string; license: string }
export interface RenderResult { shot?: string; problems: string[] }

export interface DeckOptions {
  id: string;
  messages: ChatMessage[];
  stream: Session;
  signal?: AbortSignal;
  modelOf?: () => string | undefined;
  /** Wikimedia Commons candidates for some words; absent when the Pictures tool is off. */
  candidates?: (query: string) => Promise<Candidate[]>;
  /** A diagram (Mermaid) or chart block drawn by the window, as a picture; null when it cannot be drawn. */
  figure?: (lang: FigureLang, raw: string) => Promise<Pics[string] | null>;
  /** A picture ready to draw (also tells whether it can be loaded); null when it cannot. */
  picture?: (file: string) => Promise<Pics[string] | null>;
  /** One slide's page drawn in a hidden window: its screenshot and what is wrong in it (text cut off, picture not loaded). Absent when the host cannot draw slides: every slide is then judged by the app's own layout measure only, nothing is drawn and no render is counted or reported. */
  render?: (html: string) => Promise<RenderResult>;
  /** A model that can see says what is wrong with a slide's screenshot; null when none can. */
  lookAt?: (shot: string, question: string) => Promise<string | null>;
  /** Low power: no vision check of screenshots, a slide is drawn only when the app's own layout check finds it too tight, one fix round instead of two, and streaming previews redraw less often. The requested number of slides is NEVER cut: every slide asked for is written, in full. */
  lowPower?: boolean;
  /** The web researched for a query: the facts with their numbered sources ("<search_results>…"); absent when web search is off, null when it failed. */
  search?: (query: string) => Promise<string | null>;
  /** The run's settled steps, for the verdict: the final status is settle()'s over every model call the deck made (absent: the calls of tests and older callers, which settle as done). */
  runSteps?: () => readonly SettledStep[];
  /** How long to wait before asking again when the server ended a stream before answering (RETRY_PAUSE_MS when absent; tests pass 0). */
  retryPauseMs?: number;
}

export type DeckResult = { handled: true; text: string; stats: ChatStats } | { handled: false };

const secOf = (t: number) => Math.round(((Date.now() - t) / 1000) * 10) / 10;

/**
 * GenieX answers a request sent the instant a long one ends with an empty stream: measured on rc.4, HTTP 200 in 8 ms
 * with no word, 27 ms after a two-minute answer; the next request, seconds later, was answered. Asking again at once
 * meets the same refusal, so that one failure waits a moment first.
 */
export const RETRY_PAUSE_MS = 1500;
const refusedAtOnce = (e: unknown): boolean => /ended the stream before answering/.test(String((e as Error)?.message ?? e));
const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((res) => {
  if (ms <= 0 || signal?.aborted) return res();
  const t = setTimeout(res, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true });
});

async function collect(stream: Session, sid: string, messages: ChatMessage[], add: (s: ChatStats) => void, signal?: AbortSignal, role?: Parameters<Session>[3], schema?: object, count?: { call: () => void; retry: () => void }, pauseMs = RETRY_PAUSE_MS): Promise<string> {
  // a call that fails (the server was busy, a stream cut) is made once more before the step gives up
  for (let attempt = 0; ; attempt++) {
    let text = "";
    try {
      count?.call();
      if (attempt) count?.retry();
      for await (const ev of stream(attempt ? `${sid}:again` : sid, messages, true, role, schema)) {
        text = withAnswer(text, ev);
        if (ev.type === "done") add(ev.stats);
      }
    } catch (e) {
      if (signal?.aborted || attempt >= 1) throw e;
      if (refusedAtOnce(e)) await pause(pauseMs, signal);
      continue;
    }
    if (signal?.aborted) throw new Error("aborted");
    return text;
  }
}

/** What a presentation in the making holds, kept outside its steps so that a failure in one of them still leaves a deck. */
interface Salvage { plan?: DeckPlan; slides?: Slide[] }

/**
 * The presentation, with a way out from any failure that is not the person stopping it. A step that fails on its own is skipped inside the
 * steps (the look, a picture, a check); if something still escapes, the slides written so far are given as the deck, with an outline slide
 * for each one not written yet, and when there is no plan yet the usual way of answering takes over (`handled: false`). Never an empty error.
 */
export async function* makeDeck(o: DeckOptions): AsyncGenerator<ChatEvent, DeckResult> {
  const keep: Salvage = {};
  try {
    return yield* deckSteps(o, keep);
  } catch (e) {
    if (o.signal?.aborted || !keep.plan || !keep.slides?.length) { if (o.signal?.aborted) throw e; return { handled: false }; }
    const plan = keep.plan, written = keep.slides;
    const slides = plan.slides.map((ps, i): Slide => written[i] ?? { title: ps.topic, lines: [], table: null, notes: "" });
    const title = plan.title.replace(/"/g, "'").slice(0, 80);
    const text = `<artifact type="pptx" title="${title}">\n${deckSource(plan.theme, slides, plan.tweak).trim()}\n</artifact>\n\nA problem stopped the work before the end: ${written.length} of ${plan.slides.length} slides are written, the others have only their title. Ask me to finish or redo the empty slides.`;
    yield { id: o.id, type: "replace", text };
    return { handled: true, text, stats: { ttftSec: null, tokPerSec: null, tokens: 0, totalSec: 0 } };
  }
}

async function* deckSteps(o: DeckOptions, keep: Salvage): AsyncGenerator<ChatEvent, DeckResult> {
  const total: ChatStats = { ttftSec: null, tokPerSec: null, tokens: 0, totalSec: 0 };
  // work counts, reported with the build events and in the summary: model calls and their retries,
  // preview updates, render passes (each deckHtml sent to a hidden window to draw and check one
  // slide — the expensive part low power spares), vision reviews of the screenshots (skipped in
  // low power), elapsed time. Tokens come from the stats of the finished calls (`total`).
  const metrics = { calls: 0, retries: 0, previews: 0, renders: 0, reviews: 0, startedAt: Date.now() };
  const elapsed = () => Math.round(((Date.now() - metrics.startedAt) / 100) / 10);
  const add = (s: ChatStats) => {
    total.tokens += s.tokens;
    total.totalSec = Math.round((total.totalSec + s.totalSec) * 100) / 100;
    if (total.ttftSec === null) total.ttftSec = s.ttftSec;
    if (total.answerSec == null) total.answerSec = s.answerSec;
    if (total.tokPerSec === null) total.tokPerSec = s.tokPerSec;
  };
  const meter = { call: () => { metrics.calls++; }, retry: () => { metrics.retries++; } };
  // the deck's own quality, scored by the rubric once the slides are final (src/core/deckQuality.ts): reported, never a reason to fail the deck
  let quality: ReturnType<typeof deckQuality> | undefined;
  const aborted = () => { if (o.signal?.aborted) throw new Error("aborted"); };
  const lastUser = o.messages.map((m) => m.role).lastIndexOf("user");
  if (lastUser < 0) return { handled: false };
  const full = textOf(o.messages[lastUser].content);
  let request = full;
  const asked = userRequest(full);
  const found = webSources(full);
  const images = !!o.candidates;
  const diagrams = !!o.figure;
  let count = slideCountOf(asked);

  const steps: BuildStep[] = [];
  const start: BuildStage[] = [];
  let phase = "";
  const run = (status: BuildRun["status"] = "running"): ChatEvent => ({ id: o.id, type: "build", build: { status, steps: steps.map((s) => ({ ...s, stages: s.stages?.map((g) => ({ ...g })) })), phase, start: start.map((g) => ({ ...g })), deckMetrics: { calls: metrics.calls, retries: metrics.retries, renders: metrics.renders, reviews: metrics.reviews, previews: metrics.previews, elapsedSec: elapsed(), tokens: total.tokens, mode: o.lowPower ? "low" : "full", ...(quality ? { quality: quality.score, qualityNotes: quality.failed.map((f) => f.note) } : {}) }, ...(quality ? { quality: { rubric: "deck", score: quality.score, notes: quality.failed.map((f) => f.note) } } : {}) } });
  const begin = (list: BuildStage[], id: string, label: string, note: string, agent: string, model?: string): BuildStage => { const g: BuildStage = { id, label, status: "running", note, agent, model, at: Date.now() }; list.push(g); return g; };
  const end = (g: BuildStage, status: BuildStage["status"], note?: string) => { g.status = status; g.sec = secOf(g.at ?? Date.now()); if (note !== undefined) g.note = note; };

  // the deck appears in the preview as soon as a slide exists and grows with each one; the final text replaces it
  const slides: Slide[] = [];
  keep.slides = slides;
  let shown = false;
  // `draft` is the slide being written: it is drawn as far as it is written, so the person sees it being written.
  // How often the streaming draft redraws depends on the power mode: every 250 ms normally, at most once a
  // second in low power (a redraw of the whole deck is the expensive part for the machine, and the slide
  // still appears in full the moment its text is finished). A draft identical to the drawn one never redraws.
  const previewMs = o.lowPower ? 1000 : 250;
  const show = (draft?: Slide): ChatEvent => { shown = true; metrics.previews++; return { id: o.id, type: "replace", text: `<artifact type="pptx" title="${plan.title.replace(/"/g, "'").slice(0, 80)}">\n${deckSource(plan.theme, draft ? [...slides, draft] : slides, plan.tweak).trim()}\n</artifact>` }; };
  /** The text of a slide, asked from the model; while it comes in the slide is redrawn a few times a second with what exists so far. */
  async function* writing(sid: string, messages: ChatMessage[], role: "cover" | "content" | "closing"): AsyncGenerator<ChatEvent, string> {
    metrics.calls++;
    if (/[1-9]\d*$|:again$/.test(sid)) metrics.retries++; // a slide asked for a second time is a retry
    let acc = "", last = 0, drawn = "";
    for await (const ev of o.stream(sid, messages, true)) {
      acc = withAnswer(acc, ev);
      if (ev.type === "done") add(ev.stats);
      if ((ev.type !== "answer" && ev.type !== "retract") || Date.now() - last < previewMs) continue;
      last = Date.now();
      let part: Slide | null = null;
      try { part = parseSlideReply(acc); } catch { /* cut in the middle of a line: the next draw will */ }
      if (!part || !part.title.trim()) continue;
      const draft: Slide = { ...part, image: undefined, layout: role === "cover" ? "cover" : role === "closing" ? "closing" : undefined };
      const key = slideSource(draft);
      if (key === drawn) continue;
      drawn = key;
      yield show(draft);
    }
    if (o.signal?.aborted) throw new Error("aborted");
    return acc;
  }

  // 1 ---- plan
  const planning = begin(start, "plan", "Plan", "choosing a theme and the slides", "Planner", o.modelOf?.());
  phase = "Planning the presentation: theme, slides and what each one shows…";
  yield run();
  // simple questions in a row, each with a closed answer, instead of words read from a list: any way of saying it, a typing slip or another language works
  const briefing = begin(start, "brief", "Understand", "reading what is asked", "Planner", o.modelOf?.());
  phase = "Understanding what is asked…";
  yield run();
  let qn = 0;
  const ask: Ask = async (q, schema) => answerOf(await collect(o.stream, `${o.id}:brief:${qn++}`, [{ role: "user", content: q }], add, o.signal, "plan", schema, meter));
  const long = asked.length >= 500;
  const styleAsk = !long ? asked : asked.split(/\n+/).filter((l) => l.length < 220 && /\b(theme|style|look|colou?rs?|design|vibe|mood|aspect)\b/i.test(l)).join(" ");
  const wished = styleAsk ? findTheme(styleAsk) : null;
  const notes: string[] = [];
  let suggest: { theme: string | null; colour: string | null; setting: string | null } = { theme: null, colour: null, setting: null };
  if (count === null || !wished) {
    const l = await askBrief(ask, asked, styleAsk, { count: count === null, look: !wished }, MAX_DECK_SLIDES);
    if (count === null && l.count) { count = l.count; notes.push(`${count} slides`); }
    if (!wished) {
      suggest = { theme: themeFromBrief(l), colour: l.colour, setting: l.setting };
      if (l.colour) notes.push(`${l.colour} for this subject`);
      if (l.setting && l.setting !== "unspecified") notes.push(l.setting);
    }
  }
  // the facts the text states, counted against the slides to fill
  const factCount = countFacts(asked);
  const contentSlides = count !== null && count < 3 ? 1 : (count ?? (hasSource(request) ? 9 : 7)) - 2;
  const info: Info = infoLevel(factCount, contentSlides);
  notes.push(`${factCount} facts in the text for ${contentSlides} slides`);
  end(briefing, "done", notes.join(" · "));
  aborted();
  yield run();

  // the facts: the person's text when it holds them; else the web, once for the plan, and for each slide when the text holds nothing
  let nextSrc = Math.max(0, ...found.map((x) => x.n));
  const research = async (query: string): Promise<string> => {
    if (!o.search || !query) return "";
    const text = await o.search(query).catch((e) => { if (o.signal?.aborted) throw e; return null; });
    if (!text) return "";
    const numbered = text.replace(/\[(\d{1,2})\]/g, (_, n: string) => `[${Number(n) + nextSrc}]`);
    const got = webSources(numbered);
    for (const g of got) found.push(g);
    if (got.length) nextSrc = Math.max(nextSrc, ...got.map((x) => x.n));
    return numbered;
  };
  const perSlide = info === "none" && !!o.search;
  if (info !== "enough" && o.search && !found.length) {
    const q = keywords(asked, 8);
    const g = begin(start, "search", "Research", `searching the web for “${q}”`, "Researcher");
    phase = "Searching the web for the plan…";
    yield run();
    const r = await research(q);
    if (r) request = `${request}\n\n${r}`;
    end(g, r ? "done" : "skipped", r ? "facts found for the plan" : "nothing found");
    yield run();
  }

  let plan: DeckPlan;
  try {
    let reply = await collect(o.stream, `${o.id}:deckplan`, [{ role: "system", content: DECK_PLANNER }, { role: "user", content: deckPlannerPrompt(request, count, images, diagrams) }], add, o.signal, "plan", undefined, meter);
    plan = parsePlan(reply, request, count, images, diagrams);
    if (plan.slides.length < Math.min(3, count ?? 3) || !/^\s*slide/im.test(reply)) { reply = ""; plan = parsePlan(reply, request, count, images, diagrams); }
    // a plan whose slides would repeat each other, or a long talk of bullets only, is asked for once more with what is wrong; the better one is kept
    const wrong = reply ? planProblems(plan) : [];
    if (wrong.length) {
      const again = await collect(o.stream, `${o.id}:deckplan:1`, [{ role: "system", content: DECK_PLANNER }, { role: "user", content: deckPlannerPrompt(request, count, images, diagrams) }, { role: "assistant", content: reply }, { role: "user", content: `This plan has problems, write the whole plan again without them:\n- ${wrong.join("\n- ")}` }], add, o.signal, "plan", undefined, meter).catch((e) => { if (o.signal?.aborted) throw e; return ""; });
      const next = /^\s*slide/im.test(again) ? parsePlan(again, request, count, images, diagrams) : null;
      if (next && next.slides.length >= Math.min(3, count ?? 3) && planProblems(next).length < wrong.length) plan = next;
    }
  } catch (e) {
    if (o.signal?.aborted) throw e;
    plan = parsePlan("", request, count, images, diagrams);
  }
  // a look the person asked for in words ("an old-looking theme", "technology", "for the class") wins over the planner's choice; in a long text only the lines about the look count, never the subject of the text
  if (wished) plan = { ...plan, theme: wished.id };
  else if (suggest.theme) plan = { ...plan, theme: suggest.theme };
  // low power never cuts the deck the person asked for: the count of slides (asked or planned) is preserved, and the
  // work is reduced elsewhere — no vision check, layout-gated screenshots, one fix round, rarer streaming redraws
  try { if (hasSource(request)) plan = enrichPlan(plan, asked); } catch { /* the plan as it is */ }
  keep.plan = plan;
  // the look: the model decides colours, fonts and a procedural background as a small JSON; the app checks it, asks again once with the problems, drops what stays wrong and keeps every colour readable
  const designing = begin(start, "style", "Look", "choosing colours, fonts and a background", "Designer", o.modelOf?.());
  phase = "Designing the look: colours, fonts and background…";
  yield run();
  try {
    const base = themeOf(`Theme: ${plan.theme}`);
    let problems: string[] = [], raw: unknown = null, look: ReturnType<typeof normalizeLook> | null = null;
    for (let attempt = 0; attempt < 2 && !look; attempt++) {
      const ask = `The presentation: ${plan.title}\nSlides: ${plan.slides.map((x, k) => `${k + 1}. ${x.role === "cover" ? "cover" : x.role === "closing" ? "closing" : x.visual === "section" ? "divider" : x.topic.slice(0, 40)}`).join("; ")}\nWhat the person said about the look: ${styleAsk.trim().slice(0, 300) || "nothing"}\n${suggest.colour ? `Suggested after reading the subject: the main colour is ${suggest.colour}${suggest.setting && suggest.setting !== "unspecified" ? `, for ${suggest.setting}` : ""}. Keep it unless the person asked for another.\n` : ""}Starting point: ${base.name} (${base.hint})\n${attempt && problems.length ? `Your last JSON had these problems, fix them:\n- ${problems.join("\n- ")}\n` : ""}Write the look now.`;
      const reply = await collect(o.stream, `${o.id}:look:${attempt}`, [{ role: "system", content: LOOK_INSTRUCTIONS }, { role: "user", content: ask }], add, o.signal, "plan", LOOK_SCHEMA, meter).catch((e) => { if (o.signal?.aborted) throw e; return ""; });
      raw = looseLook(firstJson(reply)) ?? raw;
      problems = raw ? lookProblems(raw, plan.slides.length) : ["the answer was not a JSON object"];
      if (raw && !problems.length) look = normalizeLook(raw, plan.slides.length);
    }
    const dropped = !look && raw ? problems.length : 0;
    if (!look && raw) look = normalizeLook(raw, plan.slides.length);
    const usable = look && (Object.values(look.colors ?? {}).some(Boolean) || look.background?.kind || look.fonts?.title || look.base);
    if (look && usable) {
      if (look.background?.kind && look.background.seed === undefined) look.background.seed = seedOf(plan.title);
      const tweak = lookTweak(look);
      if (look.base && !wished && !suggest.theme) { const b = findTheme(look.base); if (b) plan = { ...plan, theme: b.id }; }
      plan = { ...plan, tweak: tweak || plan.tweak, slideLooks: look.slides?.filter((s) => slideLookStyle(s)) };
      end(designing, "done", `${look.background?.kind ?? "plain"} background${dropped ? `, ${dropped} problem${dropped > 1 ? "s" : ""} dropped` : ""}`);
    } else end(designing, "skipped", "no usable look came back; the theme is kept");
  } catch (e) {
    // the look is an extra: whatever goes wrong in it, the theme chosen so far is kept and the slides are written
    if (o.signal?.aborted) throw e;
    end(designing, "skipped", "the look could not be made; the theme is kept");
  }
  keep.plan = plan;
  yield run();
  end(planning, "done", `${plan.slides.length} slides · ${themeOf(`Theme: ${plan.theme}`).name} theme`);
  for (const [i, s] of plan.slides.entries()) steps.push({ file: `Slide ${i + 1} · ${s.topic.slice(0, 40)}`, action: "new", job: s.visual === "none" ? "text" : `text and ${s.visual}`, status: "waiting", stages: [] });
  yield run();

  // 2 ---- the text of each slide
  for (const [i, ps] of plan.slides.entries()) {
    aborted();
    const step = steps[i];
    step.status = "running";
    const g = begin(step.stages!, "write", "Text", "writing the slide's text, short enough to fit", "Writer", o.modelOf?.());
    phase = `Writing slide ${i + 1} of ${plan.slides.length} · ${ps.topic}`;
    yield run();
    if (ps.role === "content" && (ps.visual === "agenda" || ps.visual === "section")) {
      // a divider and the plan of the talk need no model: the app makes them from the plan itself
      const topics = plan.slides.filter((x, k) => x.role === "content" && k !== i && x.visual !== "agenda" && x.visual !== "section").map((x) => clipPhrase(x.topic.replace(/^\d+\s*[·.:-]\s*/, ""), 7));
      const part = ps.visual === "section" ? partFor(asked, ps.topic) : "";
      const tw = part ? takeawayOf(part) : null;
      const made: Slide = ps.visual === "agenda"
        ? { title: "Agenda", layout: "agenda", lines: topics.slice(0, 8).map((x) => ({ text: x, level: 0, bullet: true })), table: null, notes: "" }
        : { title: clipPhrase(ps.topic, 9), layout: "section", lines: tw ? [{ text: clipPhrase(tw, 12), level: 0, bullet: false }] : [], table: null, notes: "" };
      slides.push(made);
      end(g, "done", ps.visual === "agenda" ? `${made.lines.length} topics` : "divider");
      yield run();
      yield show();
      continue;
    }
    let slide: Slide | null = null, problems: string[] = [], reply = "", web = "";
    if (perSlide && ps.role === "content") {
      const q = keywords(`${plan.title} ${ps.topic.replace(/^\d+\s*[·.:-]\s*/, "")}`, 9);
      const rg = begin(step.stages!, "search", "Research", `searching the web for “${q}”`, "Researcher");
      phase = `Slide ${i + 1} · searching the web`;
      yield run();
      web = await research(q);
      end(rg, web ? "done" : "skipped", web ? "facts found" : "nothing found");
      yield run();
    }
    // the writer sees what the slides before said, so it adds instead of repeating; the limits AND the content are checked,
    // and of the two tries the one with fewer problems is kept (a second try that is worse never replaces a good first one)
    const said = saidBefore(slides);
    let limitProblems: string[] = [], best = Infinity;
    for (let attempt = 0; attempt < 2; attempt++) {
      const sid = `${o.id}:slide${i}:${attempt}`;
      const asking: ChatMessage[] = [{ role: "system", content: SLIDE_WRITER }, { role: "user", content: slidePrompt(request, plan, i, problems, attempt ? slide ? slideSource(slide) : reply : "", web, said) }];
      try { reply = yield* writing(sid, asking, ps.role); } catch (e) {
        if (o.signal?.aborted) throw e;
        // refused the instant after a long answer: the same request, a moment later, without spending the slide's second try
        let again = false;
        if (refusedAtOnce(e)) {
          await pause(o.retryPauseMs ?? RETRY_PAUSE_MS, o.signal);
          try { reply = yield* writing(`${sid}:again`, asking, ps.role); again = true; } catch (e2) { if (o.signal?.aborted) throw e2; }
        }
        if (!again) { problems = ["The last try failed: write the slide again."]; continue; }
      }
      let s: Slide | null = null;
      try { s = parseSlideReply(reply); } catch { /* unreadable: asked again below */ }
      if (!s) { problems = ["Reply with the slide in the form shown, starting with # and the title."]; continue; }
      let limits = slideProblems(s);
      if (ps.visual === "image" || ps.visual === "diagram") { const extra = s.lines.length > 4 ? [`Too many lines for a slide with a picture (${s.lines.length}): at most 4.`] : []; limits = [...limits, ...extra]; }
      const content = ps.role === "content" ? contentProblems(s, ps.visual, slides) : [];
      problems = [...limits, ...content];
      if (problems.length < best) { best = problems.length; slide = s; limitProblems = limits; }
      if (!problems.length) break;
    }
    problems = limitProblems;
    if (!slide) slide = { title: ps.topic, lines: [], table: null, notes: "" };
    if (problems.length) { slide = trimSlide(slide); if (ps.visual === "image" || ps.visual === "diagram") slide = { ...slide, lines: slide.lines.slice(0, ps.visual === "diagram" ? 2 : 4) }; }
    try {
    if (ps.visual !== "chart") { slide = { ...slide, chart: undefined, table: ps.role === "content" && slide.table ? slide.table : null }; }
    if (ps.visual === "chart" && !chartIsUsable(slide)) { slide = { ...slide, chart: undefined, table: null }; steps[i].job = "text (no data for a chart)"; }
    if (ps.visual !== "flow") slide.flow = undefined;
    if (ps.visual !== "stats" && ps.visual !== "number") slide.stats = undefined;
    if (ps.visual === "number" && slide.stats) slide.stats = slide.stats.slice(0, 1);
    if (ps.visual !== "timeline") slide.timeline = undefined;
    if (ps.visual !== "columns") slide.columns = undefined; else if (slide.columns?.length) slide = { ...slide, lines: [] };
    if (ps.visual === "stats" && slide.stats && slide.lines.length > 2) slide = { ...slide, lines: slide.lines.slice(0, 2) };
    if (ps.visual !== "diagram") slide.figure = undefined;
    if (ps.visual === "flow" && !slide.flow && ps.hint) { const f = ps.hint.split(/\s*(?:->|→)\s*/).map((x) => x.trim()).filter(Boolean); if (f.length >= 2) slide.flow = f.slice(0, 6); }
    if (ps.role === "cover") slide = { ...slide, lines: slide.lines.slice(0, 1).map((l) => ({ ...l, bullet: false })) };
    const part = hasSource(request) && ps.role === "content" ? partFor(asked, ps.topic) : "";
    const backing = part || (web && ps.role === "content" ? web.replace(/<\/?search_results[^>]*>/g, " ").replace(/Sources:[\s\S]*$/, "") : "");
    if (part && ps.visual === "chart" && !slide.table) { const t = trendTable(part); if (t) slide = { ...slide, chart: "bar", table: t }; }
    if (backing && !slide.lines.length && !slide.stats?.length && !slide.columns?.length && !slide.flow && !slide.table && !slide.figure) { const f = slideFromPart(ps.topic, backing); slide = { ...slide, lines: f.lines }; steps[i].job = "text (from the source, the model's slide was empty)"; }
    if (part && ps.visual === "timeline" && !slide.timeline) { const ev = eventsIn(part); if (ev.length >= 3) slide = { ...slide, timeline: ev }; }
    // what the part means, in a line under the title: a slide that only lists is a slide that does not say anything
    if (part && !slide.blocks?.length && !slide.columns?.length && !slide.flow && !slide.figure && slide.lines.length <= 3 && !["image", "quote", "number"].includes(ps.visual)) {
      const msg = (ps.visual === "chart" || trendTable(part) ? insightOf(slide.table ?? trendTable(part), part) : null) ?? takeawayOf(part);
      if (msg && !slide.lines.some((l) => l.text.toLowerCase().includes(msg.toLowerCase().slice(0, 30)))) slide = { ...slide, blocks: [{ kind: "callout", text: msg }], lines: slide.lines.slice(0, 2) };
    }
    if (ps.role === "cover") slide.title = plan.title.slice(0, LIMITS.titleChars); // the cover carries the title of the presentation, the one the file is named by
    slide = verifyQuotes(slide, `${full}\n${web}`);
    } catch (e) {
      // a rule that fails on an odd slide never loses the slide: it is kept as the model wrote it
      if (o.signal?.aborted) throw e;
    }
    slide.layout = ps.role === "cover" ? "cover" : ps.role === "closing" ? "closing" : ps.visual === "quote" && slide.blocks?.some((b) => b.kind === "quote") ? "quote" : ps.visual === "number" && slide.stats?.length === 1 ? "bignumber" : undefined;
    slide.image = undefined; // the picture is the next step's
    slides.push(slide);
    end(g, "done", problems.length ? "cut down to the limits" : `${slide.lines.length} lines`);
    yield run();
    yield show();
  }

  for (const sl of plan.slideLooks ?? []) { const k = sl.n - 1, st = parseStyle(slideLookStyle(sl)); if (slides[k] && st && slides[k].layout !== "cover") slides[k] = { ...slides[k], style: { ...st, ...slides[k].style } }; }

  // the sources of the web research that the slides use, or the ones consulted; with a number of slides asked for, they go in the notes
  const srcSlide = sourcesSlide(slides, found);
  if (srcSlide) {
    if (count) { const last = slides[slides.length - 1]; slides[slides.length - 1] = { ...last, notes: `${last.notes ? `${last.notes}\n` : ""}Sources:\n${srcSlide.notes}`.slice(0, 1800) }; }
    else if (slides.length < MAX_DECK_SLIDES) {
      plan.slides.push({ role: "content", topic: srcSlide.title, visual: "none", hint: "" });
      slides.push(srcSlide);
      steps.push({ file: `Slide ${slides.length} · ${srcSlide.title}`, action: "new", job: "sources of the research", status: "waiting", stages: [] });
      yield run();
    }
  }

  // 3 ---- the diagrams and the pictures
  const pics: Pics = {};
  for (const [i, ps] of plan.slides.entries()) {
    if (ps.visual !== "diagram" || !o.figure) continue;
    aborted();
    const step = steps[i];
    const g = begin(step.stages!, "visual", "Diagram", `drawing the ${ps.hint || "diagram"}`, "Illustrator");
    phase = `Slide ${i + 1} · drawing the diagram`;
    yield run();
    const fig = slides[i].figure;
    let drawn = false;
    if (fig) { try { const p = await o.figure(fig.lang, fig.raw); if (p) { pics[figureKey(fig.lang, fig.raw)] = p; drawn = true; } } catch (e) { if (o.signal?.aborted) throw e; } }
    if (!drawn) { slides[i] = { ...slides[i], figure: undefined }; steps[i].job = `${steps[i].job} (the diagram could not be drawn)`; }
    end(g, drawn ? "done" : "skipped", drawn ? "drawn" : "could not be drawn, the slide keeps its text");
    yield run();
  }
  for (const [i, ps] of plan.slides.entries()) {
    if (ps.visual !== "image" || !o.candidates) continue;
    aborted();
    const step = steps[i];
    const g = begin(step.stages!, "visual", "Picture", `looking on Wikimedia Commons for “${ps.hint}”`, "Illustrator");
    phase = `Slide ${i + 1} · looking for a picture of ${ps.hint}`;
    yield run();
    try {
      const list = (await o.candidates(ps.hint)).filter((c) => !/\.(svg|gif|tif|tiff)$/i.test(c.file));
      for (const c of list.slice(0, 3)) {
        const p = o.picture ? await o.picture(c.file) : null;
        if (!p) continue;
        pics[c.file] = p;
        slides[i] = { ...slides[i], image: { caption: plain(c.description).slice(0, 70), file: c.file } };
        break;
      }
    } catch (e) { if (o.signal?.aborted) throw e; }
    const ok = !!slides[i].image;
    if (!ok) steps[i].job = `${steps[i].job} (no picture found)`;
    end(g, ok ? "done" : "skipped", ok ? slides[i].image!.file.slice(0, 50) : "none found, the slide keeps its text");
    yield run();
  }

  // 4 ---- every slide judged: drawn and looked at when the host can draw, measured by the app's own layout check otherwise
  let source = deckSource(plan.theme, slides, plan.tweak);
  const render = o.render;
  // the layout measure judges a slide without drawing it: what does not fit, as sentences
  const overflowOf = (i: number, src: string, sl: Slide): string[] => {
    try { return layoutSlide(sl, themeOf(src), { index: i, count: slides.length, pics }).overflow; } catch { return ["the layout could not be measured"]; }
  };
  // the model's rewrite of a slide that does not fit: the same fix request with or without a renderer
  const rewrite = async (i: number, before: Slide, seen: string[], round: number): Promise<Slide> => {
    let next: Slide | null = null;
    try {
      const reply = await collect(o.stream, `${o.id}:fix${i}:${round}`, [{ role: "system", content: SLIDE_WRITER }, { role: "user", content: `${slidePrompt(request, plan, i, seen, slideSource({ ...before, image: undefined }), "", saidBefore(slides.slice(0, i)))}\n\n${fixInstruction(seen)}` }], add, o.signal, undefined, undefined, meter);
      next = parseSlideReply(reply);
    } catch (e) { if (o.signal?.aborted) throw e; }
    // A reply that is not the slide rewritten (prose like "OK", or an empty shell) is not a fix:
    // the slide then keeps its text and its visuals whole, and the layout judgment below decides.
    // What the model did not resend of a visual (timeline, callout, chart, flow) is kept from before.
    const body = (s: Slide) => !!(s.lines.length || s.table?.length || s.flow || s.figure || s.stats?.length || s.columns?.length || s.blocks?.length || s.timeline?.length);
    let candidate: Slide = next && next.title && (body(next) || !body(before))
      ? { ...next, flow: before.flow && next.flow ? next.flow : before.flow, stats: next.stats ?? before.stats, columns: next.columns ?? before.columns, timeline: next.timeline ?? before.timeline, blocks: next.blocks ?? before.blocks, table: before.table, chart: before.chart, image: before.image, notes: next.notes || before.notes }
      : before;
    candidate = verifyQuotes(candidate, full);
    // a fix never changes what a slide IS: its layout stays, the cover keeps the deck's title and one subtitle line
    candidate = { ...candidate, layout: before.layout };
    if (before.layout === "cover") candidate = { ...candidate, title: before.title, lines: candidate.lines.slice(0, 1).map((l) => ({ ...l, bullet: false })) };
    if (slideProblems(candidate).length) candidate = trimSlide(candidate);
    // an unchanged slide that does not fit loses a line; one that is too empty is never made emptier
    if (JSON.stringify(candidate) === JSON.stringify(before) && !fixInstruction(seen).startsWith("Fill")) candidate = { ...trimSlide(before), lines: before.lines.slice(0, Math.max(1, before.lines.length - 1)) };
    return candidate;
  };
  for (const [i] of slides.entries()) {
    aborted();
    const step = steps[i];
    const tight = overflowOf(i, source, slides[i]);
    if (!render) {
      // No renderer here: nothing is drawn, no render pass is counted, and no stage says a
      // slide was looked at. The layout check is the only judge: a slide that fits is left
      // alone, one that does not is fixed and each candidate is judged by the measure again
      // (kept only when less of it overflows; a fix that makes it worse is undone).
      const g = begin(step.stages!, "layout", "Layout check", "measuring the slide's layout", "Tester");
      phase = `Slide ${i + 1} · checking the layout`;
      end(g, tight.length ? "error" : "done", tight.length ? tight[0].slice(0, 90) : "layout fits, not drawn");
      yield run();
      if (!tight.length) { if (step) step.status = "done"; continue; }
      let seen = tight.slice();
      for (let round = 0; seen.length && round < (o.lowPower ? 1 : 2); round++) {
        aborted();
        const fix = begin(step.stages!, "fix", "Fix", seen[0].slice(0, 80), "Fixer", o.modelOf?.());
        phase = `Slide ${i + 1} · fixing: ${seen[0]}`;
        yield run();
        const before = slides[i];
        const candidate = await rewrite(i, before, seen, round);
        const trial = deckSource(plan.theme, slides.map((s, k) => (k === i ? candidate : s)), plan.tweak);
        const after = overflowOf(i, trial, candidate);
        const better = after.length < seen.length;
        if (better) { slides[i] = candidate; source = trial; seen = after; }
        end(fix, better ? "done" : "skipped", better ? (seen.length ? "better, still not perfect" : "fixed") : "made it worse, undone");
        yield run();
        if (better) yield show();
        if (!better) break;
      }
      if (step) step.status = "done";
      continue;
    }
    // low power with a renderer: a slide the layout check finds fine is never drawn at all
    if (o.lowPower && !tight.length) continue;
    try {
      const g = begin(step.stages!, "shot", "Screenshot", "drawing the slide and checking it", "Tester");
      phase = `Slide ${i + 1} · checking how it looks`;
      yield run();
      const drawn = (metrics.renders++, await render(deckHtml(source, pics, i)).catch((): RenderResult => ({ problems: [] })));
      // the layout check is a judge too: a tight slide is fixed even when the screenshot reports nothing
      // the vision verdict is a judge like the others: it is part of the problems a fix is measured against, and a fix is looked at again,
      // so "a big empty area" is never "fixed" by a rewrite nobody looked at (the count of problems must go DOWN for a fix to be kept)
      const looks = !!(o.lookAt && !o.lowPower);
      const lookAtSlide = async (shot: string | undefined, title: string): Promise<string[]> => {
        if (!shot || !looks) return [];
        metrics.reviews++;
        const verdict = parseProblem((await o.lookAt!(shot, `${LOOK_SLIDE}\n\n${lookSlidePrompt(title)}`).catch(() => null)) ?? "");
        return verdict ? [verdict] : [];
      };
      let result: RenderResult = { shot: drawn.shot, problems: [...tight, ...drawn.problems, ...(await lookAtSlide(drawn.shot, slides[i].title))] };
      let seen = result.problems.slice();
      g.shot = result.shot;
      end(g, seen.length ? "error" : "done", seen.length ? seen[0].slice(0, 90) : "looks fine");
      yield run();
      for (let round = 0; seen.length && round < (o.lowPower ? 1 : 2); round++) {
        aborted();
        const fix = begin(step.stages!, "fix", "Fix", seen[0].slice(0, 80), "Fixer", o.modelOf?.());
        phase = `Slide ${i + 1} · fixing: ${seen[0]}`;
        yield run();
        const before = slides[i];
        const candidate = await rewrite(i, before, seen, round);
        const trial = deckSource(plan.theme, slides.map((s, k) => (k === i ? candidate : s)), plan.tweak);
        const drawnAfter = (metrics.renders++, await render(deckHtml(trial, pics, i)).catch((): RenderResult => ({ problems: seen })));
        const after: RenderResult = { shot: drawnAfter.shot, problems: [...overflowOf(i, trial, candidate), ...drawnAfter.problems, ...(await lookAtSlide(drawnAfter.shot, candidate.title))] };
        const better = after.problems.length < result.problems.length;
        if (better) { slides[i] = candidate; source = trial; result = after; seen = after.problems.slice(); fix.shot = after.shot; }
        end(fix, better ? "done" : "skipped", better ? (seen.length ? "better, still not perfect" : "fixed") : "made it worse, undone");
        yield run();
        if (better) yield show();
        if (!better) break;
      }
    } catch (e) {
      // a check that fails for a reason of its own (the window, a model) leaves the slide as it is and goes on to the next one
      if (o.signal?.aborted) throw e;
      for (const g of step.stages ?? []) if (g.status === "running") end(g, "skipped", "the check could not run");
    }
    if (step) step.status = "done";
  }
  for (const s of steps) s.status = "done";

  // the layout's own verdict, kept for the summary
  try { quality = deckQuality(slides); } catch { /* a score is a report, never a failure */ }
  const left = (() => { try { return slides.map((s, i) => ({ i, p: layoutSlide(s, themeOf(source), { index: i, count: slides.length, pics }).overflow })).filter((x) => x.p.length); } catch { return []; } })();

  // 5 ---- the summary
  const files = wikiFilesIn(source);
  const title = plan.title.replace(/"/g, "'").slice(0, 80);
  const artifact = `<artifact type="pptx" title="${title}">\n${source.trim()}\n</artifact>`;
  phase = "Writing the summary…";
  yield run();
  const report = `Presentation title (exact): ${plan.title}\nSlides: ${slides.length}. Theme: ${themeOf(`Theme: ${plan.theme}`).name}. Pictures: ${files.length}. Charts: ${slides.filter((s) => s.chart).length}. Flows and diagrams: ${slides.filter((s) => s.flow || s.figure).length}. Model calls: ${metrics.calls} (${metrics.retries} retries).${render ? ` Render passes: ${metrics.renders}. Vision reviews of screenshots: ${metrics.reviews}.` : " There is no renderer here: the slides were checked by the app's own layout measure only, not drawn or screenshotted."} Preview updates: ${metrics.previews}. Elapsed: ${elapsed()}s. Power mode: ${o.lowPower ? "low" : "full"}. ${o.lowPower ? (render ? "The vision check of screenshots was skipped; only slides the app's own layout check found too tight were drawn and fixed, once." : "The vision check was skipped and nothing was drawn: slides the app's own layout check found too tight were fixed once, judged by that measure.") : ""} Slide titles: ${slides.map((s) => s.title).join(" / ")}. ${info === "enough" ? "The facts come from the text the person gave." : o.search ? "Facts missing from the person's text were searched on the web." : "The text has few facts, so some facts come from the model's memory. State this in the report."}${srcSlide ? ` The web research is credited: ${srcSlide.lines.length} sources, ${count ? "in the notes of the last slide" : "on the last slide"}.` : ""}${left.length ? ` Slides still tight: ${left.map((x) => x.i + 1).join(", ")}.` : ""}${quality?.failed.length ? ` Weak points found by the app's quality check: ${quality.failed.map((f) => f.note).join("; ")}.` : ""}`;
  let explanation = "";
  try {
    explanation = (await collect(o.stream, `${o.id}:deckexplain`, [{ role: "user", content: `[You made a presentation yourself; it is open next to your message and the user can edit its text with the Edit button, or ask you to change it.]\n${report}\n\nReply to the user, in the language of their request: ${asked.slice(-300)}\nSay in 2 or 3 short sentences what you made (give the title exactly as written above, the number of slides, the look), that they can save it as a PowerPoint file with Save as, and offer one concrete change (another theme, a shorter version, speaker notes). Say only what the facts above say. First person singular. No code, no <artifact> tag.` }], add, o.signal, undefined, undefined, meter)).replace(/<artifact[\s\S]*?(?:<\/artifact>|$)/gi, "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  } catch (e) { if (o.signal?.aborted) throw e; }
  // the title is the one of the file, whatever a model remembered of the request
  explanation = explanation.replace(/[“"«]([^”"»\n]{8,120})[”"»]/g, (m, q: string) => (q.trim() === plan.title || q.trim() === title ? m : `“${plan.title}”`));
  if (!explanation) explanation = `Done: “${plan.title}”, ${slides.length} slides.`;
  phase = "";
  // the verdict is settle()'s over every model call the deck made (a call that failed and was written around is a failed step): the only writer of the final status
  yield run(settle({ steps: o.runSteps?.() ?? [] }).state === "done" ? "done" : "unresolved");
  const text = `${artifact}\n\n${explanation}`;
  yield shown ? { id: o.id, type: "replace", text } : { id: o.id, type: "answer", text };
  return { handled: true, text, stats: total };
}
