import { stubUnits } from "./construct/assemble";
import type { Unit } from "./construct/types";
import { clip } from "./buildContext";

/** How the build reads what was seen of a finished page: the viewer's verdict on a screenshot and the problems the test run reported. */

export const LOOK_INSTRUCTIONS = "You look at a screenshot of a program that was just made and say whether it shows what the user asked for, working, with nothing broken: empty areas where something should be shown, text cut off or unreadable, things on top of each other, a game board with no pieces, a page that looks unfinished. Reply with exactly one line: OK, or PROBLEM: followed by one short sentence saying what is wrong or missing. Judge only what is visible. Never say OK for a board, list or canvas that is empty when the request needs it to show something.";
export const lookPrompt = (request: string) => `The user asked:\n${clip(request.trim(), 900)}\n\nThis is the program as it looks now. Is anything wrong or missing?`;
/** The problem a viewer names, or null when it says OK, says nothing or says something that is not a verdict. */
export function parseLook(reply: string): string | null {
  const m = /PROBLEM\s*:\s*(.+)/i.exec(reply.replace(/<think>[\s\S]*?<\/think>/g, " "));
  return m ? m[1].trim().split("\n")[0].slice(0, 240) : null;
}

export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/**
 * What the test run saw on the page as written: what the sandbox reported, the scenes that do not hold, and the
 * empty placeholders (stubs) the page still carries for units the plan named — never written work, by the same
 * exact comparison `unitsFromPage` uses on resume. The regressions of a change are the caller's to add on top.
 */
export function seenProblems(
  report: { errors?: string[]; notes?: string[]; wired?: number; scenarios?: { text: string; ok: boolean; detail: string }[] },
  page: string,
  markUnits: Unit[] | null,
  skipped: string[],
  interactive: boolean
): string[] {
  const scenes = report.scenarios ?? [];
  const holdBack = new Set(skipped); // the units the person sent out of the build with "skip": left as stubs on purpose
  const stubs = markUnits ? stubUnits(page, markUnits).filter((n) => !holdBack.has(n)) : [];
  return [
    ...(report.errors ?? []),
    ...scenes.filter((s) => !s.ok).map((s) => `Scenario: ${s.text} — ${s.detail}`),
    ...(interactive ? (report.notes ?? []).map((n) => `Observed: ${n}`) : []),
    ...stubs.map((n) => `Unfinished: ${n} is still an empty placeholder (a stub): nothing was written for it`)
  ];
}
