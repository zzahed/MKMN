import { newChapters } from "./chapters";
import type { BuildCall, BuildRun, BuildStage, BuildStep, ChatEvent, ChatMessage, ChatStats, WriterRole } from "../shared/types";
import { withAnswer } from "./chat";
import { settle, type SettleGate } from "./harness/settle";
import type { SettledStep } from "./harness/run";
import { ARTIFACT_INSTRUCTIONS } from "./artifacts";
import { routeVisual } from "./visualRoute";
import { FileLike, linkedFiles, mergeFiles, wireHtml } from "./bundle";
import { Skeleton } from "./skeletons";
import { GAME_WORDS, ARCADE_WORDS, WORLD_WORDS, explicitWay, gameFileName } from "./engine";
import { engineExamplesFor } from "./engineSkeletons";
import { buildXPage, readBuild, resumable } from "./xbuild";
import { buildProgram } from "./construct/pipeline";
import { pickTemplate, templatePage } from "./construct/templates";
import { readMark } from "./construct/marks";
import type { Scenario } from "./construct/scenarios";
import type { Unit } from "./construct/types";
import { editXPage } from "./xedit";
import { takeParts } from "./slidePicks";
import { usesBlocks } from "./gameBlocks";
import { loadIcons } from "./page/iconTable";
import { FOCUS_FROM, Range, diffText, errorLines, excerpts, outlineText, resolveSpots } from "./focus";
import { applyEdits, blame, latestArtifacts, parseReply, plainScript, rawFile, REPAIR_INSTRUCTIONS, repairPrompt, stripEdits, withoutPointers } from "./review";
import { ProbePlan, lostEffects, quickErrors } from "./codecheck";
import { artifactsIn, replaceArtifact } from "./artifacts";
import { stripSubagents } from "./agents";
import { withSystem } from "./effort";
import { parseYesNo, yesNoPrompt, Q } from "./router";
import { escapeRe } from "./escape";
import { skeletonFor, type Plan, PLANNER_INSTRUCTIONS, wantsFiles, planPreview, BEHAVIOUR_WORDS, GAME_OR_TOOL, RESUME_WORDS, directPlan, looksLikeChange, guessFile, OFFICE_FILE, parsePlan } from "./buildPlan";
import { kindOfFile, artifactText, stubHistory, textOf, scriptOf, lostSurface, interfaceOf, clip, plannerPrompt, rank, skeletonFile } from "./buildContext";
import { docNote, RULES, SPEC_INSTRUCTIONS, specPrompt, cleanSpec, writerInstructions, writerPrompt, closeHtml, slideNumberOf, slideSpan, EDITOR_INSTRUCTIONS, LOCATOR_INSTRUCTIONS, editorPrompt, cleanFile, rewriteIsSound } from "./buildPrompts";
import { LOOK_INSTRUCTIONS, lookPrompt, parseLook, plural, seenProblems } from "./buildChecks";
// The parts of the build that are not the run itself live in their own modules; their names stay importable from here.
export { MAX_PLAN_FILES, type PlanFile, type Plan, PLANNER_INSTRUCTIONS, wantsFiles, needsTools, planPreview, WANTS_SEPARATE_FILES, WANTS_VISUAL, WANTS_CHART, directPlan, looksLikeChange, guessFile, parsePlan } from "./buildPlan";
export { kindOfFile, artifactText, stub, stubHistory, scriptSurface, lostSurface, interfaceOf, fileMap, plannerPrompt, skeletonFile } from "./buildContext";
export { SPEC_INSTRUCTIONS, specPrompt, cleanSpec, writerInstructions, writerPrompt, closeHtml, slideNumberOf, slideSpan, EDITOR_INSTRUCTIONS, LOCATOR_INSTRUCTIONS, editorPrompt, cleanFile, rewriteIsSound } from "./buildPrompts";
export { LOOK_INSTRUCTIONS, lookPrompt, parseLook, seenProblems } from "./buildChecks";

/**
 * Work on files without keeping the files in the conversation. The main session talks to the user; the code is written
 * and changed by short sessions of their own, one after another (the NPU holds one model), each one seeing only what its
 * job needs: a planner (names and jobs, never code), one writer per new file, one editor per changed file that works on
 * the lines concerned and sends edit blocks, and at the end the main session explains what was done.
 * Nothing here is switched on by the user: a request that needs files goes through it, a chat does not.
 */

/** Characters under which a file is simply rewritten for a change: shorter than the edit blocks that would describe it. */
export const TINY_FILE = 1200;
export const RETRY_NOTE = "None of your SEARCH blocks matched the file, so nothing changed. Copy the old lines character for character from the file shown above (no line numbers, no code fence, keep the indentation), keep each SEARCH short (2 to 6 lines), and send the edit blocks again.";

// ------------------------------------------------------------------ the run

/** `role` tells which model should answer, when the user gave a role a model of its own (Settings → Which model writes what). */
export type Session = (sid: string, messages: ChatMessage[], worker: boolean, role?: WriterRole, schema?: object) => AsyncGenerator<ChatEvent>;

export const roleOfFile = (name: string): WriterRole | undefined => (/\.html?$/i.test(name) ? "html" : /\.css$/i.test(name) ? "css" : /\.m?js$/i.test(name) ? "js" : undefined);

export interface StepwiseOptions {
  id: string;
  /** The conversation as sent: system message, turns with their files, the new request. */
  messages: ChatMessage[];
  /** One completion in a session of its own. `worker` = short thinking. */
  stream: Session;
  signal?: AbortSignal;
  /** What the person asked for on the step in progress: `n` goes up with each request; a session that sees it go up stops where it is. `skip` leaves the step out, `back` writes the one before it again. */
  control?: () => { n: number; action: "skip" | "back" };
  /** The person's press as the build first sees it: the run records it — the press becomes a journal fact and settle() reads the effective steps. Fired once per press, at the first control poll that sees it. */
  onControl?: (action: "skip" | "back") => void;
  /** Characters of code a session can take next to its instructions. */
  maxChars: number;
  focusFrom?: number;
  /** Runs a page the way the preview does (keys, clicks) and says what went wrong. Without it, the test run is skipped. */
  /** The name of the model a role runs on, to show next to the agent that uses it. */
  modelOf?: (role?: WriterRole) => string | undefined;
  /** A model that can see looks at a screenshot of the finished page and says what is wrong with it; null when none is installed or it could not answer. */
  lookAt?: (shot: string, question: string) => Promise<string | null>;
  /** One yes/no question about the request put to the small router model; null when it cannot answer. */
  askRouter?: (ask: string) => Promise<boolean | null>;
  /** The person pressed "Build it instead" on an offered answer: the build question is not asked again — the click is the yes. */
  buildWanted?: boolean;
  /** The run's settled steps, for the verdict: the final status is settle()'s over every model call the build made (absent: the gates alone decide). */
  runSteps?: () => readonly SettledStep[];
  /** The run's gate setter: the build hands its gates to the run, so the run's verdict and the final status are one decision. */
  runGates?: (gates: readonly SettleGate[]) => void;
  check?: (page: FileLike, files: FileLike[], scenarios?: Scenario[]) => Promise<{ errors: string[]; notes?: string[]; shot?: string; wired?: number; scenarios?: { text: string; ok: boolean; detail: string }[]; probe?: { plan: ProbePlan; effects: Record<string, boolean>; seen?: Record<string, boolean> } }>;
}

export type StepwiseResult =
  | { handled: true; text: string; stats: ChatStats }
  /** Not a job for files: the main session answers, with `messages` (files reduced to stubs, plus the parts asked for).
   * `reason` says why the build did not take the request — shown to the person, never silent. */
  | { handled: false; messages: ChatMessage[]; reason?: string };

const withoutArtifactRules = (m: ChatMessage): ChatMessage => (m.role === "system" && typeof m.content === "string" ? { ...m, content: m.content.replace(ARTIFACT_INSTRUCTIONS, "").trim() } : m);

async function collect(stream: Session, sid: string, messages: ChatMessage[], add: (s: ChatStats) => void, signal?: AbortSignal, role?: WriterRole, schema?: object): Promise<string> {
  let text = "";
  for await (const ev of stream(sid, messages, true, role, schema)) {
    text = withAnswer(text, ev);
    if (ev.type === "done") add(ev.stats);
  }
  if (signal?.aborted) throw new Error("aborted");
  return text;
}

/** The helper behind each stage. The tester has no model: it runs the page itself, on this PC. */
export const AGENTS: Record<string, { name: string; model: boolean }> = {
  plan: { name: "Planner", model: true }, spec: { name: "Planner", model: true }, edit: { name: "Editor", model: true }, write: { name: "Writer", model: true },
  fix: { name: "Fixer", model: true }, explain: { name: "Narrator", model: true }, baseline: { name: "Tester", model: false }, look: { name: "Viewer", model: false }, run: { name: "Tester", model: false }
};

/** The build's gates for settle(): the rules that steps alone cannot see. Each one,
 * not passed, holds the build at unresolved — the files may exist, but the work did not prove itself. */
export function buildGates(unresolved: string[], failedFiles: number, failedCalls: number, checkRan: boolean): SettleGate[] {
  return [
    { name: "test-run", ok: unresolved.length === 0, reason: unresolved.length === 1 ? "the test run still shows a problem" : `the test run still shows ${unresolved.length} problems` },
    { name: "files", ok: failedFiles === 0, reason: failedFiles === 1 ? "a file could not be made" : `${failedFiles} files could not be made` },
    { name: "calls", ok: failedCalls === 0, reason: "a model call failed or timed out and was given up" },
    { name: "check-ran", ok: checkRan, reason: "the page could not be checked, so it is not known to work" },
  ];
}

/** The build's final status, from settle(): `done` only when the run settles done — every call ok and every build gate passed. */
export function buildStatus(unresolved: string[], failedFiles: number, failedCalls: number, checkRan: boolean): "done" | "unresolved" {
  return settle({ steps: [], gates: buildGates(unresolved, failedFiles, failedCalls, checkRan) }).state === "done" ? "done" : "unresolved";
}

/**
 * How much a construction session may write before it is cut off. Writing a unit or a page needs room; a planning question is answered
 * in a short list, and a small model that rambles there costs minutes for nothing (the snake record's Wiring stage alone took 93.6 s and
 * wrote far more than the one line per unit it was asked for). The room a plan question gets is read from what it must return: a wiring
 * line per unit, one line per part, or a handful of lines for the meaning of the numbers.
 */
export function outputCap(sid: string, user: string): number {
  if (/:Units?: /.test(sid)) return 9000; // a unit, or a group of three, may be a long function
  const label = /:x:\d+:(.+?):\d+$/.exec(sid)?.[1] ?? "";
  const units = (user.match(/^(?:fn|view|handler)\s/gm) ?? []).length;
  if (/^Wiring/.test(label)) return Math.min(3000, 240 + 140 * Math.max(units, 4));
  if (/^(Shared|Screen|Actions|Calculations)$/.test(label)) return 3000;
  if (/^(Structure|Style|Conventions)$/.test(label)) return 1500;
  if (/^Scenarios$/.test(label)) return 2500;
  if (/^Requirements$/.test(label)) return 6000;
  if (/^Plan\b/.test(label)) return 4000;
  return 16000;
}
const userOf = (ms: ChatMessage[]): string => { const last = ms[ms.length - 1]; return last && typeof last.content === "string" ? last.content : ""; };

