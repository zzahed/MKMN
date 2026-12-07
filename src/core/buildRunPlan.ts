import type { BuildStage, ChatEvent, ChatMessage, ChatStats } from "../shared/types";
import { withAnswer } from "./chat";
import { skeletonFor, type Plan, PLANNER_INSTRUCTIONS, planPreview, RESUME_WORDS, directPlan, looksLikeChange, guessFile, OFFICE_FILE, parsePlan } from "./buildPlan";
import { artifactText, stubHistory, clip, plannerPrompt } from "./buildContext";
import { plural } from "./buildChecks";
import { GAME_WORDS, ARCADE_WORDS, gameFileName } from "./engine";
import { excerpts, outlineText, resolveSpots } from "./focus";
import { withSystem } from "./effort";
import { collect, liveOf, withoutArtifactRules, type RunContext } from "./buildRunContext";
import { ask, type Intent } from "./buildRunIntent";
import type { StepwiseResult } from "./build";

/**
 * Which files the request writes or changes: read from the words when they say it plainly, else from the planner session. A plan
 * that writes nothing hands the request back to the main session, with the parts of the files it needs to answer.
 */
export async function* planRun(c: RunContext, intent: Intent | null): AsyncGenerator<ChatEvent, { plan: Plan } | { result: StepwiseResult }> {
  const { o, files, request, add, startStages, recordCall, passthrough, idle } = c;
  // The planner is a model call, seconds of waiting: it is only made when the words cannot say. A plain request for one small program, a
  // question or a remark about files that exist, and a change to a project that is one file, need no planner.
  let direct: Plan | null = null;
  const edit = (name: string): Plan => ({ mode: "build", design: "", files: [{ name, action: "edit", job: clip(request.trim(), 200) }], read: [] });
  const unfinished = c.unfinished;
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
    several = await ask(c, "Does it need several separate files or pages (a website with pages, a project) rather than one program in one page?");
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
          c.live = liveOf(reply, think);
          const secs = Math.round((Date.now() - planStart) / 1000);
          planning.note = planPreview(reply) || (thought ? `thinking, ${secs}s` : `reading the request, ${secs}s`);
          yield { id: o.id, type: "build", build: { status: "running", steps: [], phase: `Planning: ${planning.note}…`, live: c.live, start: startStages.map((x) => ({ ...x })) } };
        }
      }
      c.live = "";
      recordCall(`${o.id}:plan`, planMsgs, reply, think, planBegan, planStats, "plan");
      if (o.signal?.aborted) throw new Error("aborted");
      plan = parsePlan(reply, files.map((f) => f.title), request);
      // a Word, Excel or PowerPoint file is a zip: a writer told to reply with its raw content has nothing to write, and the
      // canvas shows it as code with no preview. The chat makes those files in the app's own text form instead.
      const office = plan.files.find((f) => OFFICE_FILE.test(f.name));
      if (office) {
        planning.status = "done";
        yield idle();
        return { result: passthrough(`${office.name} is an Office file, made by the chat and not by a file writer`) };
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
      return { result: passthrough(`the planner could not be asked (${(e as Error).message})`) };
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
    return { result: { handled: false, messages: msgs } };
  }
  return { plan };
}
