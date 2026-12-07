import { newChapters } from "./chapters";
import type { BuildStage, BuildStep, ChatEvent, ChatMessage, ChatStats, WriterRole } from "../shared/types";
import { withAnswer } from "./chat";
import { FileLike, wireHtml } from "./bundle";
import { Skeleton } from "./skeletons";
import { GAME_WORDS, ARCADE_WORDS, WORLD_WORDS, explicitWay } from "./engine";
import { engineExamplesFor } from "./engineSkeletons";
import { buildXPage, readBuild } from "./xbuild";
import { buildProgram } from "./construct/pipeline";
import { pickTemplate, templatePage } from "./construct/templates";
import { plainScript, withoutPointers } from "./review";
import { quickErrors } from "./codecheck";
import { artifactsIn, replaceArtifact } from "./artifacts";
import { BEHAVIOUR_WORDS, GAME_OR_TOOL, type PlanFile } from "./buildPlan";
import { kindOfFile, interfaceOf, clip, skeletonFile } from "./buildContext";
import { SPEC_INSTRUCTIONS, specPrompt, cleanSpec, writerInstructions, writerPrompt, closeHtml, cleanFile, rewriteIsSound } from "./buildPrompts";
import { plural } from "./buildChecks";
import { headOf, lineCount, stagesOf, type RunContext } from "./buildRunContext";
import { askEither } from "./buildRunIntent";
import { mend, shown, unitAsk } from "./buildRunSessions";
import type { FileSlot } from "./buildRunEdit";

/** What a stage of a page of blocks is called: what it makes, never the file's name. */
const stageName = (raw: string) => { const own = raw.replace(/_+/g, " "); return stageLabel(own); };
const stageLabel = (own: string) => own === "Look" ? "Choosing the look" : own === "Outline" ? "Planning the sections" : own === "Requirements" ? "Listing what is asked" : own === "Structure" ? "Planning the parts" : own === "Style" ? "Choosing the look" : own === "Conventions" ? "Fixing what the numbers mean" : own === "Wiring" ? "Wiring the units together" : own === "Wiring (review)" ? "Checking the wiring" : own === "Shared" ? "Deciding what is written once" : own === "Screen" ? "Listing what is shown" : own === "Actions" ? "Listing what happens" : own === "Calculations" ? "Listing the calculations" : own === "Scenarios" ? "Writing the tests" : own === "Plan" ? "Planning the units" : /^Plan \((gaps|R\d+)\)$/.test(own) ? "Planning what is missing" : /^Units?: /.test(own) ? `Writing ${own.replace(/^Units?: /, "")}` : own.startsWith("Section: ") ? `Writing the ${own.slice(9).toLowerCase()} section` : own.startsWith("Drawing ") ? own.replace(/^Drawing (the )?/, "Drawing the ") : own;

/**
 * A new file is written: a program of one page by the construction engine, in checked steps; any other file whole, by one session,
 * shown in its panel as it comes. The file is checked the moment it is written and mended when it does not parse.
 */
