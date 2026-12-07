import type { ChatEvent } from "../shared/types";
import { FileLike, mergeFiles } from "./bundle";
import { interfaceOf } from "./buildContext";
import { roleOfFile, type RunContext } from "./buildRunContext";
import { editFile, type FileSlot } from "./buildRunEdit";
import { writeFile } from "./buildRunWrite";

/**
 * The files of the plan, one after another: each is changed (when it exists) or written, and a file that fails is marked as failed
 * with its panel closed and its text put back, so the build goes on with the next one.
 */
export async function* buildFiles(c: RunContext): AsyncGenerator<ChatEvent, void> {
  const { o, ordered, steps, current, aborted, end, run, say } = c;
  const resumeFile = c.unfinished;
  for (let i = 0; i < ordered.length; i++) {
    aborted();
    const file = ordered[i];
    const R = roleOfFile(file.name);
    const step = steps[i];
    step.status = "running";
    yield run("running");
    const resuming = !!resumeFile && file.name === resumeFile.title;
    const existing = resuming ? undefined : current.get(file.name.toLowerCase());
    const slot: FileSlot = { panelOpen: false, editBefore: null };
    const known = (): FileLike[] => mergeFiles([...current.values()]);
    const contract = known().filter((f) => f.title !== file.name).map((f) => `${f.title}\n${interfaceOf(f)}`).join("\n\n");
    try {
      if (existing) yield* editFile(c, i, file, step, existing, R, known, contract, slot);
      else yield* writeFile(c, i, file, step, resuming, R, slot);
      step.status = "done";
    } catch (e) {
      if (o.signal?.aborted) throw e;
      if (slot.panelOpen) yield say("\n</artifact>\n");
      if (slot.editBefore !== null) { c.text = slot.editBefore; yield { id: o.id, type: "replace", text: c.text }; }
      step.status = "error";
      step.note = `Failed: ${(e as Error).message}`;
      for (const st of step.stages ?? []) if (st.status === "running") end(st, "error", (e as Error).message);
    }
    yield run("running");
  }
}
