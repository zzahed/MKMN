import type { BuildStage, BuildStep, ChatEvent, ChatMessage, WriterRole } from "../shared/types";
import type { FileLike } from "./bundle";
import { buildProgram } from "./construct/pipeline";
import { editXPage } from "./xedit";
import { takeParts } from "./slidePicks";
import { usesBlocks } from "./gameBlocks";
import { Range, diffText, excerpts, outlineText, resolveSpots } from "./focus";
import { applyEdits, parseReply, rawFile, REPAIR_INSTRUCTIONS } from "./review";
import { quickErrors } from "./codecheck";
import type { PlanFile } from "./buildPlan";
import { kindOfFile, artifactText, lostSurface, clip } from "./buildContext";
import { docNote, RULES, slideNumberOf, slideSpan, EDITOR_INSTRUCTIONS, LOCATOR_INSTRUCTIONS, editorPrompt, cleanFile, rewriteIsSound } from "./buildPrompts";
import { RETRY_NOTE, TINY_FILE, headOf, stagesOf, type RunContext } from "./buildRunContext";
import { helper, shown, unitAsk, writeLive } from "./buildRunSessions";

/** What the per-file loop and a file's own phase share: whether the file's panel is open, and the text before an edit opened it. */
export interface FileSlot {
  panelOpen: boolean;
  /** The text before this file's panel was opened, to go back to it when the edit fails. */
  editBefore: string | null;
}

/**
 * A file that exists is changed: by the construction engine or the page of blocks that made it, by a rewrite when it is tiny, else by
 * edit blocks on the lines concerned, and the whole file again only when those do not match. What worked before is put back.
 */
export async function* editFile(c: RunContext, i: number, file: PlanFile, step: BuildStep, existing: FileLike, R: WriterRole | undefined, known: () => FileLike[], contract: string, slot: FileSlot): AsyncGenerator<ChatEvent, void> {
  const { o, request, focusFrom, current, touched, warnings, begin, end, logTo, run, say } = c;
  // the file being modified opens at once, as it is now: the reader sees which file, and its preview, before anything changes
  slot.editBefore = c.text;
  const editBefore = slot.editBefore;
  const editing = begin(stagesOf(step), "edit", "Change", "reading the file and working out the change", R);
  editing.file = file.name;
  yield say(`${artifactText(existing)}\n`);
  step.note = "Reading the file and working out the change…";
  yield run("running");
  const head = headOf(file.name);
  const settlePanel = function* (content: string): Generator<ChatEvent> { c.text = editBefore + artifactText({ ...existing, content }) + "\n"; yield { id: o.id, type: "replace", text: c.text }; };
  // 0. a request about one slide of a deck changes that slide and nothing else: only its text is shown to the model, and the edit
  // blocks are applied to that text alone, so no other slide can change and nothing else is written again
  let updated: FileLike | null = null;
  const slideNo = existing.kind === "pptx" ? slideNumberOf(`${request}\n${file.job}`) : null;
  const span = slideNo ? slideSpan(existing.content, slideNo) : null;
  if (span) {
    step.note = `Changing slide ${slideNo} only…`;
    yield run("running");
    const ask: ChatMessage[] = [{ role: "system", content: EDITOR_INSTRUCTIONS }, { role: "user", content: editorPrompt(request, existing, file.job, span.text.trim(), "") }];
    let reply = yield* helper(c, `${o.id}:slide:${i}`, ask, R);
    let done = applyEdits(span.text, parseReply(reply).edits);
    if (!done.applied) {
      reply = yield* helper(c, `${o.id}:slide:${i}:retry`, [...ask, { role: "assistant", content: reply }, { role: "user", content: RETRY_NOTE }], R);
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
    const gen = buildProgram(request, { resume: existing.content, change: request, room: o.maxChars, aborted: () => !!o.signal?.aborted, ask: (sid: string, msgs2: ChatMessage[], _label: string, schema?: object, onText?: (text: string) => void) => unitAsk(c, `${o.id}:xe:${i}:x:${sid}`, msgs2, R, schema, _label, onText) });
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
    const gen = editXPage(said.rest.trim() || request, existing.content, { room: o.maxChars, aborted: () => !!o.signal?.aborted, ask: (sid, msgs2) => helper(c, `${o.id}:xe:${i}:${sid}`, msgs2, R) }, { parts: said.parts });
    for (;;) {
      const r = await gen.next();
      if (r.done) {
        const res = r.value;
        if (changeStage && changeStage.status === "running") end(changeStage, "done");
        logTo(editing, `${res.calls} calls`);
        if (res.html === existing.content) throw new Error(res.refused[0] ?? res.warnings[0] ?? "nothing changed");
        updated = { ...existing, content: res.html };
        step.note = res.refused.length ? `Changed what could be changed safely; not applied: ${res.refused.join("; ")}` : `Changed ${res.changes.map((x) => x.replace(/^(?:changed|added to) /, "")).join("; ")}`;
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
    const reply = yield* writeLive(c, `${o.id}:redo:${i}`, [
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
    const where = yield* helper(c, `${o.id}:where:${i}`, [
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
    let reply = yield* helper(c, `${o.id}:edit:${i}`, ask, R);
    let done = applyEdits(existing.content, parseReply(reply).edits);
    if (!done.applied) {
      // 2. the old lines were copied slightly wrong: say so once
      reply = yield* helper(c, `${o.id}:edit:${i}:retry`, [...ask, { role: "assistant", content: reply }, { role: "user", content: RETRY_NOTE }], R);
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
      const piece = cleanFile(yield* helper(c, `${o.id}:span:${i}`, [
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
      const reply = yield* writeLive(c, `${o.id}:redo:${i}`, [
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
    const reply = yield* shown(c, `${o.id}:fix:keep:${i}`, [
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
  slot.editBefore = null;
  end(editing, "done", step.note);
}