export async function* stepwise(o: StepwiseOptions): AsyncGenerator<ChatEvent, StepwiseResult> {
  // the pages a build writes name icons, and the game engine's page carries their drawings:
  // the table lands out of the startup bundle, so every build waits for it before any page
  // is written, tested or exported (else the first page draws no icon and keeps none)
  await loadIcons();
  const total: ChatStats = { ttftSec: null, tokPerSec: null, tokens: 0, totalSec: 0 };
  // how many model calls reported verified usage and how many did not (chunk counts, missing stats, or a failed call): the build's own token total is verified only when no call estimated
  // a failed or timed-out call is its own count too: a build a call failed in does not end as a clean done, whatever the test run then says
  let verifiedCalls = 0, estimatedCalls = 0, failedCalls = 0;
  const add = (s: ChatStats) => {
    total.tokens += s.tokens;
    if (s.tokensEstimated) { total.tokensEstimated = true; estimatedCalls++; } else { verifiedCalls++; }
    total.totalSec = Math.round((total.totalSec + s.totalSec) * 100) / 100;
    if (total.ttftSec === null) total.ttftSec = s.ttftSec;
    if (total.answerSec == null) total.answerSec = s.answerSec;
    if (total.tokPerSec === null) total.tokPerSec = s.tokPerSec;
  };
  const aborted = () => { if (o.signal?.aborted) throw new Error("aborted"); };
  let ctlSeen = 0;
  const ctl = () => {
    const c = o.control?.() ?? { n: 0, action: "skip" as const };
    if (c.n > ctlSeen) { ctlSeen = c.n; o.onControl?.(c.action); } // the press, the moment the build first sees it — once, whatever the many polls
    return c;
  };
  let seenCtl = ctl().n;
  const lastUserAt = o.messages.map((m) => m.role).lastIndexOf("user");
  const request = textOf(o.messages[lastUserAt]);
  const files = latestArtifacts(o.messages) as FileLike[];
  const startedAt = Date.now();
  let callN = 0;
  const pendingCalls: BuildCall[] = [];
  /** A finished call, for the log: what it was for, how long, how much, and the start of what it was told and answered. */
  const recordCall = (sid: string, msgs: ChatMessage[], reply: string, think: string, began: number, stats: ChatStats | null, role?: WriterRole, error?: string) => {
    // a call that ended in error never produced a verified done-event; count it as unverified so the build total is not declared verified over a failed call
    if (error) { estimatedCalls++; failedCalls++; }
    const sent = msgs.reduce((n, m) => n + textOf(m).length, 0);
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    // the count is verified only when the caller marked it so AND nothing failed in between
    const callEstimated: boolean = stats ? (!!stats.tokensEstimated || !!error) : true;
    pendingCalls.push({ n: ++callN, sid: sid.replace(/^[^:]*:/, ""), at: Math.round((Date.now() - startedAt) / 100) / 10, sec: Math.round((Date.now() - began) / 100) / 10, model: o.modelOf?.(role), sent, got: reply.length, thought: think.length, tokens: stats?.tokens, tokPerSec: stats?.tokPerSec ?? null, tokensEstimated: callEstimated, prompt: lastUser ? textOf(lastUser).slice(0, 1200) : undefined, reply: reply.length > 1800 ? `${reply.slice(0, 1400)}\n[…${reply.length - 1800} characters…]\n${reply.slice(-400)}` : reply, error });
  };
  const passthrough = (reason?: string): StepwiseResult => {
    if (reason) console.log(`[build] ${o.id}: not built, answering in the chat: ${reason}`);
    return { handled: false, messages: o.messages, ...(reason ? { reason } : {}) };
  };

  if (lastUserAt < 0) return passthrough();

  // Models decide whether to build: the router first, then the chat model.
  // Word checks supply a fallback when neither answers and filter optional offers
  // when their votes split.
  const askModel = async (question: string): Promise<boolean | null> => {
    const p = yesNoPrompt(request, question);
    let reply = "";
    try {
      for await (const ev of o.stream(`${o.id}:x:ask`, [{ role: "system", content: p.system }, { role: "user", content: p.user }], true)) {
        if (ev.type === "done") add(ev.stats);
        reply = withAnswer(reply, ev);
        if (reply.replace(/<think>[\s\S]*?<\/think>/g, "").trim().length >= 3) break;
      }
    } catch (e) { if (o.signal?.aborted) throw e; return null; }
    // the replies to the closed questions decide the route: they go in the log, so a wrong turn can be read afterwards
    console.log(`[build] ${o.id}: asked "${question.slice(0, 90)}" — the model answered: ${JSON.stringify(reply.trim().slice(0, 120))}`);
    return parseYesNo(reply);
  };
  const ask = async (question: string): Promise<boolean | null> => (o.askRouter ? await o.askRouter(question).catch(() => null) : null) ?? (await askModel(question));
  // A wrong "no" is the costly mistake (a request to build answered as a chat, or a change taken for a new program that replaces the file), and the small router is the one that
  // makes it: when it does not say yes, the chat model is asked the same question, and either one saying yes is a yes.
  // The split vote (the rule, owner-approved, from the real 4b records): when the router was ASKED and did
  // not say yes — it said no, or did not answer — and the chat model says yes, the request is NEVER built
  // silently. The confirming question this case used in an earlier build is gone: the real confgate measured it adding
  // nothing (both of its false builds went through the model's own confirmed yes) — the request is answered in
  // the chat, and requests with build context get an optional file action under the answer,
  // which sends the same request through the build path. A router yes still builds directly. When there is no router at all (no askRouter —
  // a configuration, not a split of two votes) the confirming question stands: the lone chat-model yes
  // measured 4 of 24 knowledge answers built into pages in an earlier build.
  const trail: string[] = [];
  const askEither = async (question: string, label: string, confirm?: { question: string; label: string }): Promise<boolean | "offer" | null> => {
    const r = o.askRouter ? await o.askRouter(question).catch(() => null) : null;
    if (r === true) { trail.push(`${label}: router yes`); return true; }
    const m = await askModel(question);
    trail.push(`${label}: ${o.askRouter ? `router ${r === null ? "no answer" : "no"}, ` : ""}chat model ${m === null ? "no answer" : m ? "yes" : "no"}`);
    if (m !== true) return m === false || r === false ? false : null;
    // the votes split (the router was asked and did not say yes, and the chat model says yes):
    // never a silent build — the chat answers, and the app offers the same request as a build
    if (o.askRouter) return "offer";
    // no router at all: the lone chat-model yes keeps its confirming question (a wrong no is the costly mistake)
    if (!confirm) return true;
    const c = await askModel(confirm.question);
    trail.push(`${confirm.label}: ${c === null ? "no answer" : c ? "yes" : "no"}`);
    // a clear no vetoes; a second yes confirms the build; no answer leaves the first vote standing (a wrong no is the costly mistake)
    return c === false ? false : true;
  };
  const unfinished = files.find((f) => resumable(f.content) || (!!readMark(f.content, "x-construct") && !/<!--\s*\/x-construct\s*-->/.test(f.content)));
  // An identity question ("Who are you?", "من طورك؟") is a conversation about the assistant itself, never a build. The real
  // runs (identity-who-en) show the router voting yes on the build question for "Who are you?" — an easy wrong yes for a tiny
  // model — and the either-yes below made "new" the route. So when the build question said yes, the identity question is asked.
  // The 4b real runs then showed the mirror defect: the router's lone "no" here short-circuited the question and the chat model
  // was never asked — the model whose wrong yes on the build question had put the request on this path — and the tiny router
  // answered "no" on every identity request it was given. The chat model's clear answer now decides: its yes is the identity
  // route, its no keeps the build, and no answer keeps the build. The router's answer rides the trail and cannot decide on its
  // own — its lone yes without the chat model still keeps the build (a wrong yes would turn a build into a chat).
  const askIdentity = async (): Promise<boolean | null> => {
    const r = o.askRouter ? await o.askRouter(Q.identity).catch(() => null) : null;
    const m = await askModel(Q.identity);
    trail.push(`asking who the assistant is: ${o.askRouter ? `router ${r === null ? "no answer" : r ? "yes" : "no"}, ` : ""}chat model ${m === null ? "no answer" : m ? "yes" : "no"}`);
    return m === true ? true : m === false ? false : null;
  };
  type Intent = "chat" | "new" | "change" | "continue" | "offer";
  const decide = async (): Promise<Intent | null> => {
    const ctx = files.length ? "In this conversation a program was already written, and the person writes again. " : "";
    if (unfinished && (await ask(`${ctx}Does it ask to continue, resume or finish the work that was stopped?`)) === true) return "continue";
    // the person pressed "Build it instead" on an offered answer: the click is the yes — no vote is asked again
    if (o.buildWanted) {
      if (!files.length) return "new";
      const about = await ask(`${ctx}Is it about the program that already exists (change it, fix it, add to it), not a new one?`);
      return about === null ? null : about ? "change" : "new";
    }
    const wants = await askEither(`${ctx}${Q.program}`, "something that runs to make or change", { question: `${ctx}${Q.programConfirm}`, label: "make a program, page or file, confirmed" });
    if (wants === null) return null;
    if (wants === false) return "chat";
    // the votes split: the identity carve-out decides between a plain answer and the offered
    // action — an identity question ("Who are you?") is answered in the chat with nothing offered
    if (wants === "offer") {
      if (await askIdentity() === true) return "chat";
      // Disagreement alone is insufficient: the request must name something to
      // build, describe a known game, or ask to change files already in the chat.
      // Keep Arabic subjects alongside the existing English file vocabulary.
      const hasSubject = wantsFiles(request) || /لعبة|ألعاب|برنامج|تطبيق|موقع|صفحة|واجهة|أداة/u.test(request);
      const actionRequest = request.replace(/^\s*(?:can|could|would|will)\s+you\s+(?:please\s+)?/i, "").replace(/\?\s*$/, "");
      const hasBuildContext = hasSubject || !!directPlan(actionRequest, []) || (files.length > 0 && looksLikeChange(actionRequest));
      return hasBuildContext ? "offer" : "chat";
    }
    if (await askIdentity() === true) return "chat";
    if (!files.length) return "new";
    const about = await askEither(`${ctx}Is it about the program that already exists (change it, fix it, add to it), not a new one?`, "about the program that exists");
    // a split here only names the shape of a build the router already sanctioned: the chat model's yes (an "offer") is a change
    return about === null ? null : about !== false ? "change" : "new";
  };
  const intent = await decide();
  if (trail.length) yield { id: o.id, type: "notice", text: `Understood as: ${intent === "offer" ? "chat" : intent ?? "unclear"} (${trail.join("; ")})` };
  if (intent === "offer") yield { id: o.id, type: "offer", offer: { action: "build", request } };
  if (intent === null) {
    // no model answered: the words stand in (a message with nothing in it to build is a chat)
    if (!files.length && request.trim().length < 15 && !directPlan(request, [])) return passthrough();
  } else if ((intent === "chat" || intent === "offer") && !files.length) return passthrough();
  // a chart, a diagram or a calculator of numbers is drawn by the app from a block of the reply: no planner call, no page to write
  if (!files.length && routeVisual(request)) return passthrough();
  // with no file in the chat, a message that asks for nothing to be made never reaches the planner
  if (!files.length && intent === null && !wantsFiles(request) && !directPlan(request, [])) return passthrough();

  const idle = (): ChatEvent => ({ id: o.id, type: "build", build: { status: "done", steps: [] } });
  const startStages: BuildStage[] = [];
  /** The last words of whatever a helper is writing or thinking right now (not a file: its code is shown by its panel), for the strip under the journal. */
  let live = "";
  // what has been written so far, for the counters of the card: finished calls count by their real token total, the one running by its text
  let curChars = 0, curLines = 0, doneLines = 0, doneChars = 0; // the whole work so far: every session, finished or running
  let artDraft = "";
  /** The unit the construction engine is writing right now, with what has come of it: the panel shows its code as it appears. */
  let activeUnit: { name: string; label: string; code: string } | null = null;
  const lineCount = (t: string) => (t ? t.split("\n").length : 0);
  const counting = (reply: string, think = "") => { curChars = reply.length + think.length; curLines = lineCount(reply); };
  const counted = () => { doneLines += curLines; doneChars += curChars; curChars = 0; curLines = 0; };
  const liveOf = (reply: string, think: string) => (reply || think).slice(-900);
  // The planner is a model call, seconds of waiting: it is only made when the words cannot say. A plain request for one small program, a
  // question or a remark about files that exist, and a change to a project that is one file, need no planner.
  let direct: Plan | null = null;
  const edit = (name: string): Plan => ({ mode: "build", design: "", files: [{ name, action: "edit", job: clip(request.trim(), 200) }], read: [] });
  const resumeFile = unfinished;
  let change = false;
  /** The model's answer to the "one page or several files" question, when it was asked. */
  let several: boolean | null = null;
  if (intent === null) {
    // no model answered: the old words decide
    direct = directPlan(request, files.map((f) => f.title));
    const resumed = !direct && request.trim().length < 80 && RESUME_WORDS.test(request.trim()) ? unfinished : undefined;
    if (resumed) direct = { mode: "build", design: "", files: [{ name: resumed.title, action: "new", job: "continue the page" }], read: [] };
    change = looksLikeChange(request);
    if (!direct && files.length && !change) direct = { mode: "answer", design: "", files: [], read: [] };
    if (!direct && files.length === 1 && change) direct = edit(files[0].title);
  } else if (intent === "continue" && unfinished) {
    direct = { mode: "build", design: "", files: [{ name: unfinished.title, action: "new", job: "continue the page" }], read: [] };
  } else if (intent === "chat" || intent === "offer") {
    direct = { mode: "answer", design: "", files: [], read: [] };
  } else if (intent === "change") {
    change = true;
    if (files.length === 1) direct = edit(files[0].title);
  } else if (intent === "new") {
    // one program in one page, or several files: a model says which (the planner is a call of its own, a half minute on a small model)
    several = await ask("Does it need several separate files or pages (a website with pages, a project) rather than one program in one page?");
    if (several === false) {
      const named = (GAME_WORDS.test(request) || ARCADE_WORDS.test(request)) && !skeletonFor(request) ? gameFileName(request) : "index.html";
      direct = { mode: "build", design: "", files: [{ name: named, action: "new", job: "the whole program in this one file: page, styling and working behaviour" }], read: [] };
    }
  }
  let plan: Plan = direct ?? { mode: "answer", design: "", files: [], read: [] };
  if (!direct) {
    const planning: BuildStage = { id: "plan", label: "Planning", status: "running", note: "working out which files to write or change", agent: "Planner", model: o.modelOf?.("plan") };
    const planStart = Date.now();
    planning.at = planStart;
    startStages.push(planning);
    yield { id: o.id, type: "build", build: { status: "running", steps: [], phase: "Planning: working out which files to write or change…", start: startStages.map((x) => ({ ...x })) } };
    try {
      // seen as it is written: how long it has been thinking, then its mode and the files it plans, as they come
      let reply = "", thought = 0, last = 0, think = "";
      const planMsgs: ChatMessage[] = [{ role: "system", content: PLANNER_INSTRUCTIONS }, { role: "user", content: plannerPrompt(o.messages, files) }];
      const planBegan = Date.now();
      let planStats: ChatStats | null = null;
      for await (const ev of o.stream(`${o.id}:plan`, planMsgs, true, "plan")) {
        if (ev.type === "done") { add(ev.stats); planStats = ev.stats; }
        if (ev.type === "thinking") { thought += ev.text.length; think += ev.text; }
        reply = withAnswer(reply, ev);
        if (Date.now() - last > 600) {
          last = Date.now();
          live = liveOf(reply, think);
          const secs = Math.round((Date.now() - planStart) / 1000);
          planning.note = planPreview(reply) || (thought ? `thinking, ${secs}s` : `reading the request, ${secs}s`);
          yield { id: o.id, type: "build", build: { status: "running", steps: [], phase: `Planning: ${planning.note}…`, live, start: startStages.map((x) => ({ ...x })) } };
        }
      }
      live = "";
      recordCall(`${o.id}:plan`, planMsgs, reply, think, planBegan, planStats, "plan");
      if (o.signal?.aborted) throw new Error("aborted");
      plan = parsePlan(reply, files.map((f) => f.title), request);
      // a Word, Excel or PowerPoint file is a zip: a writer told to reply with its raw content has nothing to write, and the
      // canvas shows it as code with no preview. The chat makes those files in the app's own text form instead.
      const office = plan.files.find((f) => OFFICE_FILE.test(f.name));
      if (office) {
        planning.status = "done";
        yield idle();
        return passthrough(`${office.name} is an Office file, made by the chat and not by a file writer`);
      }
      // A model already said this request builds something: a planner reply in prose, with no Mode/File line,
      // is not a decision to answer it instead. Only an explicit `Mode: answer` is, and the person is told so.
      // When the model said the request needs SEVERAL files, a page would contradict it: use the word-based
      // multi-file plan when the request names a page, and otherwise leave the planner's answer alone.
      if (intent === "new" && plan.mode === "answer") {
        if (/^\s*(?:[-*•>]|\d+[.)])?\s*mode\s*:\s*answer\b/im.test(reply)) {
          yield { id: o.id, type: "notice", text: "The planner chose Mode: answer: this request is answered in the chat, not built into a file." };
        } else {
          const fallback = several === true ? parsePlan("", files.map((f) => f.title), request) : null;
          if (fallback?.mode === "build") {
            plan = fallback;
            console.log(`[build] ${o.id}: the planner wrote no file plan for a confirmed multi-file build; using the request's own files`);
          } else if (several !== true) {
            const named = (GAME_WORDS.test(request) || ARCADE_WORDS.test(request)) && !skeletonFor(request) ? gameFileName(request) : "index.html";
            plan = { mode: "build", design: "", files: [{ name: named, action: "new", job: "the whole program in this one file: page, styling and working behaviour" }], read: [] };
            console.log(`[build] ${o.id}: the planner wrote no file plan for a confirmed build; building ${named} as one page`);
          }
        }
      }
      planning.status = "done";
      planning.sec = Math.round((Date.now() - planStart) / 100) / 10;
      planning.note = plan.mode === "build" ? plural(plan.files.length, "file") : "no file to change";
    } catch (e) {
      if (o.signal?.aborted) throw e;
      yield idle();
      return passthrough(`the planner could not be asked (${(e as Error).message})`);
    }
  }

  // A request to change what exists is a build, whatever the planner thought: in a chat the model only sees one line per file, so
  // edit blocks it wrote there could never match the file (the cause of "1 change did not match the file").
  if (plan.mode === "answer" && files.length && change && !plan.read.length) {
    try {
      const reply = await collect(o.stream, `${o.id}:plan:again`, [
        { role: "system", content: PLANNER_INSTRUCTIONS },
        { role: "user", content: `${plannerPrompt(o.messages, files)}\n\nThe user is asking for a change to the files that exist. Reply with Mode: build and one File line (edit) for each file to change.` }
      ], add, o.signal, "plan");
      const again = parsePlan(reply, files.map((f) => f.title), request);
      if (again.mode === "build") plan = again;
    } catch (e) { if (o.signal?.aborted) throw e; }
    if (plan.mode === "answer") {
      const name = guessFile(files.map((f) => f.title), request);
      if (name) plan = { mode: "build", design: "", files: [{ name, action: "edit", job: clip(request.trim(), 200) }], read: [] };
    }
  }

  if (plan.mode === "answer") {
    yield idle();
    // the main session keeps talking, without the code; it gets the parts it was said to need. It is told it cannot change files
    // here: with one line per file in front of it, edit blocks would never match.
    const stubbed = stubHistory(o.messages);
    // with no file in the chat the model may still make one itself; with files, it only sees one line of each, so it must not write edit blocks
    const msgs = files.length ? withSystem(stubbed.map(withoutArtifactRules), "In this reply you only answer: do not write <edit> blocks or <artifact> tags. When the user wants the files changed, they ask and the change is made for them. To show an idea, use a short snippet in a code fence.") : stubbed;
    const room = Math.max(1500, Math.floor(o.maxChars / 3));
    // never leave the model without the code it is asked about ("I don't have access to your code"): the files the message names,
    // else the one the question is most likely about
    if (!plan.read.length && request.trim().length >= 12) {
      const named = files.filter((f) => request.toLowerCase().includes(f.title.toLowerCase())).map((f) => f.title);
      const pick = named.length ? named : [guessFile(files.map((f) => f.title), request)].filter((n): n is string => !!n);
      plan = { ...plan, read: pick.slice(0, 2).map((name) => ({ name, spots: [] })) };
    }
    const blocks = plan.read.map((r) => {
      const f = files.find((x) => x.title === r.name)!;
      if (f.content.length <= room) return artifactText(f);
      const ranges = resolveSpots(f.content, r.spots);
      return `<file name="${f.title}">\n${outlineText(f.title, f.content)}\n${excerpts(f.content, ranges.length ? ranges : [[1, 60]], room)}\n</file>`;
    });
    if (blocks.length) {
      const at = msgs.map((m) => m.role).lastIndexOf("user");
      const u = msgs[at];
      msgs[at] = { ...u, content: typeof u.content === "string" ? `${u.content}\n\nFiles you wrote earlier in this conversation (read-only, to answer from; the user did not paste them):\n${blocks.join("\n")}` : [...u.content, { type: "text" as const, text: `\n\nFiles you wrote earlier in this conversation (read-only, to answer from; the user did not paste them):\n${blocks.join("\n")}` }] };
    }
    return { handled: false, messages: msgs };
  }

  // ---- build
  const steps: BuildStep[] = [...plan.files].sort((a, b) => rank(a.name) - rank(b.name)).map((f) => ({ file: f.name, action: f.action, job: f.job, status: "waiting" as const }));
  const verify: BuildStage[] = [];
  const warnings = new Map<string, string>(); // file → what a change may have taken away and could not be put back
  let spec = "";
  const began = new WeakMap<BuildStage, number>();
  /** A stage starts: it shows at once, with a clock, in the card and in the live line. */
  const begin = (list: BuildStage[], id: string, label: string, note?: string, role?: WriterRole): BuildStage => {
    const st: BuildStage = { id, label, status: "running", note };
    const who = AGENTS[id];
    if (who) { st.agent = who.name; if (who.model) st.model = o.modelOf?.(id === "spec" ? "plan" : role); }
    st.at = Date.now();
    began.set(st, st.at);
    list.push(st);
    return st;
  };
  const end = (st: BuildStage, status: BuildStage["status"], note?: string) => {
    st.status = status;
    if (note !== undefined) st.note = note;
    st.sec = Math.round((Date.now() - (began.get(st) ?? Date.now())) / 100) / 10;
  };
  /** A line in the log of a stage, kept short enough to ride along with every update of the build. */
  const logTo = (st: BuildStage, text: string) => { const t = `[${(Math.round((Date.now() - (began.get(st) ?? Date.now())) / 100) / 10).toFixed(1)}s] ${text}`; st.log = ((st.log ? `${st.log}\n` : "") + t).slice(-14000); };
  const stagesOf = (s: BuildStep) => (s.stages ??= []);
  const phaseOf = (): string => {
    const after = verify.find((s) => s.status === "running");
    if (after) return `${after.label}${after.note ? ` · ${after.note.replace(/…$/, "")}` : ""}…`;
    const cur = steps.find((s) => s.status === "running");
    if (!cur) return "";
    const st = cur.stages?.find((x) => x.status === "running");
    return `${cur.action === "edit" ? "Modifying" : "Writing"} ${cur.file} · ${st ? `${st.label}${st.note ? `: ${st.note.replace(/…$/, "")}` : ""}` : (cur.note ?? "").replace(/…$/, "")}…`;
  };
  const copy = (xs?: BuildStage[]) => xs?.map((x) => ({ ...x }));
  const run = (status: BuildRun["status"]): ChatEvent => {
    // the build's token total is the servers' verified usage when EVERY finished call reported it; otherwise the upper of that sum and a character-based estimate, marked as estimated
    const streamChars = doneChars + curChars;
    const verifiedOnly = estimatedCalls === 0 && verifiedCalls > 0;
    const tokens = verifiedOnly ? total.tokens : Math.max(total.tokens, Math.round(streamChars / 3.6));
    return { id: o.id, type: "build", build: { status, request: clip(request, 3000), calls: pendingCalls.length ? pendingCalls.splice(0) : undefined, steps: steps.map((s) => ({ ...s, stages: copy(s.stages) })), phase: status === "running" ? phaseOf() : undefined, spec: spec || undefined, live: status === "running" && live ? live : undefined, tokens: tokens || undefined, tokensEstimated: verifiedOnly ? undefined : true, lines: doneLines + curLines || undefined, art: status === "running" && artDraft ? artDraft.slice(0, 9000) : undefined, unit: status === "running" && activeUnit ? { ...activeUnit } : undefined, start: startStages.length ? copy(startStages) : undefined, verify: verify.length ? copy(verify) : undefined } };
  };
  // No content score here: this builder makes programs (games, tools, apps), whose quality is whether they WORK — the test run and
  // its gates judge that. The page rubric (src/core/fileQuality.ts) measures what a page SAYS, and would mark a working game as
  // "says almost nothing"; it scores the website templates, whose content is the point.
  const ordered = steps.map((s) => plan.files.find((f) => f.name === s.file)!);
  let text = "";
  const say = (s: string): ChatEvent => { text += s; return { id: o.id, type: "answer", text: s }; };
  const current = new Map(files.map((f) => [f.title.toLowerCase(), f]));
  const touched: FileLike[] = [];
  const room = Math.max(1500, Math.floor(o.maxChars / 3));
  const focusFrom = o.focusFrom ?? FOCUS_FROM;
  yield run("running");

  const headOf = (name: string) => { const k = kindOfFile(name); return `<artifact type="${k.kind}"${k.kind === "code" ? ` language="${k.language}"` : ""} title="${name.replace(/"/g, "'")}">\n`; };
  /** What a stage of a page of blocks is called: what it makes, never the file's name. */
  const stageName = (raw: string) => { const own = raw.replace(/_+/g, " "); return stageLabel(own); };
  const stageLabel = (own: string) => own === "Look" ? "Choosing the look" : own === "Outline" ? "Planning the sections" : own === "Requirements" ? "Listing what is asked" : own === "Structure" ? "Planning the parts" : own === "Style" ? "Choosing the look" : own === "Conventions" ? "Fixing what the numbers mean" : own === "Wiring" ? "Wiring the units together" : own === "Wiring (review)" ? "Checking the wiring" : own === "Shared" ? "Deciding what is written once" : own === "Screen" ? "Listing what is shown" : own === "Actions" ? "Listing what happens" : own === "Calculations" ? "Listing the calculations" : own === "Scenarios" ? "Writing the tests" : own === "Plan" ? "Planning the units" : /^Plan \((gaps|R\d+)\)$/.test(own) ? "Planning what is missing" : /^Units?: /.test(own) ? `Writing ${own.replace(/^Units?: /, "")}` : own.startsWith("Section: ") ? `Writing the ${own.slice(9).toLowerCase()} section` : own.startsWith("Drawing ") ? own.replace(/^Drawing (the )?/, "Drawing the ") : own;
  /** A whole file written by a session, shown as it comes: the file's panel fills while the session works. Returns the raw reply. */
  async function* writeLive(sid: string, msgs: ChatMessage[], role: WriterRole | undefined, before: string, head: string): AsyncGenerator<ChatEvent, string> {
    let raw = "";
    let last = 0;
    const began = Date.now();
    let stats: ChatStats | null = null;
    let failure = "";
    try {
      for await (const ev of o.stream(sid, msgs, true, role)) {
        if (ev.type === "done") { add(ev.stats); stats = ev.stats; }
        if (ev.type !== "answer" && ev.type !== "retract") continue;
        raw = withAnswer(raw, ev);
        counting(raw);
        if (Date.now() - last < 150) continue; // often, so the panel gets small steady pieces to smooth, not bursts of lines
        last = Date.now();
        const partial = cleanFile(raw, false);
        if (partial.trim()) { text = before + head + partial; yield { id: o.id, type: "replace", text }; }
      }
    } catch (e) {
      if (o.signal?.aborted) throw e;
      failure = (e as Error).message;
      throw e;
    }
    finally { counted(); recordCall(sid, msgs, raw, "", began, stats, role, failure || undefined); }
    aborted();
    return raw;
  }

  // A change is judged against the page as it was: what its keys and buttons did before is what they must still do after.
  const originals = new Map(files.map((f) => [f.title.toLowerCase(), f]));
  let baseline: { plan: ProbePlan; effects: Record<string, boolean> } | undefined;
  const basePage = o.check && ordered.some((f) => f.action === "edit") ? (files.find((f) => f.kind === "html" && ordered.some((p) => p.name.toLowerCase() === f.title.toLowerCase())) ?? files.find((f) => f.kind === "html" && linkedFiles(f.content).some((n) => ordered.some((p) => p.name.toLowerCase() === n))) ?? files.find((f) => f.kind === "html")) : undefined;
  if (o.check && basePage) {
    const st = begin(verify, "baseline", "Page before the change", `trying the keys and buttons of ${basePage.title}`);
    yield run("running");
    try {
      baseline = (await o.check(basePage, files)).probe;
      const acting = baseline ? Object.values(baseline.effects).filter(Boolean).length : 0;
      end(st, baseline ? "done" : "skipped", baseline ? `${plural(acting, "control")} changed the page` : "could not be tried");
    } catch (e) { if (o.signal?.aborted) throw e; end(st, "skipped", "could not be tried"); }
    yield run("running");
  }

  /**
   * A session whose work is seen while it happens: the stage note says what it is doing and how far it is (thinking for so many
   * seconds, so many lines written), refreshed every second, so a slow model never looks stuck.
   */
  async function* shown(sid: string, msgs: ChatMessage[], role: WriterRole | undefined, st: BuildStage, base: string, schema?: object): AsyncGenerator<ChatEvent, string> {
    let reply = "", thought = 0, last = 0, think = "";
    const t0 = Date.now();
    const skipAt = ctl().n;
    for await (const ev of o.stream(sid, msgs, true, role, schema)) {
      if (ctl().n > skipAt) break;
      if (ev.type === "done") add(ev.stats);
      if (ev.type === "thinking") { thought += ev.text.length; think += ev.text; }
      reply = withAnswer(reply, ev);
      counting(reply, think);
      if (Date.now() - last > 400) {
        last = Date.now();
        live = liveOf(reply, think);
        const secs = Math.round((Date.now() - t0) / 1000);
        st.note = reply ? `${base} · ${plural(reply.split("\n").length, "line")} so far` : thought ? `${base} · thinking, ${secs}s` : `${base} · waiting for the model, ${secs}s`;
        yield run("running");
      }
    }
    live = "";
    counted();
    aborted();
    return reply;
  }

  /** The shape of a line with its numbers taken out: `const lives3 = lives2;` and `const lives4 = lives3;` are the same line. */
  const shape = (l: string) => l.trim().replace(/\d+/g, "#");
  /** A session that only repeats itself: a long stretch of one pattern, or many lines that are the same few lines with other numbers (a 4B writes `const x2 = x1; const x3 = x2;` until its limit). */
  const runaway = (t: string) => {
    if (t.length < 1500) return false;
    if ((/(.{2,100}?)\1+$/s.exec(t.slice(-1500))?.[0].length ?? 0) >= 1200) return true;
    const rows = t.split("\n").map((l) => l.trim()).filter((l) => l.length > 12).slice(-40);
    return rows.length >= 40 && new Set(rows.map(shape)).size <= 8;
  };
  /** What a runaway session wrote, up to where one line shape came back for the fifth time: the rest is the loop. */
  const trimRunaway = (t: string) => {
    // counted only inside the looping tail (the last 40 long lines runaway() judged): a drawing that
    // repeats `ctx.fillRect(x+10, y, 8, 8);` five times on purpose before the loop is not cut there
    const lines = t.split("\n");
    const starts: number[] = [];
    let pos = 0;
    for (const l of lines) { starts.push(pos); pos += l.length + 1; }
    const long = lines.map((l, i) => ({ l, i })).filter((x) => x.l.trim().length > 12);
    const from = long.length > 40 ? long[long.length - 40].i : 0;
    const seen = new Map<string, number>();
    for (let i = from; i < lines.length; i++) {
      const k = shape(lines[i]);
      if (k.length > 12) { const n = (seen.get(k) ?? 0) + 1; seen.set(k, n); if (n >= 5) return t.slice(0, starts[i]).trimEnd(); }
    }
    return t;
  };
  /** A planning question is answered in short lines; a long reply with none of them is an essay that only costs minutes. The length itself is bounded by outputCap on the line above. */
  const essay = (sid: string, t: string) => /:(Structure|Style|Conventions|Wiring( \(review\))?|Shared|Screen|Actions|Calculations|Scenarios):\d+$/.test(sid) && t.length > 2500 && !/^[^\n|]{3,80}\|[^\n|]+\|/m.test(t);
  /** Any other helper session: its words scroll in the strip while it works, whatever it writes. */
  async function* helper(sid: string, msgs: ChatMessage[], role?: WriterRole, schema?: object, onText?: (text: string) => void): AsyncGenerator<ChatEvent, string> {
    let reply = "", last = 0, think = "", judgedAt = 0;
    const skipAt = ctl().n, began = Date.now();
    let stats: ChatStats | null = null, failure = "";
    try {
      for await (const ev of o.stream(sid, msgs, true, role, schema)) {
        if (ev.type === "done") { add(ev.stats); stats = ev.stats; }
        if (ev.type === "thinking") think += ev.text;
        reply = withAnswer(reply, ev);
        counting(reply, think);
        onText?.(reply);
        if (sid.includes(":Drawing ")) artDraft = reply.slice(Math.max(0, reply.lastIndexOf("<svg")));
        if (Date.now() - last > 400) { last = Date.now(); live = liveOf(reply, think); yield run("running"); }
        // a short piece of a page of blocks that runs away (the same row again and again, or far too long) is cut off here: what came is mended and the build goes on
        // the loop test is a backtracking pattern over 1500 characters: judged once per 200 new characters, not on every piece
        const loops = reply.length - judgedAt >= 200 && (judgedAt = reply.length, runaway(reply));
        if (sid.includes(":x:") && (loops || think.length > 8000 || reply.length > outputCap(sid, userOf(msgs)) || essay(sid, reply))) { if (/:Units?: /.test(sid) && loops) reply = trimRunaway(reply); break; }
        if (ctl().n > skipAt) break;
      }
    } catch (e) { failure = (e as Error).message; throw e; }
    finally { live = ""; artDraft = ""; counted(); recordCall(sid, msgs, reply, think, began, stats, role, failure || undefined); }
    aborted();
    return reply;
  }

  /** A session of the construction engine: when it writes a unit, the unit's code is shown in the panel while it comes. */
  async function* unitAsk(sid: string, msgs: ChatMessage[], role: WriterRole | undefined, schema: object | undefined, label: string, onText?: (text: string) => void): AsyncGenerator<ChatEvent, string> {
    const name = /^Units?: ([^\s(,]+)/.exec(label)?.[1];
    try {
      return yield* helper(sid, msgs, role, schema, (t) => {
        if (name) activeUnit = { name, label: label.replace(/^Units?: /, ""), code: t.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, "").replace(/^\s*```\w*\n?/, "").replace(/\n?```[\s\S]*$/, "").trim().slice(-12000) };
        onText?.(t);
      });
    } finally { activeUnit = null; }
  }

  /** A whole file written by a session, shown in its panel while it comes; the file goes back to what it was when the session ends. */
  async function* rewriteShown(file: FileLike, sid: string, msgs: ChatMessage[], role: WriterRole | undefined): AsyncGenerator<ChatEvent, string> {
    const at = artifactsIn(text).map((a) => a.title.toLowerCase()).lastIndexOf(file.title.toLowerCase());
    const m = at >= 0 ? [...text.matchAll(/<artifact(?:\s[^>]*)?>[\s\S]*?<\/artifact>/g)][at] : undefined;
    if (!m || m.index === undefined) {
      let raw = "";
      for await (const ev of o.stream(sid, msgs, true, role)) { if (ev.type === "done") add(ev.stats); raw = withAnswer(raw, ev); counting(raw); }
      counted();
      aborted();
      return raw;
    }
    const keep = text;
    const reply = yield* writeLive(sid, msgs, role, text.slice(0, m.index), headOf(file.title));
    text = keep;
    yield { id: o.id, type: "replace", text };
    return reply;
  }

  /**
   * Mends a file from a list of problems. First the short way: edit blocks on the lines the problems name (a few seconds of
   * writing); only when those do not apply or make the file worse, the whole file again, shown while it is written.
   * Returns the new content, or null when nothing usable came back.
   */
  async function* mend(owner: FileLike, problems: string[], others: string, sid: string, st: BuildStage, base: string, role?: WriterRole): AsyncGenerator<ChatEvent, string | null> {
    const count = (content: string) => quickErrors({ title: owner.title, kind: owner.kind, language: owner.language, content }, [...current.values()].filter((f) => f.kind === "html").map((f) => f.content)).length;
    const lines = errorLines(problems);
    const whole = owner.content.length <= o.maxChars * 0.5;
    const pieces = whole ? artifactText(owner) : excerpts(owner.content, lines.length ? lines.map((l): Range => [Math.max(1, l - 15), l + 15]) : [[1, 80]], Math.max(1500, Math.floor(o.maxChars * 0.5)));
    const ask: ChatMessage[] = [{ role: "system", content: EDITOR_INSTRUCTIONS }, { role: "user", content: editorPrompt(request, owner, `fix these problems:\n${problems.map((p) => `- ${p}`).join("\n")}`, pieces, others) }];
    const reply = yield* shown(sid, ask, role, st, `${base} · writing the edit`);
    const done = applyEdits(owner.content, parseReply(reply).edits);
    if (done.applied && done.content !== owner.content && count(done.content) <= count(owner.content)) return done.content;
    st.note = `${base} · rewriting the whole file`;
    yield run("running");
    const full = yield* rewriteShown(owner, `${sid}:rewrite`, [{ role: "system", content: REPAIR_INSTRUCTIONS }, { role: "user", content: repairPrompt(request, owner, problems, others) }], role);
    const fixed = full ? rawFile(full, owner.language) : "";
    return fixed || null;
  }

  for (let i = 0; i < ordered.length; i++) {
    aborted();
    const file = ordered[i];
    const R = roleOfFile(file.name);
    const step = steps[i];
    step.status = "running";
    yield run("running");
    const resuming = !!resumeFile && file.name === resumeFile.title;
    const existing = resuming ? undefined : current.get(file.name.toLowerCase());
    let panelOpen = false;
    let editBefore: string | null = null; // the text before this file's panel was opened, to go back to it when the edit fails
    const known = (): FileLike[] => mergeFiles([...current.values()]);
    const contract = known().filter((f) => f.title !== file.name).map((f) => `${f.title}\n${interfaceOf(f)}`).join("\n\n");
    try {
      if (existing) {
        // the file being modified opens at once, as it is now: the reader sees which file, and its preview, before anything changes
        editBefore = text;
        const editing = begin(stagesOf(step), "edit", "Change", "reading the file and working out the change", R);
        editing.file = file.name;
        yield say(`${artifactText(existing)}\n`);
        step.note = "Reading the file and working out the change…";
        yield run("running");
        const head = headOf(file.name);
        const settlePanel = function* (content: string): Generator<ChatEvent> { text = editBefore! + artifactText({ ...existing, content }) + "\n"; yield { id: o.id, type: "replace", text }; };
        // 0. a request about one slide of a deck changes that slide and nothing else: only its text is shown to the model, and the edit
        // blocks are applied to that text alone, so no other slide can change and nothing else is written again
        let updated: FileLike | null = null;
        const slideNo = existing.kind === "pptx" ? slideNumberOf(`${request}\n${file.job}`) : null;
        const span = slideNo ? slideSpan(existing.content, slideNo) : null;
        if (span) {
          step.note = `Changing slide ${slideNo} only…`;
          yield run("running");
          const ask: ChatMessage[] = [{ role: "system", content: EDITOR_INSTRUCTIONS }, { role: "user", content: editorPrompt(request, existing, file.job, span.text.trim(), "") }];
          let reply = yield* helper(`${o.id}:slide:${i}`, ask, R);
          let done = applyEdits(span.text, parseReply(reply).edits);
          if (!done.applied) {
            reply = yield* helper(`${o.id}:slide:${i}:retry`, [...ask, { role: "assistant", content: reply }, { role: "user", content: RETRY_NOTE }], R);
            done = applyEdits(span.text, parseReply(reply).edits);
          }
          if (done.applied && done.content !== span.text) { updated = { ...existing, content: span.before + done.content + span.after }; step.note = `Changed slide ${slideNo} only.`; }
        }
        // 1. targeted edit blocks on the lines concerned
        let editBroke = false;
        const small = existing.content.length < focusFrom;
        // Rewriting a file costs every line again (minutes, at the speed of these models), so a change is made with edit blocks
        // first: a few lines, matched forgivingly, and refused if they break the file. Only a very short file, which a small model
        // copies more reliably than it matches lines, is rewritten first; a failed edit falls back to a rewrite.
        const tiny = existing.content.length < TINY_FILE;
        // a page of blocks is changed part by part: a first pass finds the parts, each goes alone to the model, the new text is spliced in
        // place, the whole page is checked again and a change that cannot be made soundly is refused: the page is never broken
        const blocksPage = existing.kind === "html" && usesBlocks(existing.content);
        // a program the construction engine made is changed by the engine: which units differ, which are new, each rewritten alone and checked
        if (!updated && existing.kind === "html" && /<!--\s*x-construct\s/.test(existing.content)) {
          step.note = "Working out which units change…";
          yield run("running");
          let changeStage: BuildStage | null = null, changeKey = "";
          const gen = buildProgram(request, { resume: existing.content, change: request, room: o.maxChars, aborted: () => !!o.signal?.aborted, ask: (sid: string, msgs2: ChatMessage[], _label: string, schema?: object, onText?: (text: string) => void) => unitAsk(`${o.id}:xe:${i}:x:${sid}`, msgs2, R, schema, _label, onText) });
          for (;;) {
            const r = await gen.next();
            if (r.done) {
              if (changeStage && changeStage.status === "running") end(changeStage, "done");
              if (r.value.html === existing.content) throw new Error(r.value.warnings[0] ?? "nothing changed");
              updated = { ...existing, content: r.value.html };
              step.note = r.value.warnings.length ? `Changed; ${r.value.warnings[0]}` : "Changed the units the request concerns";
              break;
            }
            const ev = r.value;
            if (ev.type === "relay") yield ev.value as ChatEvent;
            else if (ev.type === "note") {
              const key = ev.text.replace(/ \(again\)$/, "");
              if (/^(Change|Structure|Style|Conventions|Wiring( \(review\))?|Shared|Screen|Actions|Calculations|Plan( \((gaps|R\d+)\))?|Units?: [^()]+)$/.test(key) && key !== changeKey) {
                if (changeStage && changeStage.status === "running") end(changeStage, "done");
                changeKey = key;
                changeStage = begin(stagesOf(step), "edit", key.startsWith("Unit") ? `Changing ${key.replace(/^Units?: /, "")}` : key === "Change" ? "Working out the change" : "Planning what is missing", undefined, R);
                changeStage.file = file.name;
              }
              step.note = ev.text;
              logTo(changeStage ?? editing, ev.text);
              yield run("running");
            } else if (ev.type === "warn" || ev.type === "log") { logTo(changeStage ?? editing, ev.type === "warn" ? `warning: ${ev.text}` : ev.text); yield run("running"); }
          }
        }
        if (!updated && blocksPage) {
          step.note = "Working out which parts of the page change…";
          yield run("running");
          const said = takeParts(request); // the parts the person pointed at in the preview, numbered in the order chosen, and what they said
          let changeStage: BuildStage | null = null;
          const gen = editXPage(said.rest.trim() || request, existing.content, { room: o.maxChars, aborted: () => !!o.signal?.aborted, ask: (sid, msgs2) => helper(`${o.id}:xe:${i}:${sid}`, msgs2, R) }, { parts: said.parts });
          for (;;) {
            const r = await gen.next();
            if (r.done) {
              const res = r.value;
              if (changeStage && changeStage.status === "running") end(changeStage, "done");
              logTo(editing, `${res.calls} calls`);
              if (res.html === existing.content) throw new Error(res.refused[0] ?? res.warnings[0] ?? "nothing changed");
              updated = { ...existing, content: res.html };
              step.note = res.refused.length ? `Changed what could be changed safely; not applied: ${res.refused.join("; ")}` : `Changed ${res.changes.map((c) => c.replace(/^(?:changed|added to) /, "")).join("; ")}`;
              break;
            }
            const ev = r.value;
            if (ev.type === "relay") yield ev.value as ChatEvent;
            else if (ev.type === "step") {
              // a request with several changes is several steps, each its own stage that stands or falls alone
              if (ev.total > 1) {
                if (changeStage && changeStage.status === "running") end(changeStage, "done");
                changeStage = begin(stagesOf(step), "edit", `Change ${ev.n} of ${ev.total}`, ev.text, R);
                changeStage.file = file.name;
              }
              logTo(editing, `step ${ev.n}/${ev.total}: ${ev.text}`);
              yield run("running");
            } else if (ev.type !== "retract") {
              if (ev.type === "note") step.note = ev.text;
              if (ev.type === "warn" && changeStage && changeStage.status === "running" && /was not applied|no part of the page|no usable answer/.test(ev.text)) end(changeStage, "error", ev.text);
              logTo(editing, ev.type === "warn" ? `warning: ${ev.text}` : ev.text);
              yield run("running");
            }
          }
        }
        if (!updated && tiny && existing.content.length * 2 <= o.maxChars) {
          step.note = "Rewriting the file with the change…";
          yield run("running");
          const reply = yield* writeLive(`${o.id}:redo:${i}`, [
            { role: "system", content: `You rewrite one file with a change applied. Reply with the complete raw file and nothing else: no explanation, no code fence. Keep everything that is not part of the change exactly as it is, and never shorten the file or write '...' or 'rest of the code'. ${kindOfFile(file.name).language === "javascript" ? "It is a plain script: never write import or export. " : ""}${RULES}${docNote(file.name)}` },
            { role: "user", content: `The user asked:\n${clip(request.trim(), 1200)}\n\n${contract ? `The other files of the project (keep the names consistent):\n${contract}\n\n` : ""}Change to make in ${file.name}: ${file.job}\n\nThe file ${file.name}:\n${existing.content}` }
          ], R, editBefore, head);
          const full = cleanFile(reply, true);
          if (rewriteIsSound(existing.content, full)) { updated = { ...existing, content: full }; step.note = "Rewrote the file with the change."; }
          else yield* settlePanel(existing.content); // the rewrite lost lines: the panel goes back to the file as it is
        }
        let pieces = "";
        if (updated) { /* the rewrite did it */ }
        else if (small) pieces = existing.content.length <= o.maxChars ? artifactText(existing) : "";
        else {
          const where = yield* helper(`${o.id}:where:${i}`, [
            { role: "system", content: LOCATOR_INSTRUCTIONS },
            { role: "user", content: `Change to make in ${file.name}: ${file.job}\n\nMap of the file:\n${outlineText(existing.title, existing.content)}` }
          ], R);
          const wanted = (/^\s*where:\s*(.+)$/im.exec(where)?.[1] ?? "").split(/[,;]/).map((x) => x.trim()).filter(Boolean);
          let ranges: Range[] = resolveSpots(existing.content, wanted).slice(0, 6);
          if (!ranges.length) ranges = resolveSpots(existing.content, file.job.split(/\W+/).filter((w) => w.length > 3)).slice(0, 4);
          pieces = excerpts(existing.content, ranges.length ? ranges : [[1, 80]], Math.max(2000, Math.floor(o.maxChars / 2)));
        }
        if (!updated && pieces) {
          step.note = "Writing the edit…";
          yield run("running");
          const ask: ChatMessage[] = [{ role: "system", content: EDITOR_INSTRUCTIONS + docNote(file.name) }, { role: "user", content: editorPrompt(request, existing, file.job, pieces, contract) }];
          let reply = yield* helper(`${o.id}:edit:${i}`, ask, R);
          let done = applyEdits(existing.content, parseReply(reply).edits);
          if (!done.applied) {
            // 2. the old lines were copied slightly wrong: say so once
            reply = yield* helper(`${o.id}:edit:${i}:retry`, [...ask, { role: "assistant", content: reply }, { role: "user", content: RETRY_NOTE }], R);
            done = applyEdits(existing.content, parseReply(reply).edits);
          }
          if (done.applied && done.content !== existing.content) {
            // an edit that makes the file worse than it was is no edit: the rewrite below does it instead
            const probe = (content: string) => quickErrors({ title: file.name, kind: existing.kind, language: existing.language, content }, known().filter((f) => f.kind === "html").map((f) => f.content)).length;
            if (probe(done.content) > probe(existing.content)) { step.note = "The edit broke the file, rewriting it instead…"; editBroke = true; }
            else updated = { ...existing, content: done.content };
          }
        }
        // 3. nothing matched: the whole file, written again by a session of its own
        if (!updated) {
          step.note = editBroke ? "The edit broke the file, rewriting it instead…" : "Targeted edit did not match, rewriting the whole file…";
          yield run("running");
          if (existing.content.length > o.maxChars) {
            // too long for the window: only the lines concerned are written again, and put back in the file
            const all = existing.content.split("\n");
            const spot = resolveSpots(existing.content, file.job.split(/\W+/).filter((w) => w.length > 3))[0] ?? [1, 60];
            const a = Math.max(1, spot[0] - 12);
            let b = Math.min(all.length, spot[1] + 12);
            const room = Math.max(1200, Math.floor(o.maxChars * 0.35));
            while (b > a && all.slice(a - 1, b).join("\n").length > room) b--;
            const old = all.slice(a - 1, b);
            step.note = `Rewriting lines ${a}-${b}…`;
            yield run("running");
            const piece = cleanFile(yield* helper(`${o.id}:span:${i}`, [
              { role: "system", content: `You rewrite part of one file with a change applied. You get lines ${a} to ${b}. Reply with the complete replacement of exactly those lines, raw: no explanation, no code fence, no line numbers. Keep everything the change does not touch exactly as it is, and never shorten it or write '...'. ${RULES}` },
              { role: "user", content: `The user asked:\n${clip(request.trim(), 1200)}\n\n${contract ? `The other files of the project (keep the names consistent):\n${contract}\n\n` : ""}Change to make in ${file.name}: ${file.job}\n\nLines ${a}-${b} of ${file.name}:\n${old.join("\n")}` }
            ], R), true);
            const next = [...all.slice(0, a - 1), ...piece.split("\n"), ...all.slice(b)].join("\n");
            const errs = (content: string) => quickErrors({ title: file.name, kind: existing.kind, language: existing.language, content }, known().filter((f) => f.kind === "html").map((f) => f.content)).length;
            const size = piece.length / Math.max(1, old.join("\n").length);
            if (!piece.trim() || size < 0.5 || size > 3 || errs(next) > errs(existing.content)) throw new Error("the targeted edit did not match and the lines rewritten did not fit the file");
            updated = { ...existing, content: next };
            step.note = `Rewrote lines ${a}-${b} (the targeted edit did not match).`;
          } else {
          const reply = yield* writeLive(`${o.id}:redo:${i}`, [
            { role: "system", content: `You rewrite one file with a change applied. Reply with the complete raw file and nothing else: no explanation, no code fence. Keep everything that is not part of the change exactly as it is. ${RULES}${docNote(file.name)}` },
            { role: "user", content: `Change to make in ${file.name}: ${file.job}\n\nThe file:\n${existing.content}` }
          ], R, editBefore, head);
          const full = cleanFile(reply, true);
          if (!full.trim()) throw new Error("no file came back");
          updated = { ...existing, content: full };
          step.note = "Rewrote the whole file (the targeted edit did not match).";
          }
        }
        // what worked before must still be there: a change that took the controls away is put back, once, by a session that sees what was lost
        const lost = lostSurface(existing, updated, request);
        if (lost.names.length) {
          const keep = begin(stagesOf(step), "fix", "Keep what worked", `the change removed ${lost.names.slice(0, 3).join(", ")}`, R);
          keep.file = file.name;
          yield run("running");
          const old = excerpts(existing.content, (lost.lines.length ? lost.lines : [1]).map((l): Range => [Math.max(1, l - 1), l + 14]), Math.max(1200, Math.floor(o.maxChars * 0.3)));
          const reply = yield* shown(`${o.id}:fix:keep:${i}`, [
            { role: "system", content: REPAIR_INSTRUCTIONS },
            { role: "user", content: `The user asked:\n${clip(request.trim(), 1200)}\n\nThe change was made to ${file.name}, but it took away parts that worked before: ${lost.names.join(", ")}.\nThey must be back, exactly as they were, with the requested change kept.\n\nThose parts as they were before the change:\n${old}\n\nThe file ${file.name} now:\n${updated.content}\n\nSend the complete corrected ${file.name} now.` }
          ], R, keep, "putting back what was removed");
          const restored = reply ? rawFile(reply, existing.language) : "";
          const after = restored && rewriteIsSound(updated.content, restored) ? { ...updated, content: restored } : null;
          const still = after ? lostSurface(existing, after, request).names : lost.names;
          if (after && still.length < lost.names.length) updated = after;
          if (still.length) { end(keep, "error", `still missing: ${still.slice(0, 3).join(", ")}`); warnings.set(file.name, still.slice(0, 3).join(", ")); }
          else end(keep, "done", "everything that worked is back");
          yield run("running");
        }
        const diff = diffText(existing.content, updated.content);
        if (!diff) throw new Error("nothing changed");
        step.diff = diff;
        step.note = step.note && /^(Rewr|Changed)/.test(step.note) ? step.note : "Changed only the lines concerned.";
        current.set(file.name.toLowerCase(), updated);
        touched.push(updated);
        yield* settlePanel(updated.content); // the panel and its preview now show the new version
        editBefore = null;
        end(editing, "done", step.note);
      } else {
        const kind = kindOfFile(file.name);
        const head = headOf(file.name);
        const done = [...current.values()].filter((f) => f.title !== file.name);
        const share = Math.max(600, Math.floor(o.maxChars * 0.3));
        // The file is written whole, by one session that sees the request, the design and what the other files define. A file
        // too long for the window is continued by that same session (it picks up where it stopped, seeing what it wrote), so a
        // file never ends up as pieces written apart. The file's panel opens now: the reader watches it fill.
        panelOpen = true;
        yield say(head);
        // an arcade game starts from a tested page made with the game engine (about forty lines of things and rules, no loop to write): the
        // model adapts what it can read, in the usual way, and the reader watches the file fill in the panel
        // Every program goes through the construction engine, whatever its size: requirements, a plan, units written and checked one by one. A short request is
        // not a reason for a lighter way (that gave poor games). Only what the person says outright (the code itself, the game engine by name) decides otherwise.
        const way = !resuming && kind.kind === "html" && ordered.length === 1 ? explicitWay(request) : null;
        const complex = !resuming && kind.kind === "html" && ordered.length === 1 && !way;
        const isBlocks = resuming || complex;
        const engineExamples = way?.way === "engine" ? engineExamplesFor(request, Math.floor(o.maxChars * 0.4)) : "";
        // a starting point that was tested, when the request is one of the usual programs and the page is the whole program
        const whole = null; // no ready-made starting page: the program is built, not adapted from a template
        let skeleton: Skeleton | null = whole ? skeletonFile(whole, file, ordered) : null;
        if (skeleton) {
          const st = begin(stagesOf(step), "skeleton", "Starting point");
          if (skeleton.html.length > o.maxChars * 0.45) { end(st, "skipped", `${skeleton.name} is too big for this model's window`); skeleton = null; }
          else end(st, "done", `a tested ${skeleton.name} to adapt`);
          st.sec = undefined;
          yield run("running");
        }
        // the rules first, for a program with no starting point: a short list the writer is held to
        // no rules to write first for a game: a small model takes half a minute to write them and the game does not need them (the examples of the engine, the blocks and the skeletons already carry the form)
        const isGame = GAME_WORDS.test(request) || ARCADE_WORDS.test(request) || WORLD_WORDS.test(request);
        const program = !isBlocks && !engineExamples && !isGame && (kind.kind === "html" || /^(javascript|js)$/i.test(kind.language)) && (GAME_OR_TOOL.test(request) || BEHAVIOUR_WORDS.test(`${request} ${file.job}`));
        if (!skeleton && program) {
          const st = begin(stagesOf(step), "spec", "Rules", "writing the rules of the program before the code", "plan");
          yield run("running");
          let reply = "";
          try { reply = yield* shown(`${o.id}:spec:${i}`, [{ role: "system", content: SPEC_INSTRUCTIONS }, { role: "user", content: specPrompt(request, file) }], "plan", st, "writing the rules"); } catch (e) { if (o.signal?.aborted) throw e; live = ""; }
          const rules = cleanSpec(reply);
          if (rules) { spec = rules; end(st, "done", `${rules.split("\n").length} rules`); } else end(st, "skipped", "no rules came back");
          yield run("running");
        }
        const writing = begin(stagesOf(step), "write", "Write", isBlocks ? "the program, built in checked steps" : "the whole file, in one go", R);
        step.note = "Writing…";
        yield run("running");
        let blocksPage: string | null = null;
        let sub: BuildStage | null = null;
        let subKey = "";
        let curSection = "\u0000";
        if (isBlocks) {
          stagesOf(step).pop(); // the single "Write" stage gives way to one stage per phase
          // the page is written in short sessions that each see the outline, the names defined so far and their own part, never the whole page
          const blocksRequest = resuming && readBuild(resumeFile!.content) ? readBuild(resumeFile!.content)!.request : request;
          // a request that is one of the kinds with a working template starts from it and becomes a change to it; "from scratch" and every other request are built from nothing
          // the build is already sanctioned here, so a split vote is shape only: the chat model's yes stands (as the about vote maps it)
          const template = !resuming && !explicitWay(request) ? await pickTemplate(async (q, l) => { const v = await askEither(q, l); return v === "offer" ? true : v; }) : null;
          if (template) logTo(writing, `starting from the ${template.label} template`);
          const host = { resume: resuming ? resumeFile!.content : template ? templatePage(template) : undefined, change: template ? request : undefined, template: template?.label, room: o.maxChars, aborted: () => !!o.signal?.aborted, control: () => { const c = ctl(); if (c.n > seenCtl) { seenCtl = c.n; return c.action; } return undefined; }, ask: (sid: string, msgs2: ChatMessage[], _label: string, schema?: object, onText?: (text: string) => void) => unitAsk(`${o.id}:x:${i}:${sid}`, msgs2, R, schema, _label, onText) };
          // the general engine builds any program; the old block sessions stay only to take up a page they began
          const gen = (resuming && readBuild(resumeFile!.content) ? buildXPage : buildProgram)(blocksRequest, host);
          for (;;) {
            const r = await gen.next();
            if (r.done) { blocksPage = r.value.html; logTo(writing, `${r.value.calls} calls, ${r.value.outline?.sections.length ?? 0} sections`); break; }
            const ev = r.value;
            if (ev.type === "relay") yield ev.value as ChatEvent;
            else if (ev.type === "chunk") yield say(ev.text);
            else if (ev.type === "retract") { text = text.slice(0, Math.max(0, text.length - ev.chars)); yield { id: o.id, type: "retract", keep: text.length }; }
            else {
              logTo(sub ?? writing, ev.type === "warn" ? `warning: ${ev.text}` : ev.text);
              if (ev.type === "note") {
                // every phase of the page is a stage of its own, so the person sees them one after the other
                const t = ev.text.replace(/ \(again\)$/, "");
                const own = /^(Look|Outline|Requirements|Scenarios|Structure|Style|Conventions|Wiring( \(review\))?|Shared|Screen|Actions|Calculations|Plan( \((gaps|R\d+)\))?|Assembling the page)$|^Units?: [^()]+$/.test(t) ? t : /^Does "/.test(t) ? "Checking the blocks" : /^(Drawing |Section: )/.test(t) ? t : null;
                if (own && (!sub || subKey !== own)) {
                  if (sub) end(sub, "done");
                  if (own.startsWith("Section: ")) curSection = own.slice(9);
                  sub = begin(stagesOf(step), "write", stageName(own), undefined, R);
                  subKey = own;
                } else if (sub && !/^\d+ sections$|^declared /.test(t)) sub.note = clip(t.replace(new RegExp(`^${curSection.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: `), ""), 80);
                writing.note = ev.text;
              }
              yield run("running");
            }
          }
          if (sub) end(sub, "done");
        }
        let raw = "";
        let sent = 0;
        if (blocksPage !== null) { raw = blocksPage; sent = blocksPage.length; }
        else {
        const msgs: ChatMessage[] = [{ role: "system", content: writerInstructions(file, ordered, { skeleton: !!skeleton, spec: !!spec, engine: !!engineExamples }) }, { role: "user", content: writerPrompt(request, ordered, file, done, room, plan.design, { spec, skeleton: skeleton ?? undefined, example: engineExamples }) }];
        const skipAt = ctl().n;
        const began = Date.now();
        let stats: ChatStats | null = null;
        let failure = "";
        const chaptersSeen = new Set<string>();
        let chapter: BuildStage | null = null, chapterFrom = 0, chapterNote = 0;
        try {
        for await (const ev of o.stream(`${o.id}:write:${i}`, msgs, true, R)) {
          if (ctl().n > skipAt) break;
          if (ev.type === "done") { add(ev.stats); stats = ev.stats; }
          if (ev.type === "notice" && /continued/i.test(ev.text)) {
            // the file is longer than the model's window: the same session carries on from where it stopped
            writing.note = `longer than the model's window, so it carries on by itself (${ev.text.match(/\((\d+)\)/)?.[1] ?? "1"})`;
            yield run("running");
          }
          if (ev.type !== "answer" && ev.type !== "retract") continue;
          raw = withAnswer(raw, ev);
          counting(raw);
          const clean = cleanFile(raw, false);
          if (ev.type === "retract" && clean.length < sent) {
            // the model looped: what was shown of the loop is taken back out of the chat
            text = text.slice(0, text.length - (sent - clean.length));
            sent = clean.length;
            yield { id: o.id, type: "retract", keep: text.length };
          }
          if (clean.length > sent) { yield say(clean.slice(sent)); sent = clean.length; }
          // the chapters of the program as they come (the screen, the settings, the player, the controls, the loop...), read from the text itself
          if (kind.kind === "html" && !isBlocks) {
            const lines = lineCount(clean);
            const fresh = newChapters(clean, chaptersSeen);
            if (fresh.length) {
              if (!chapter) stagesOf(step).splice(stagesOf(step).indexOf(writing), 1); // the single "Write" stage gives way to one stage per chapter
              for (const c of fresh) {
                chaptersSeen.add(c.id);
                if (chapter) end(chapter, "done", plural(Math.max(1, lines - chapterFrom), "line"));
                chapter = begin(stagesOf(step), "write", c.label, c.note, R);
                chapterFrom = lines;
              }
              chapterNote = Date.now();
              yield run("running");
            } else if (chapter && Date.now() - chapterNote > 700) {
              chapterNote = Date.now();
              chapter.note = `${plural(Math.max(1, lines - chapterFrom), "line")} so far`;
              yield run("running");
            }
          }
        }
        }
        catch (e) { if (o.signal?.aborted) throw e; failure = (e as Error).message; throw e; }
        finally { counted(); recordCall(`${o.id}:write:${i}`, msgs, raw, "", began, stats, R, failure || undefined); }
        if (chapter) end(chapter, "done", plural(Math.max(1, lineCount(cleanFile(raw, true)) - chapterFrom), "line"));
        }
        counted();
        aborted();
        let assembled = cleanFile(raw, true);
        if (!assembled.trim()) { yield say("\n</artifact>\n"); panelOpen = false; throw new Error("the model sent an empty file"); }
        end(writing, "done", plural(assembled.split("\n").length, "line"));
        if (assembled.length > sent) yield say(assembled.slice(sent));
        if (!assembled.endsWith("\n")) yield say("\n");
        if (kind.kind === "html") {
          const closed = closeHtml(assembled);
          if (closed.length > assembled.length + 1) yield say(closed.slice(assembled.replace(/\s+$/, "").length).replace(/^\n/, ""));
          assembled = closed;
        }
        yield say("</artifact>\n");
        panelOpen = false;
        // The file is looked at the moment it is written, before the next one is started on top of it: a script that does
        // not parse or a stylesheet with a stray brace is mended now, by a session that sees only that file and its error.
        let finished = withoutPointers(assembled);
        // the page must load the stylesheet and the script written for it, whatever the model wrote in its tags
        if (kind.kind === "html") {
          const names = (re: RegExp) => ordered.map((f) => f.name).filter((n) => re.test(n));
          finished = wireHtml(finished, { css: names(/\.css$/i), js: names(/\.m?js$/i) });
        }
        if (kind.kind === "code" && /^(javascript|js)$/i.test(kind.language)) finished = plainScript(finished);
        const checking = begin(stagesOf(step), "check", "Check", "does it parse, and do its files fit together");
        yield run("running");
        const problemsOf = () => quickErrors({ title: file.name, kind: kind.kind, language: kind.language, content: finished }, [...current.values()].filter((f) => f.kind === "html").map((f) => f.content));
        let mended = 0;
        for (let attempt = 0; attempt < 2; attempt++) {
          const errs = problemsOf();
          if (!errs.length) break;
          step.note = `Mending ${plural(errs.length, "problem")} in ${file.name}…`;
          const fixing = begin(stagesOf(step), "fix", `Fix ${attempt + 1}`, `${plural(errs.length, "problem")}: ${clip(errs[0], 90)}`, R);
          fixing.file = file.name;
          yield run("running");
          const others = clip(done.map((f) => `${f.title}\n${interfaceOf(f)}`).join("\n\n"), share);
          let fixed = "";
          try { fixed = (yield* mend({ title: file.name, kind: kind.kind, language: kind.language, content: finished }, errs, others, `${o.id}:repair:${i}:${attempt}`, fixing, plural(errs.length, "problem"), R)) ?? ""; }
          catch (e) { if (o.signal?.aborted) throw e; }
          if (!rewriteIsSound(finished, fixed)) { end(fixing, "error", "the fix changed nothing"); break; }
          finished = fixed;
          mended++;
          end(fixing, "done", "applied");
        }
        const left = problemsOf();
        if (left.length) end(checking, "error", clip(left[0], 120)); else end(checking, "done", mended ? "fixed" : "no problem found");
        if (finished !== assembled && finished.trim() !== assembled.trim()) {
          const at = artifactsIn(text).map((a) => a.title.toLowerCase()).lastIndexOf(file.name.toLowerCase());
          if (at >= 0) { text = replaceArtifact(text, at, finished); yield { id: o.id, type: "replace", text }; }
          assembled = finished;
        }
        const written: FileLike = { title: file.name, kind: kind.kind, language: kind.language, content: assembled };
        current.set(file.name.toLowerCase(), written);
        touched.push(written);
        step.note = `${plural(assembled.split("\n").length, "line")} written.`;
      }
      step.status = "done";
    } catch (e) {
      if (o.signal?.aborted) throw e;
      if (panelOpen) yield say("\n</artifact>\n");
      if (editBefore !== null) { text = editBefore; yield { id: o.id, type: "replace", text }; }
      step.status = "error";
      step.note = `Failed: ${(e as Error).message}`;
      for (const st of step.stages ?? []) if (st.status === "running") end(st, "error", (e as Error).message);
    }
    yield run("running");
  }

  // ---- the test run: the page is run the way the preview runs it (keys pressed, buttons clicked), and what it shows is mended
  const pages = [...current.values()].filter((f) => f.kind === "html");
  const linkedTouched = (f: FileLike) => linkedFiles(f.content).some((n) => touched.some((t) => t.title.toLowerCase() === n));
  let unresolved: string[] = []; // what the last test run of the page still showed when the fixes were over
  let checkCouldNotRun: string | null = null; // a test run that never ran proves nothing: it holds the build back from a clean done
  const page = o.check ? (touched.find((f) => f.kind === "html") ?? pages.find(linkedTouched)) : undefined;
  if (o.check && page) {
    const MAX_FIXES = /<!--\s*x-construct\s/.test(page.content) ? 4 : 2;
    // what the page is seen to do (a canvas that never moves) is only a problem for a program that is meant to react
    // whether the program is meant to react is a question of meaning, so the small model is asked; a page with a script of its own is one when it cannot answer
    const scripted = /<script\b[^>]*>\s*\S/i.test(page.content) || linkedFiles(page.content).some((n) => /\.m?js$/i.test(n));
    const interactive = (o.askRouter ? await o.askRouter("Is it about a program that a person plays or uses by pressing keys or clicking buttons (a game, an app, a tool), or about something in such a program that does not work?").catch(() => null) : null) ?? scripted;
    let before: { file: FileLike; problems: number; stage: BuildStage } | null = null;
    let looked = false;
    for (let round = 0; round <= MAX_FIXES; round++) {
      aborted();
      const test = begin(verify, "run", round ? `Test run ${round + 1}` : "Test run", `loading ${page.title}, pressing its keys, clicking its buttons`);
      yield run("running");
      let report: Awaited<ReturnType<NonNullable<StepwiseOptions["check"]>>>;
      let mark: { scenarios?: Scenario[]; units?: Unit[]; skipped?: string[] } | null;
      let checked: typeof page.content;
      try {
        const now = current.get(page.title.toLowerCase()) ?? page;
        checked = now.content;
        mark = readMark(now.content, "x-construct") as { scenarios?: Scenario[]; units?: Unit[]; skipped?: string[] } | null;
        report = await o.check(now, [...current.values()], mark?.scenarios ?? []);
      }
      catch (e) { if (o.signal?.aborted) throw e; checkCouldNotRun = (e as Error).message; end(test, "skipped", `could not run the page: ${checkCouldNotRun}`); break; }
      test.shot = report.shot;
      const regress = lostEffects(baseline, report.probe, request).map((m) => `Regression: ${m}`);
      const scenes = report.scenarios ?? [];
      const problems = [...seenProblems(report, checked, mark?.units ?? null, mark?.skipped ?? [], interactive), ...regress];
      if (before && problems.length >= before.problems) {
        // the last fix made it worse: the file goes back to what it was
        current.set(before.file.title.toLowerCase(), before.file);
        const ti = touched.findIndex((f) => f.title === before!.file.title);
        if (ti >= 0) touched[ti] = before.file;
        const at = artifactsIn(text).map((a) => a.title.toLowerCase()).lastIndexOf(before.file.title.toLowerCase());
        if (at >= 0) { text = replaceArtifact(text, at, before.file.content); yield { id: o.id, type: "replace", text }; }
        end(before.stage, "error", "it did not help, so it was undone");
        end(test, "error", `${plural(problems.length, "problem")}: ${clip(problems[0], 110)}`);
        yield run("running");
        break;
      }
      // the page runs and reacts: a model that can see looks at it once, for what no test of the code shows (a board with no pieces)
      if (!problems.length && !looked && o.lookAt && report.shot) {
        looked = true;
        const look = begin(verify, "look", "Look at the screen", "a model that can see checks what the page shows");
        yield run("running");
        let said: string | null = null;
        try { said = await o.lookAt(report.shot, `${LOOK_INSTRUCTIONS}\n\n${lookPrompt(request)}`); }
        catch (e) { if (o.signal?.aborted) throw e; }
        const bad = said === null ? null : parseLook(said);
        // a game described with the engine or the blocks is checked from its description (gameFlaw, xFlaws) and by the run: a small model's remark on one frame
        // (a bird resting on the floor, a screen between two lives) is noted, never a reason to rewrite a game that plays
        const declared = /\bGame\.run\s*\(/.test(page.content) || usesBlocks(page.content);
        if (said === null) end(look, "skipped", "no model that can see images answered");
        else if (bad && declared) end(look, "done", `noted, not acted on: ${clip(bad, 100)}`);
        else if (bad) { problems.push(`Seen: ${bad}`); end(look, "error", clip(bad, 110)); }
        else end(look, "done", "it shows what was asked");
        yield run("running");
      }
      unresolved = problems;
      if (!problems.length) {
        // the note says only what the check saw: with no wired controls (nothing reacts to keys, clicks or ticks) that is said
        // plainly, and the build does not end as a clean done — nothing was seen to work. The status is the whole of this rule:
        // it is not handed to the mender as a fault, so a page that was never meant to react is not "fixed" into fake wiring.
        // A check that says nothing about wiring (the page never ran) is not the report saying 0: only an explicit 0 counts.
        const nothingWired = report.wired === 0 && !scenes.length;
        if (nothingWired) unresolved = ["nothing on the page is wired to keys, clicks or ticks, and the page has no scene of its own: nothing was seen to work"];
        end(test, "done", scenes.length
          ? `it loads, ${scenes.length === 1 ? "its scene holds" : `its ${scenes.length} scenes hold`}, no error`
          : nothingWired ? "it loads and runs with no error, but nothing on the page is wired to keys, clicks or ticks" : "it loads and runs with no error");
        break;
      }
      end(test, "error", `${plural(problems.length, "problem")}: ${clip(problems[0], 110)}`);
      yield run("running");
      if (round === MAX_FIXES) break;
      // the file that has to change: the one a message names, else the page
      const here = [...current.values()];
      const arts = [current.get(page.title.toLowerCase()) ?? page, ...here.filter((f) => f.title !== page.title)];
      const blamed = blame(arts, [{ errors: report.errors }]);
      const behaviour = problems.filter((p) => p.startsWith("Scenario:") || p.startsWith("Observed:") || p.startsWith("Regression:") || p.startsWith("Seen:"));
      // what a key or a button does lives in the script, when the page has one of its own files
      const linked = linkedFiles(arts[0].content);
      const script = behaviour.length ? here.find((f) => /\.m?js$/i.test(f.title) && linked.includes(f.title.toLowerCase())) : undefined;
      const owner = blamed.length ? arts[blamed[0].idx] : (script ?? arts[0]);
      const mine = blamed.filter((b) => arts[b.idx] === owner).map((b) => b.msg);
      const was = originals.get(owner.title.toLowerCase());
      const change = regress.length && was ? diffText(was.content, owner.content) : "";
      const fixing = begin(verify, "fix", `Fix ${round + 1}`, `${owner.title}: ${clip((mine[0] ?? problems[0]), 90)}`, roleOfFile(owner.title));
      fixing.file = owner.title;
      yield run("running");
      const others = clip(here.filter((f) => f.title !== owner.title).map((f) => `${f.title}\n${interfaceOf(f)}`).join("\n\n"), Math.max(600, Math.floor(o.maxChars * 0.3)));
      const names = [...new Set([...scriptOf(owner).matchAll(/(?:function\s+([\w$]+)\s*\(|(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>))/g)].map((m) => m[1] ?? m[2]))];
      const undefinedHints = [...new Set(problems.flatMap((p) => /(?:ReferenceError: )?([\w$]+) is not defined/.exec(p)?.[1] ?? []))]
        .map((n) => `${n} is called but never written. Write ${n} (a function with that name, placed in the script), or call a function the page already has${names.length ? `: ${names.slice(0, 12).join(", ")}` : ""}.`);
      const issues = [...mine, ...undefinedHints, ...behaviour, ...(change ? [`This is the change that was made to ${owner.title}; what stopped working comes from it, or from what it removed:\n${change}`] : [])].slice(0, 7);
      let mendedFile = "";
      try {
        if (owner.kind === "html" && /<!--\s*x-construct\s/.test(owner.content)) {
          // a page the construction engine made is mended by the engine: it plans what is missing, writes what is still a stub and corrects the units the problems name
          const R2 = roleOfFile(owner.title);
          const asChange = issues.filter((x) => /^(Scenario|Observed|Seen):/.test(x));
          // an error names a name that is not defined: the units that use that name are the ones to correct, each told its own error (never a list of every function)
          const unitBlocks = [...owner.content.matchAll(/\/\* unit:([\w$]+) \*\/\n([\s\S]*?)\n\/\* end:\1 \*\//g)].map((m) => ({ name: m[1], code: m[2] }));
          const engineProblems = [...mine, ...behaviour].flatMap((msg) => {
            const id = /([\w$]+) is not defined/.exec(msg)?.[1] ?? /reading '([\w$]+)'/.exec(msg)?.[1];
            const users = id ? unitBlocks.filter((u) => new RegExp(`(?<![\\w$.])${escapeRe(id)}\\b`).test(u.code)) : [];
            return users.length ? users.map((u) => `${u.name}: ${msg}`) : [msg];
          });
          const gen = buildProgram(request, { resume: owner.content, problems: engineProblems, change: asChange.length ? `The program does not do what it must: ${asChange.join(" | ")}` : undefined, room: o.maxChars, aborted: () => !!o.signal?.aborted, ask: (sid: string, msgs2: ChatMessage[], _label: string, schema?: object, onText?: (text: string) => void) => unitAsk(`${o.id}:fix:${round}:x:${sid}`, msgs2, R2, schema, _label, onText) });
          for (;;) {
            const r = await gen.next();
            if (r.done) { mendedFile = r.value.html; break; }
            const ev = r.value;
            if (ev.type === "relay") yield ev.value as ChatEvent;
            else if (ev.type === "note") { fixing.note = clip(ev.text, 80); yield run("running"); }
          }
        } else mendedFile = (yield* mend(owner, issues, others, `${o.id}:fix:${round}`, fixing, `${owner.title}`, roleOfFile(owner.title))) ?? "";
      }
      catch (e) { if (o.signal?.aborted) throw e; }
      if (owner.kind === "html" && mendedFile) mendedFile = wireHtml(mendedFile, { css: ordered.map((f) => f.name).filter((n) => /\.css$/i.test(n)), js: ordered.map((f) => f.name).filter((n) => /\.m?js$/i.test(n)) });
      if (!rewriteIsSound(owner.content, mendedFile)) { end(fixing, "error", "the fix changed nothing"); yield run("running"); break; }
      before = { file: owner, problems: problems.length, stage: fixing };
      if (behaviour.some((b) => b.startsWith("Seen:"))) looked = false; // the screen is looked at again after the fix
      const updatedFile: FileLike = { ...owner, content: mendedFile };
      current.set(owner.title.toLowerCase(), updatedFile);
      const ti = touched.findIndex((f) => f.title === owner.title);
      if (ti >= 0) touched[ti] = updatedFile; else touched.push(updatedFile);
      const at = artifactsIn(text).map((a) => a.title.toLowerCase()).lastIndexOf(owner.title.toLowerCase());
      if (at >= 0) { text = replaceArtifact(text, at, mendedFile); yield { id: o.id, type: "replace", text }; }
      end(fixing, "done", `${owner.title} changed`);
      yield run("running");
    }
  }

  // a file whose own check found nothing is not a clean bill of health once the test run has failed:
  // the row is corrected, so no "no problem found" is left standing under a build that does not work
  if (unresolved.length) for (const s of steps) for (const g of s.stages ?? []) if (g.id === "check" && g.note === "no problem found") g.note = "checked when it was written; the test run found a problem later";

  // ---- the main session explains
  const failed = steps.filter((s) => s.status === "error");
  const report = steps.map((s) => `- ${s.file} (${s.action === "new" ? "written" : "changed"}): ${s.job}${s.status === "error" ? ` — FAILED, ${s.note}` : ""}${warnings.has(s.file) ? ` — CAREFUL: the change may have removed ${warnings.get(s.file)}; tell the user to check it` : ""}`).join("\n");
  const stillBroken = unresolved.length
    ? `\n- TEST RUN: ${page?.title ?? "the page"} still shows ${plural(unresolved.length, "problem")}: ${unresolved.slice(0, 3).map((u) => clip(u, 160)).join(" | ")}. It does NOT work yet.`
    : checkCouldNotRun ? `\n- TEST RUN: the page could not be checked (${clip(checkCouldNotRun, 120)}), so it is not known to work.` : "";
  const explain: ChatMessage[] = [
    ...stubHistory(o.messages).map(withoutArtifactRules),
    { role: "user", content: `[Build report. You wrote these files yourself; the user can open them next to your message.]\n${report}${stillBroken}\n\nReply to the user now, in their language, as one assistant speaking in the first person singular ("I made...", never "we"): say in 2 to 5 short sentences what you did and how to use it${failed.length ? `, and say plainly that ${failed.map((s) => s.file).join(", ")} could not be made and why` : ""}${unresolved.length ? ", and say plainly that the test run still shows a problem, in simple words, so the program may not work yet: never say it was fixed or that it works" : ""}${checkCouldNotRun ? ", and say plainly that the page could not be checked automatically, so it is not known to work" : ""}${failedCalls && !failed.length && !unresolved.length && !checkCouldNotRun ? ", and say plainly that a step of the work did not come back from the model, so something may be missing" : ""}. Do not write code, file contents or <artifact> tags, and never ask the user to send the file: the files are yours and already open next to your message.` }
  ];
  // the instruction goes last, after the report, so the explanation answers the request that started it
  const summary = begin(verify, "explain", "Summary", "telling you what was done");
  yield run("running");
  let explanation = "";
  try {
    explanation = stripEdits(stripSubagents(yield* helper(`${o.id}:explain`, explain))).replace(/<artifact[\s\S]*?(?:<\/artifact>|$)/gi, "").trim();
  } catch (e) {
    if (o.signal?.aborted) throw e;
  }
  // the summary is a few sentences: a model that goes on to copy a page into it is cut where the code begins
  explanation = explanation.split(/\n\s*(?:<!doctype|<html|<script|<style|```)/i)[0].trim();
  if (explanation.length > 1500) explanation = `${explanation.slice(0, 1500).replace(/\s+\S*$/, "")}…`;
  if (!explanation) explanation = failed.length === steps.length ? (resumable(text) ? "I could not finish the page. Say “continue” and I will take it up again where it stopped." : "I could not make the files.") : `Done: ${touched.map((f) => f.title).join(", ")}.${failed.length ? ` ${failed.map((s) => s.file).join(", ")} failed.` : ""}`;
  end(summary, "done");
  // The verdict is settle()'s, over the build run's steps (every model call, this summary included —
  // a summary call that failed is a failed step) and the gates: the only writer of the final status.
  // The gates also go to the run, so finish() settles the run to the same verdict.
  const gates = buildGates(unresolved, failed.length, failedCalls, !checkCouldNotRun);
  o.runGates?.(gates);
  const verdict = settle({ steps: o.runSteps?.() ?? [], gates });
  yield run(verdict.state === "done" ? "done" : "unresolved");
  yield say(`\n${explanation}`);
  return { handled: true, text, stats: total };
}
