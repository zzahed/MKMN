import type { ChatEvent, ChatMessage } from "../shared/types";
import type { FileLike } from "./bundle";
import { resumable } from "./xbuild";
import { stripEdits } from "./review";
import { stripSubagents } from "./agents";
import { stubHistory, clip } from "./buildContext";
import { plural } from "./buildChecks";
import { withoutArtifactRules, type RunContext } from "./buildRunContext";
import { helper } from "./buildRunSessions";

/**
 * The main session explains what was done, in a few sentences, from a report of the files, what failed and what the test run still
 * shows. Returns the explanation; the verdict and the last event stay with `stepwise`.
 */
export async function* explainRun(c: RunContext, page: FileLike | undefined): AsyncGenerator<ChatEvent, string> {
  const { o, steps, warnings, touched, unresolved, checkCouldNotRun, failedCalls, verify, begin, end, run } = c;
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
    explanation = stripEdits(stripSubagents(yield* helper(c, `${o.id}:explain`, explain))).replace(/<artifact[\s\S]*?(?:<\/artifact>|$)/gi, "").trim();
  } catch (e) {
    if (o.signal?.aborted) throw e;
  }
  // the summary is a few sentences: a model that goes on to copy a page into it is cut where the code begins
  explanation = explanation.split(/\n\s*(?:<!doctype|<html|<script|<style|```)/i)[0].trim();
  if (explanation.length > 1500) explanation = `${explanation.slice(0, 1500).replace(/\s+\S*$/, "")}…`;
  if (!explanation) explanation = failed.length === steps.length ? (resumable(c.text) ? "I could not finish the page. Say “continue” and I will take it up again where it stopped." : "I could not make the files.") : `Done: ${touched.map((f) => f.title).join(", ")}.${failed.length ? ` ${failed.map((s) => s.file).join(", ")} failed.` : ""}`;
  end(summary, "done");
  return explanation;
}
