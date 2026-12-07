import type { ChatEvent, ChatMessage, ChatStats, WriterRole } from "../shared/types";
import { settle, type SettleGate } from "./harness/settle";
import type { SettledStep } from "./harness/run";
import { routeVisual } from "./visualRoute";
import type { FileLike } from "./bundle";
import type { ProbePlan } from "./codecheck";
import type { Scenario } from "./construct/scenarios";
import { loadIcons } from "./page/iconTable";
import { wantsFiles, directPlan } from "./buildPlan";
import { RunContext, type Session } from "./buildRunContext";
import { decide } from "./buildRunIntent";
import { planRun } from "./buildRunPlan";
import { buildFiles } from "./buildRunFiles";
import { probeBaseline, testRun } from "./buildRunTest";
import { explainRun } from "./buildRunExplain";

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

// The run's shared state and the parts every phase uses live with the run context; their names stay importable from here.
export { TINY_FILE, RETRY_NOTE, type Session, roleOfFile, AGENTS, outputCap } from "./buildRunContext";

// ------------------------------------------------------------------ the run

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
 * The run, phase by phase: the intent decision (buildRunIntent), the plan (buildRunPlan), the files one by one (buildRunFiles,
 * with buildRunEdit and buildRunWrite), the test run (buildRunTest) and the explanation (buildRunExplain). One RunContext carries
 * what they share; the verdict and the last event are decided here.
 */
export async function* stepwise(o: StepwiseOptions): AsyncGenerator<ChatEvent, StepwiseResult> {
  // the pages a build writes name icons, and the game engine's page carries their drawings:
  // the table lands out of the startup bundle, so every build waits for it before any page
  // is written, tested or exported (else the first page draws no icon and keeps none)
  await loadIcons();
  const c = new RunContext(o);
  const { request, files, passthrough, run, say } = c;

  if (c.lastUserAt < 0) return passthrough();

  const intent = await decide(c);
  if (c.trail.length) yield { id: o.id, type: "notice", text: `Understood as: ${intent === "offer" ? "chat" : intent ?? "unclear"} (${c.trail.join("; ")})` };
  if (intent === "offer") yield { id: o.id, type: "offer", offer: { action: "build", request } };
  if (intent === null) {
    // no model answered: the words stand in (a message with nothing in it to build is a chat)
    if (!files.length && request.trim().length < 15 && !directPlan(request, [])) return passthrough();
  } else if ((intent === "chat" || intent === "offer") && !files.length) return passthrough();
  // a chart, a diagram or a calculator of numbers is drawn by the app from a block of the reply: no planner call, no page to write
  if (!files.length && routeVisual(request)) return passthrough();
  // with no file in the chat, a message that asks for nothing to be made never reaches the planner
  if (!files.length && intent === null && !wantsFiles(request) && !directPlan(request, [])) return passthrough();

  const planned = yield* planRun(c, intent);
  if ("result" in planned) return planned.result;

  // ---- build
  c.startBuild(planned.plan);
  yield run("running");
  yield* probeBaseline(c);
  yield* buildFiles(c);
  // ---- the test run: the page is run the way the preview runs it (keys pressed, buttons clicked), and what it shows is mended
  const page = yield* testRun(c);
  const explanation = yield* explainRun(c, page);
  // The verdict is settle()'s, over the build run's steps (every model call, this summary included —
  // a summary call that failed is a failed step) and the gates: the only writer of the final status.
  // The gates also go to the run, so finish() settles the run to the same verdict.
  const failed = c.steps.filter((s) => s.status === "error");
  const gates = buildGates(c.unresolved, failed.length, c.failedCalls, !c.checkCouldNotRun);
  o.runGates?.(gates);
  const verdict = settle({ steps: o.runSteps?.() ?? [], gates });
  yield run(verdict.state === "done" ? "done" : "unresolved");
  yield say(`\n${explanation}`);
  return { handled: true, text: c.text, stats: c.total };
}
