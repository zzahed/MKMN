import type { BuildCall, BuildRun, BuildStage, BuildStep, ChatEvent, ChatMessage, ChatStats, WriterRole } from "../shared/types";
import { withAnswer } from "./chat";
import { ARTIFACT_INSTRUCTIONS } from "./artifacts";
import type { FileLike } from "./bundle";
import { resumable } from "./xbuild";
import { readMark } from "./construct/marks";
import { FOCUS_FROM } from "./focus";
import { latestArtifacts } from "./review";
import type { ProbePlan } from "./codecheck";
import type { Plan, PlanFile } from "./buildPlan";
import { kindOfFile, textOf, clip, rank } from "./buildContext";
import type { StepwiseOptions, StepwiseResult } from "./build";

/**
 * The state one run of the stepwise build shares between its phases (the intent decision, the plan, the files one by one, the
 * test run and the explanation): the token counts, the call records, the stages and their clock, and the text of the reply. It is
 * made once by `stepwise` and handed to each phase; what was a closure over the run's variables is a field or a method here.
 */

/** Characters under which a file is simply rewritten for a change: shorter than the edit blocks that would describe it. */
export const TINY_FILE = 1200;
export const RETRY_NOTE = "None of your SEARCH blocks matched the file, so nothing changed. Copy the old lines character for character from the file shown above (no line numbers, no code fence, keep the indentation), keep each SEARCH short (2 to 6 lines), and send the edit blocks again.";

/** `role` tells which model should answer, when the user gave a role a model of its own (Settings → Which model writes what). */
export type Session = (sid: string, messages: ChatMessage[], worker: boolean, role?: WriterRole, schema?: object) => AsyncGenerator<ChatEvent>;

export const roleOfFile = (name: string): WriterRole | undefined => (/\.html?$/i.test(name) ? "html" : /\.css$/i.test(name) ? "css" : /\.m?js$/i.test(name) ? "js" : undefined);

export const withoutArtifactRules = (m: ChatMessage): ChatMessage => (m.role === "system" && typeof m.content === "string" ? { ...m, content: m.content.replace(ARTIFACT_INSTRUCTIONS, "").trim() } : m);