export async function* writeFile(c: RunContext, i: number, file: PlanFile, step: BuildStep, resuming: boolean, R: WriterRole | undefined, slot: FileSlot): AsyncGenerator<ChatEvent, void> {
  const { o, request, ordered, current, touched, room, plan, add, ctl, counting, counted, recordCall, aborted, begin, end, logTo, run, say } = c;
  const resumeFile = c.unfinished;
  const kind = kindOfFile(file.name);
  const head = headOf(file.name);
  const done = [...current.values()].filter((f) => f.title !== file.name);
  const share = Math.max(600, Math.floor(o.maxChars * 0.3));
  // The file is written whole, by one session that sees the request, the design and what the other files define. A file
  // too long for the window is continued by that same session (it picks up where it stopped, seeing what it wrote), so a
  // file never ends up as pieces written apart. The file's panel opens now: the reader watches it fill.
  slot.panelOpen = true;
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
    try { reply = yield* shown(c, `${o.id}:spec:${i}`, [{ role: "system", content: SPEC_INSTRUCTIONS }, { role: "user", content: specPrompt(request, file) }], "plan", st, "writing the rules"); } catch (e) { if (o.signal?.aborted) throw e; c.live = ""; }
    const rules = cleanSpec(reply);
    if (rules) { c.spec = rules; end(st, "done", `${rules.split("\n").length} rules`); } else end(st, "skipped", "no rules came back");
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
    const template = !resuming && !explicitWay(request) ? await pickTemplate(async (q, l) => { const v = await askEither(c, q, l); return v === "offer" ? true : v; }) : null;
    if (template) logTo(writing, `starting from the ${template.label} template`);
    const host = { resume: resuming ? resumeFile!.content : template ? templatePage(template) : undefined, change: template ? request : undefined, template: template?.label, room: o.maxChars, aborted: () => !!o.signal?.aborted, control: () => { const k = ctl(); if (k.n > c.seenCtl) { c.seenCtl = k.n; return k.action; } return undefined; }, ask: (sid: string, msgs2: ChatMessage[], _label: string, schema?: object, onText?: (text: string) => void) => unitAsk(c, `${o.id}:x:${i}:${sid}`, msgs2, R, schema, _label, onText) };
    // the general engine builds any program; the old block sessions stay only to take up a page they began
    const gen = (resuming && readBuild(resumeFile!.content) ? buildXPage : buildProgram)(blocksRequest, host);
    for (;;) {
      const r = await gen.next();
      if (r.done) { blocksPage = r.value.html; logTo(writing, `${r.value.calls} calls, ${r.value.outline?.sections.length ?? 0} sections`); break; }
      const ev = r.value;
      if (ev.type === "relay") yield ev.value as ChatEvent;
      else if (ev.type === "chunk") yield say(ev.text);
      else if (ev.type === "retract") { c.text = c.text.slice(0, Math.max(0, c.text.length - ev.chars)); yield { id: o.id, type: "retract", keep: c.text.length }; }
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
    const msgs: ChatMessage[] = [{ role: "system", content: writerInstructions(file, ordered, { skeleton: !!skeleton, spec: !!c.spec, engine: !!engineExamples }) }, { role: "user", content: writerPrompt(request, ordered, file, done, room, plan.design, { spec: c.spec, skeleton: skeleton ?? undefined, example: engineExamples }) }];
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
          c.text = c.text.slice(0, c.text.length - (sent - clean.length));
          sent = clean.length;
          yield { id: o.id, type: "retract", keep: c.text.length };
        }
        if (clean.length > sent) { yield say(clean.slice(sent)); sent = clean.length; }
        // the chapters of the program as they come (the screen, the settings, the player, the controls, the loop...), read from the text itself
        if (kind.kind === "html" && !isBlocks) {
          const lines = lineCount(clean);
          const fresh = newChapters(clean, chaptersSeen);
          if (fresh.length) {
            if (!chapter) stagesOf(step).splice(stagesOf(step).indexOf(writing), 1); // the single "Write" stage gives way to one stage per chapter
            for (const ch of fresh) {
              chaptersSeen.add(ch.id);
              if (chapter) end(chapter, "done", plural(Math.max(1, lines - chapterFrom), "line"));
              chapter = begin(stagesOf(step), "write", ch.label, ch.note, R);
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
  if (!assembled.trim()) { yield say("\n</artifact>\n"); slot.panelOpen = false; throw new Error("the model sent an empty file"); }
  end(writing, "done", plural(assembled.split("\n").length, "line"));
  if (assembled.length > sent) yield say(assembled.slice(sent));
  if (!assembled.endsWith("\n")) yield say("\n");
  if (kind.kind === "html") {
    const closed = closeHtml(assembled);
    if (closed.length > assembled.length + 1) yield say(closed.slice(assembled.replace(/\s+$/, "").length).replace(/^\n/, ""));
    assembled = closed;
  }
  yield say("</artifact>\n");
  slot.panelOpen = false;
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
    try { fixed = (yield* mend(c, { title: file.name, kind: kind.kind, language: kind.language, content: finished }, errs, others, `${o.id}:repair:${i}:${attempt}`, fixing, plural(errs.length, "problem"), R)) ?? ""; }
    catch (e) { if (o.signal?.aborted) throw e; }
    if (!rewriteIsSound(finished, fixed)) { end(fixing, "error", "the fix changed nothing"); break; }
    finished = fixed;
    mended++;
    end(fixing, "done", "applied");
  }
  const left = problemsOf();
  if (left.length) end(checking, "error", clip(left[0], 120)); else end(checking, "done", mended ? "fixed" : "no problem found");
  if (finished !== assembled && finished.trim() !== assembled.trim()) {
    const at = artifactsIn(c.text).map((a) => a.title.toLowerCase()).lastIndexOf(file.name.toLowerCase());
    if (at >= 0) { c.text = replaceArtifact(c.text, at, finished); yield { id: o.id, type: "replace", text: c.text }; }
    assembled = finished;
  }
  const written: FileLike = { title: file.name, kind: kind.kind, language: kind.language, content: assembled };
  current.set(file.name.toLowerCase(), written);
  touched.push(written);
  step.note = `${plural(assembled.split("\n").length, "line")} written.`;
}
