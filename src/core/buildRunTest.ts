import type { BuildStage, ChatEvent, ChatMessage } from "../shared/types";
import { FileLike, linkedFiles, wireHtml } from "./bundle";
import { buildProgram } from "./construct/pipeline";
import { readMark } from "./construct/marks";
import type { Scenario } from "./construct/scenarios";
import type { Unit } from "./construct/types";
import { usesBlocks } from "./gameBlocks";
import { diffText } from "./focus";
import { blame } from "./review";
import { lostEffects } from "./codecheck";
import { artifactsIn, replaceArtifact } from "./artifacts";
import { escapeRe } from "./escape";
import { scriptOf, interfaceOf, clip } from "./buildContext";
import { rewriteIsSound } from "./buildPrompts";
import { LOOK_INSTRUCTIONS, lookPrompt, parseLook, plural, seenProblems } from "./buildChecks";
import { roleOfFile, type RunContext } from "./buildRunContext";
import { mend, unitAsk } from "./buildRunSessions";
import type { StepwiseOptions } from "./build";

/** Before a change: the page as it was is tried, so what its keys and buttons did is what they must still do after. */
export async function* probeBaseline(c: RunContext): AsyncGenerator<ChatEvent, void> {
  const { o, files, ordered, verify, begin, end, run } = c;
  const basePage = o.check && ordered.some((f) => f.action === "edit") ? (files.find((f) => f.kind === "html" && ordered.some((p) => p.name.toLowerCase() === f.title.toLowerCase())) ?? files.find((f) => f.kind === "html" && linkedFiles(f.content).some((n) => ordered.some((p) => p.name.toLowerCase() === n))) ?? files.find((f) => f.kind === "html")) : undefined;
  if (o.check && basePage) {
    const st = begin(verify, "baseline", "Page before the change", `trying the keys and buttons of ${basePage.title}`);
    yield run("running");
    try {
      c.baseline = (await o.check(basePage, files)).probe;
      const baseline = c.baseline;
      const acting = baseline ? Object.values(baseline.effects).filter(Boolean).length : 0;
      end(st, baseline ? "done" : "skipped", baseline ? `${plural(acting, "control")} changed the page` : "could not be tried");
    } catch (e) { if (o.signal?.aborted) throw e; end(st, "skipped", "could not be tried"); }
    yield run("running");
  }
}

/**
 * The test run: the page is run the way the preview runs it (keys pressed, buttons clicked), and what it shows is mended. Leaves what
 * the last run still showed in `c.unresolved`, and why the page could not be run in `c.checkCouldNotRun`. Returns the page it ran.
 */
export async function* testRun(c: RunContext): AsyncGenerator<ChatEvent, FileLike | undefined> {
  const { o, request, ordered, current, touched, originals, verify, aborted, begin, end, run } = c;
  const pages = [...current.values()].filter((f) => f.kind === "html");
  const linkedTouched = (f: FileLike) => linkedFiles(f.content).some((n) => touched.some((t) => t.title.toLowerCase() === n));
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
      catch (e) { if (o.signal?.aborted) throw e; c.checkCouldNotRun = (e as Error).message; end(test, "skipped", `could not run the page: ${c.checkCouldNotRun}`); break; }
      test.shot = report.shot;
      const regress = lostEffects(c.baseline, report.probe, request).map((m) => `Regression: ${m}`);
      const scenes = report.scenarios ?? [];
      const problems = [...seenProblems(report, checked, mark?.units ?? null, mark?.skipped ?? [], interactive), ...regress];
      if (before && problems.length >= before.problems) {
        // the last fix made it worse: the file goes back to what it was
        current.set(before.file.title.toLowerCase(), before.file);
        const ti = touched.findIndex((f) => f.title === before!.file.title);
        if (ti >= 0) touched[ti] = before.file;
        const at = artifactsIn(c.text).map((a) => a.title.toLowerCase()).lastIndexOf(before.file.title.toLowerCase());
        if (at >= 0) { c.text = replaceArtifact(c.text, at, before.file.content); yield { id: o.id, type: "replace", text: c.text }; }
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
      c.unresolved = problems;
      if (!problems.length) {
        // the note says only what the check saw: with no wired controls (nothing reacts to keys, clicks or ticks) that is said
        // plainly, and the build does not end as a clean done — nothing was seen to work. The status is the whole of this rule:
        // it is not handed to the mender as a fault, so a page that was never meant to react is not "fixed" into fake wiring.
        // A check that says nothing about wiring (the page never ran) is not the report saying 0: only an explicit 0 counts.
        const nothingWired = report.wired === 0 && !scenes.length;
        if (nothingWired) c.unresolved = ["nothing on the page is wired to keys, clicks or ticks, and the page has no scene of its own: nothing was seen to work"];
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
          const gen = buildProgram(request, { resume: owner.content, problems: engineProblems, change: asChange.length ? `The program does not do what it must: ${asChange.join(" | ")}` : undefined, room: o.maxChars, aborted: () => !!o.signal?.aborted, ask: (sid: string, msgs2: ChatMessage[], _label: string, schema?: object, onText?: (text: string) => void) => unitAsk(c, `${o.id}:fix:${round}:x:${sid}`, msgs2, R2, schema, _label, onText) });
          for (;;) {
            const r = await gen.next();
            if (r.done) { mendedFile = r.value.html; break; }
            const ev = r.value;
            if (ev.type === "relay") yield ev.value as ChatEvent;
            else if (ev.type === "note") { fixing.note = clip(ev.text, 80); yield run("running"); }
          }
        } else mendedFile = (yield* mend(c, owner, issues, others, `${o.id}:fix:${round}`, fixing, `${owner.title}`, roleOfFile(owner.title))) ?? "";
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
      const at = artifactsIn(c.text).map((a) => a.title.toLowerCase()).lastIndexOf(owner.title.toLowerCase());
      if (at >= 0) { c.text = replaceArtifact(c.text, at, mendedFile); yield { id: o.id, type: "replace", text: c.text }; }
      end(fixing, "done", `${owner.title} changed`);
      yield run("running");
    }
  }
  return page;
}