export async function collect(stream: Session, sid: string, messages: ChatMessage[], add: (s: ChatStats) => void, signal?: AbortSignal, role?: WriterRole, schema?: object): Promise<string> {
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
export const userOf = (ms: ChatMessage[]): string => { const last = ms[ms.length - 1]; return last && typeof last.content === "string" ? last.content : ""; };

export const lineCount = (t: string) => (t ? t.split("\n").length : 0);
export const liveOf = (reply: string, think: string) => (reply || think).slice(-900);
export const stagesOf = (s: BuildStep) => (s.stages ??= []);
const copy = (xs?: BuildStage[]) => xs?.map((x) => ({ ...x }));
export const headOf = (name: string) => { const k = kindOfFile(name); return `<artifact type="${k.kind}"${k.kind === "code" ? ` language="${k.language}"` : ""} title="${name.replace(/"/g, "'")}">\n`; };

export class RunContext {
  readonly id: string;
  readonly total: ChatStats = { ttftSec: null, tokPerSec: null, tokens: 0, totalSec: 0 };
  // how many model calls reported verified usage and how many did not (chunk counts, missing stats, or a failed call): the build's own token total is verified only when no call estimated
  // a failed or timed-out call is its own count too: a build a call failed in does not end as a clean done, whatever the test run then says
  verifiedCalls = 0;
  estimatedCalls = 0;
  failedCalls = 0;
  private ctlSeen = 0;
  seenCtl: number;
  readonly lastUserAt: number;
  readonly request: string;
  readonly files: FileLike[];
  readonly startedAt: number;
  private callN = 0;
  readonly pendingCalls: BuildCall[] = [];
  /** The replies to the closed questions that decided the route, for the "Understood as" notice. */
  readonly trail: string[] = [];
  /** A page whose build stopped before its end, which a request may ask to continue. */
  readonly unfinished: FileLike | undefined;

  readonly startStages: BuildStage[] = [];
  /** The last words of whatever a helper is writing or thinking right now (not a file: its code is shown by its panel), for the strip under the journal. */
  live = "";
  // what has been written so far, for the counters of the card: finished calls count by their real token total, the one running by its text
  curChars = 0; curLines = 0; doneLines = 0; doneChars = 0; // the whole work so far: every session, finished or running
  artDraft = "";
  /** The unit the construction engine is writing right now, with what has come of it: the panel shows its code as it appears. */
  activeUnit: { name: string; label: string; code: string } | null = null;

  // ---- the build, once there is a plan
  plan: Plan = { mode: "answer", design: "", files: [], read: [] };
  steps: BuildStep[] = [];
  /** The plan's files in the order of the steps. */
  ordered: PlanFile[] = [];
  readonly verify: BuildStage[] = [];
  readonly warnings = new Map<string, string>(); // file → what a change may have taken away and could not be put back
  spec = "";
  private readonly stageBegan = new WeakMap<BuildStage, number>();
  /** The reply as the person sees it: the files' panels and, at the end, the explanation. */
  text = "";
  readonly current: Map<string, FileLike>;
  readonly touched: FileLike[] = [];
  readonly room: number;
  readonly focusFrom: number;
  // A change is judged against the page as it was: what its keys and buttons did before is what they must still do after.
  readonly originals: Map<string, FileLike>;
  baseline: { plan: ProbePlan; effects: Record<string, boolean> } | undefined;
  /** What the last test run of the page still showed when the fixes were over. */
  unresolved: string[] = [];
  /** A test run that never ran proves nothing: it holds the build back from a clean done. */
  checkCouldNotRun: string | null = null;

  constructor(readonly o: StepwiseOptions) {
    this.id = o.id;
    this.seenCtl = this.ctl().n;
    this.lastUserAt = o.messages.map((m) => m.role).lastIndexOf("user");
    this.request = textOf(o.messages[this.lastUserAt]);
    this.files = latestArtifacts(o.messages) as FileLike[];
    this.startedAt = Date.now();
    this.unfinished = this.files.find((f) => resumable(f.content) || (!!readMark(f.content, "x-construct") && !/<!--\s*\/x-construct\s*-->/.test(f.content)));
    this.current = new Map(this.files.map((f) => [f.title.toLowerCase(), f]));
    this.originals = new Map(this.files.map((f) => [f.title.toLowerCase(), f]));
    this.room = Math.max(1500, Math.floor(o.maxChars / 3));
    this.focusFrom = o.focusFrom ?? FOCUS_FROM;
  }

  readonly add = (s: ChatStats) => {
    const total = this.total;
    total.tokens += s.tokens;
    if (s.tokensEstimated) { total.tokensEstimated = true; this.estimatedCalls++; } else { this.verifiedCalls++; }
    total.totalSec = Math.round((total.totalSec + s.totalSec) * 100) / 100;
    if (total.ttftSec === null) total.ttftSec = s.ttftSec;
    if (total.answerSec == null) total.answerSec = s.answerSec;
    if (total.tokPerSec === null) total.tokPerSec = s.tokPerSec;
  };
  readonly aborted = () => { if (this.o.signal?.aborted) throw new Error("aborted"); };
  readonly ctl = () => {
    const c = this.o.control?.() ?? { n: 0, action: "skip" as const };
    if (c.n > this.ctlSeen) { this.ctlSeen = c.n; this.o.onControl?.(c.action); } // the press, the moment the build first sees it — once, whatever the many polls
    return c;
  };
  /** A finished call, for the log: what it was for, how long, how much, and the start of what it was told and answered. */
  readonly recordCall = (sid: string, msgs: ChatMessage[], reply: string, think: string, began: number, stats: ChatStats | null, role?: WriterRole, error?: string) => {
    // a call that ended in error never produced a verified done-event; count it as unverified so the build total is not declared verified over a failed call
    if (error) { this.estimatedCalls++; this.failedCalls++; }
    const sent = msgs.reduce((n, m) => n + textOf(m).length, 0);
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    // the count is verified only when the caller marked it so AND nothing failed in between
    const callEstimated: boolean = stats ? (!!stats.tokensEstimated || !!error) : true;
    this.pendingCalls.push({ n: ++this.callN, sid: sid.replace(/^[^:]*:/, ""), at: Math.round((Date.now() - this.startedAt) / 100) / 10, sec: Math.round((Date.now() - began) / 100) / 10, model: this.o.modelOf?.(role), sent, got: reply.length, thought: think.length, tokens: stats?.tokens, tokPerSec: stats?.tokPerSec ?? null, tokensEstimated: callEstimated, prompt: lastUser ? textOf(lastUser).slice(0, 1200) : undefined, reply: reply.length > 1800 ? `${reply.slice(0, 1400)}\n[…${reply.length - 1800} characters…]\n${reply.slice(-400)}` : reply, error });
  };
  readonly passthrough = (reason?: string): StepwiseResult => {
    if (reason) console.log(`[build] ${this.id}: not built, answering in the chat: ${reason}`);
    return { handled: false, messages: this.o.messages, ...(reason ? { reason } : {}) };
  };
  readonly idle = (): ChatEvent => ({ id: this.id, type: "build", build: { status: "done", steps: [] } });
  readonly counting = (reply: string, think = "") => { this.curChars = reply.length + think.length; this.curLines = lineCount(reply); };
  readonly counted = () => { this.doneLines += this.curLines; this.doneChars += this.curChars; this.curChars = 0; this.curLines = 0; };

  /** The plan is settled: its files become the steps of the build, in the order they are written. */
  startBuild(plan: Plan) {
    this.plan = plan;
    this.steps = [...plan.files].sort((a, b) => rank(a.name) - rank(b.name)).map((f) => ({ file: f.name, action: f.action, job: f.job, status: "waiting" as const }));
    // No content score here: this builder makes programs (games, tools, apps), whose quality is whether they WORK — the test run and
    // its gates judge that. The page rubric (src/core/fileQuality.ts) measures what a page SAYS, and would mark a working game as
    // "says almost nothing"; it scores the website templates, whose content is the point.
    this.ordered = this.steps.map((s) => plan.files.find((f) => f.name === s.file)!);
  }

  /** A stage starts: it shows at once, with a clock, in the card and in the live line. */
  readonly begin = (list: BuildStage[], id: string, label: string, note?: string, role?: WriterRole): BuildStage => {
    const st: BuildStage = { id, label, status: "running", note };
    const who = AGENTS[id];
    if (who) { st.agent = who.name; if (who.model) st.model = this.o.modelOf?.(id === "spec" ? "plan" : role); }
    st.at = Date.now();
    this.stageBegan.set(st, st.at);
    list.push(st);
    return st;
  };
  readonly end = (st: BuildStage, status: BuildStage["status"], note?: string) => {
    st.status = status;
    if (note !== undefined) st.note = note;
    st.sec = Math.round((Date.now() - (this.stageBegan.get(st) ?? Date.now())) / 100) / 10;
  };
  /** A line in the log of a stage, kept short enough to ride along with every update of the build. */
  readonly logTo = (st: BuildStage, text: string) => { const t = `[${(Math.round((Date.now() - (this.stageBegan.get(st) ?? Date.now())) / 100) / 10).toFixed(1)}s] ${text}`; st.log = ((st.log ? `${st.log}\n` : "") + t).slice(-14000); };
  readonly phaseOf = (): string => {
    const after = this.verify.find((s) => s.status === "running");
    if (after) return `${after.label}${after.note ? ` · ${after.note.replace(/…$/, "")}` : ""}…`;
    const cur = this.steps.find((s) => s.status === "running");
    if (!cur) return "";
    const st = cur.stages?.find((x) => x.status === "running");
    return `${cur.action === "edit" ? "Modifying" : "Writing"} ${cur.file} · ${st ? `${st.label}${st.note ? `: ${st.note.replace(/…$/, "")}` : ""}` : (cur.note ?? "").replace(/…$/, "")}…`;
  };
  readonly run = (status: BuildRun["status"]): ChatEvent => {
    // the build's token total is the servers' verified usage when EVERY finished call reported it; otherwise the upper of that sum and a character-based estimate, marked as estimated
    const streamChars = this.doneChars + this.curChars;
    const verifiedOnly = this.estimatedCalls === 0 && this.verifiedCalls > 0;
    const tokens = verifiedOnly ? this.total.tokens : Math.max(this.total.tokens, Math.round(streamChars / 3.6));
    const { live, artDraft, activeUnit, spec, startStages, verify } = this;
    return { id: this.id, type: "build", build: { status, request: clip(this.request, 3000), calls: this.pendingCalls.length ? this.pendingCalls.splice(0) : undefined, steps: this.steps.map((s) => ({ ...s, stages: copy(s.stages) })), phase: status === "running" ? this.phaseOf() : undefined, spec: spec || undefined, live: status === "running" && live ? live : undefined, tokens: tokens || undefined, tokensEstimated: verifiedOnly ? undefined : true, lines: this.doneLines + this.curLines || undefined, art: status === "running" && artDraft ? artDraft.slice(0, 9000) : undefined, unit: status === "running" && activeUnit ? { ...activeUnit } : undefined, start: startStages.length ? copy(startStages) : undefined, verify: verify.length ? copy(verify) : undefined } };
  };
  readonly say = (s: string): ChatEvent => { this.text += s; return { id: this.id, type: "answer", text: s }; };
}
