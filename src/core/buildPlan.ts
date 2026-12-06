import { skeletonFor as startingPageFor } from "./skeletons";
import { GAME_WORDS, ARCADE_WORDS, WORLD_WORDS, gameFileName } from "./engine";

/** What a request asks of the build: whether it wants files at all, and the plan (mode, files, jobs) the planner or the words alone give. No model here. */

/** The tested page a request starts from, except for a game with a world (a platformer, an RPG): a word like "timer" in it must not send it to the stopwatch. */
export const skeletonFor = (request: string) => (WORLD_WORDS.test(request) ? null : startingPageFor(request));

export const MAX_PLAN_FILES = 6;

export interface PlanFile { name: string; action: "new" | "edit"; job: string }
export interface Plan {
  mode: "build" | "answer";
  /** One line shared by every session of the build: palette, mood, fonts, motion. Keeps the files looking like one site. */
  design: string;
  files: PlanFile[];
  /** Files (and optionally landmarks of them) to show the main session to answer a question. */
  read: { name: string; spots: string[] }[];
}

export const PLANNER_INSTRUCTIONS = [
  "You plan the work of a coding assistant. You never write code. You get the user's request and the list of files that exist, and you decide what happens.",
  "Reply with lines in exactly this form and nothing else:",
  "Mode: answer   (the DEFAULT: a question, a calculation, a check (\"is this right?\", \"yes or no\"), an explanation, advice or a chat; no file changes)    or    Mode: build   (only when the user clearly asks to make, write or change a page, app, game, script or other file)",
  "File: <file name> | new | <one sentence: what this file must contain or do>",
  "File: <file name> | edit | <one sentence: what to change in it>",
  "Design: <one line for a site or page: the mood, 3 or 4 colours, fonts, the kind of animation>   (only with Mode: build, for anything visual)",
  "Read: <file name> (<landmark>, <landmark>)   (only with Mode: answer, to show you part of a file; the landmarks are optional)",
  "Rules:",
  "- Choose build only if the user asks for a file or a program. Maths, finance, homework, \"how\" and \"why\" questions, checking a formula or a result, and a chat are answer, even when they contain numbers or the word \"exercise\". When in doubt, answer.",
  "- A chart, a graph, a diagram, a schema, a table or a calculator with inputs and results is answer, never build: the app draws it from a block in the reply.",
  "- A game, a calculator, a small tool or any program with one job (snake, tetris, todo list, timer, quiz...) is ONE file: index.html with its style and its script inline. One session writes it with everything in view, so the pieces fit. Never split it into style.css and script.js.",
  "- Only a site with several sections or pages (landing page, portfolio, blog) is several files: index.html (structure and content), style.css (all the styling), script.js (the behaviour). Leave script.js out when the page needs no behaviour.",
  "- To change something that exists, use edit on only the files concerned: a colour change touches style.css only, a new button touches index.html and script.js.",
  "- Never use new for a file that already exists. At most 6 files. Simple lowercase file names with their extension.",
  "- A rich site is fine: ask for the whole thing (sections, animations, responsive layout) and describe it in the jobs.",
  "Example of a question (\"Exercise 3: how much to invest at 4% to get 10000 in 6 years? we divide by 1.04^6, right?\"):",
  "Mode: answer",
  "Example of a request for a game (\"make me a snake game\"):",
  "Mode: build",
  "Design: dark background, neon green snake",
  "File: index.html | new | the whole snake game in one file: a canvas and a score, dark styling, the game loop, arrow-key control, food, growth, collisions, game over and restart"
].join("\n");

const BUILD_WORDS = /\b(page|site|web ?site|html|css|game|app(?:lication)?|calculat|todo|quiz|timer|chrono|landing|portfolio|dashboard|script|program|code|build|make|write|create|generate)\b/i;
/** Things a computer runs: a message about one of them may be a request for files. */
const FILE_OBJECTS = /\b(html|css|javascript|js|typescript|python|script|scripts|program|code|app|apps|application|game|website|web ?site|site web|web ?page|page web|landing|portfolio|dashboard|calculat\w*|todo|to-do|quiz|timer|chrono\w*|function|class|component|api|bot|extension|cli|widget|interface|ui|bookmarklet|simulat\w*|animation)\b|(?<!\d\s?)\bpages?\b/i;
/** Things a person reads: a message about one of them is a request for text, not for files, unless it also names code. */
const DOC_OBJECTS = /\b(book|essay|story|poem|e-?mail|mail|letter|article|report|summary|speech|song|blog post|paragraph|text|novel|thesis|presentation|slides?|document|cv|resume)\b/i;
/** Long documents, which are worth a file of their own; a poem, a mail or a story is just answered. */
const LONG_DOCS = /\b(book|essay|report|thesis|novel|documents?|docs?|presentation|slides?|guide|manual|ebook|tutorial)\b/i;
/** Word, Excel and PowerPoint files: a message that names one needs the rules for making them. */
const OFFICE_WORDS = /\b(e[xc]{1,2}e{1,2}l{1,2}|spreadsheets?|docx|xlsx|pptx|powerpoint|word (?:document|file)|document word|workbook|formulas?)\b/i;
const CODE_WORDS = /\b(html|css|javascript|js|typescript|python|script|scripts|program|code|app|application|game|website|web ?site|web ?page|page web|landing|calculat\w*|todo|to-do|quiz|timer|widget|interface)\b/i;
/** Does a message with no file in the chat look like a request for files? Without a model: a planner call costs seconds for nothing on "write a book". */
export const wantsFiles = (request: string) => FILE_OBJECTS.test(request) && (!DOC_OBJECTS.test(request) || CODE_WORDS.test(request));

/**
 * Does this message need the rules about files, charts and pictures in the model's instructions? They weigh about 600 tokens, and a very
 * small model given them for "hi" loses the thread (it answered a request to write a book by inventing who it was). Only sent when
 * the message or the chat is about something they are for.
 */
export const needsTools = (request: string, chatHasFiles: boolean) =>
  chatHasFiles || wantsFiles(request) || WANTS_CHART.test(request) || WANTS_VISUAL.test(request) || LONG_DOCS.test(request) || OFFICE_WORDS.test(request) || /\b(draw|plot|trace|svg|diagram\w*|picture|image|photo|illustr\w*)\b/i.test(request);

/** What the planner has written so far, as one line: its mode and the files it plans. For a reader who is waiting. */
export function planPreview(reply: string): string {
  const mode = /^\s*mode\s*:\s*(build|answer)/im.exec(reply)?.[1]?.toLowerCase();
  const files = [...reply.matchAll(/^\s*(?:[-*•]|\d+[.)])?\s*file\s*:\s*([^|\n]+?)\s*\|\s*(new|edit|create|change|modify|update)?/gim)].map((m) => `${m[1].replace(/[`"'*]/g, "").trim()}${m[2] ? ` (${/new|create/i.test(m[2]) ? "new" : "change"})` : ""}`);
  const design = /^\s*design\s*:\s*(.+)$/im.exec(reply)?.[1]?.trim();
  if (mode === "answer") return "no file to write: answering in the chat";
  if (!mode && !files.length) return "";
  return `${files.length ? `${files.length} file${files.length === 1 ? "" : "s"}: ${files.join(", ")}` : "build"}${design ? ` · look: ${design.slice(0, 60)}` : ""}`;
}

const WEB_WORDS = /\b(page|site|web|html|css|landing|portfolio|dashboard|game|calculat|todo|quiz|timer|chrono|app)\b/i;
export const BEHAVIOUR_WORDS = /\b(game|calculat|todo|quiz|timer|chrono|anim|interactif|interactive|button|form|score|click|tri|sort|filter|app)\b/i;

const SITE_WORDS = /\b(site|web ?site|landing|portfolio|blog|pages|multi-?page|sections?)\b/i;
const GAME_OR_TOOL_WORDS = /\b(game|snake|tetris|pong|calculat\w*|todo|quiz|timer|chrono\w*|convert\w*|app(?:lication)?)\b/i;
/** A game with a world (a platformer, an RPG) is a program too, whether or not the request says "game". */
export const GAME_OR_TOOL = { test: (r: string) => GAME_OR_TOOL_WORDS.test(r) || WORLD_WORDS.test(r) || ARCADE_WORDS.test(r) };

/** One program with one job is one file: its style and script live in the page, so one session writes it with everything in view. */
function collapseSmall(files: PlanFile[], design: string, request: string, existing: string[]): PlanFile[] {
  if (existing.length || files.length < 2 || files.some((f) => f.action !== "new")) return files;
  if (!files.every((f) => /\.(html?|css|m?js)$/i.test(f.name)) || !files.some((f) => /\.m?js$/i.test(f.name)) || !files.some((f) => /\.html?$/i.test(f.name))) return files;
  if (!GAME_OR_TOOL.test(request) || SITE_WORDS.test(request) || WANTS_SEPARATE_FILES.test(request)) return files;
  const page = files.find((f) => /\.html?$/i.test(f.name))!;
  return [{ name: page.name, action: "new", job: files.map((f) => f.job).join("; ").slice(0, 400) }];
}

/** The user named the files or the three technologies ("html css and js", "separate files"): that is what they get, not one page. */
export const WANTS_SEPARATE_FILES = /\bhtml\b[\s,+&/-]*(?:and|&|\+)?[\s,]*\bcss\b[\s,+&/-]*(?:and|&|\+)?[\s,]*\b(?:js|javascript)\b|\b(?:separate|several|multiple|different) files?\b/i;

/** Something to look at or play with rather than to read: an interactive page, a diagram, a chart, a simulation. */
export const WANTS_VISUAL = /\b(interactive|simulat(?:or|ion)s?|animated|animations?)\b/i;
/** A chart or a diagram of numbers: drawn in the chat from a few lines of JSON, no page to build. */
export const WANTS_CHART = /\b(diagram(?:me)?s?|charts?|graphs?|visuali[sz]ations?)\b/i;
const ASKS_TO_SHOW = /^\s*(explain|show|illustrate|visuali[sz]e|visualise|make|create|draw)/i;

const QUESTION = /^\s*(?:how|why|what|who|can you explain|could you explain|explain|is |are |does |do )\b|\?\s*$/i;

/**
 * A plain request for one small program ("make a snake game") needs no planner: the answer is already known, one page
 * written by one session. Skipping the planner saves a whole model call and takes away its chance to misjudge the request.
 * Anything that could be a question, a site, or a change to files that exist still goes to the planner.
 */
/** A short request to take the work up again. */
export const RESUME_WORDS = /^(?:ok(?:ay)?[,. ]*|please[,. ]*)?(?:continue|go on|resume|keep going|carry on|finish(?: it)?|reprends?)\b/i;

export function directPlan(request: string, existing: string[]): Plan | null {
  const r = request.trim();
  // a detailed description of one game is the request this exists for: the cap only keeps a long brief for several things (a site, a report) out of it
  if (existing.length || r.length < 8 || r.length > 4000) return null;
  // "explain compound interest with an interactive diagram" is a page to build, although it starts like a question
  if (WANTS_VISUAL.test(r) && !WANTS_CHART.test(r) && ASKS_TO_SHOW.test(r) && !/\?\s*$/.test(r) && !SITE_WORDS.test(r) && !WANTS_SEPARATE_FILES.test(r)) {
    return { mode: "build", design: "", files: [{ name: "index.html", action: "new", job: "the whole program in this one file: page, styling and working behaviour" }], read: [] };
  }
  if (QUESTION.test(r) || SITE_WORDS.test(r) || WANTS_SEPARATE_FILES.test(r) || !(BUILD_WORDS.test(r) || WORLD_WORDS.test(r) || ARCADE_WORDS.test(r)) || !GAME_OR_TOOL.test(r)) return null;
  // a game is named after itself; the page of a tested starting point (snake, tic-tac-toe...) keeps the usual name
  const named = (GAME_WORDS.test(r) || ARCADE_WORDS.test(r)) && !skeletonFor(r) ? gameFileName(r) : "index.html";
  return { mode: "build", design: "", files: [{ name: named, action: "new", job: "the whole program in this one file: page, styling and working behaviour" }], read: [] };
}

const CHANGE_WORDS = /\b(make|add|change|fix|remove|delete|replace|rename|update|increase|decrease|speed|slow|set|turn|put|move|show|hide|use|enable|disable|give|let|allow|include|implement|create|spawn|insert|apply|chang\w*|cache|active\w*)\b/i;

const BUG_WORDS = /\b(doesn['’]?t|does not|don['’]?t|do not|isn['’]?t|is not|won['’]?t|can['’]?t|cannot|not working|broken|bugg?y?|crash\w*|errors?|fail\w*|stuck|freez\w*|frozen|blank|empty|glitch\w*|wrong|nothing (?:happens|works|moves|shows|appears)|no (?:button|sound|score|game|movement)|invisible)\b/i;

/** A message that asks for the files to change: an order, or a report that something does not work. Not a question. */
const POINTED_PARTS = /^\s*\[The user pointed at these parts of "/;
export const looksLikeChange = (request: string) => POINTED_PARTS.test(request) || (!QUESTION.test(request) && (CHANGE_WORDS.test(request) || BUG_WORDS.test(request)));

/** The file a change is most likely about when the plan did not say: the script for behaviour, the stylesheet for looks, else the page. */
export function guessFile(names: string[], request: string): string | undefined {
  const by = (re: RegExp) => names.find((n) => re.test(n));
  const looks = /\b(colou?r|font|style|size|background|margin|padding|border|theme|dark|animation|bigger|smaller)\b/i.test(request);
  if (looks && by(/\.css$/i)) return by(/\.css$/i);
  return by(/\.m?js$/i) ?? by(/\.html?$/i) ?? names[0];
}

const FILE_NAME = /^[\w][\w .-]{0,38}\.[a-z0-9]{1,5}$/i;
/** Office files: zips, never written as raw text by a file writer. */
export const OFFICE_FILE = /\.(pptx|docx|xlsx)$/i;
const cleanName = (s: string) => s.trim().replace(/^[`"'*]+|[`"'*]+$/g, "").replace(/^\.?\/+/, "").split("/").pop() ?? "";

/** The planner's reply as a plan. Lenient: a reply that is not in the format at all gets a sensible default from the request. */
export function parsePlan(reply: string, existing: string[], request = ""): Plan {
  const have = new Map(existing.map((n) => [n.toLowerCase(), n]));
  const files: PlanFile[] = [];
  const read: Plan["read"] = [];
  let mode: Plan["mode"] | null = null;
  let design = "";
  for (const raw of reply.split("\n")) {
    const line = raw.replace(/^\s*(?:[-*•>]|\d+[.)])\s*/, "");
    const m = /^mode\s*:\s*(build|answer)/i.exec(line);
    if (m) { mode = m[1].toLowerCase() as Plan["mode"]; continue; }
    const d = /^design\s*:\s*(.+)$/i.exec(line);
    if (d) { design = d[1].trim().slice(0, 300); continue; }
    const f = /^file\s*:\s*([^|]+?)\s*\|\s*(new|edit|create|change|modify|update)\s*\|?\s*(.*)$/i.exec(line);
    if (f) {
      const name = cleanName(f[1]);
      if (!FILE_NAME.test(name) || files.some((x) => x.name.toLowerCase() === name.toLowerCase())) continue;
      const exists = have.get(name.toLowerCase());
      files.push({ name: exists ?? name, action: exists ? "edit" : "new", job: f[3].trim().slice(0, 240) || "as asked" });
      continue;
    }
    const r = /^read\s*:\s*([^(]+?)\s*(?:\(([^)]*)\))?\s*$/i.exec(line);
    if (r) {
      const name = have.get(cleanName(r[1]).toLowerCase());
      if (name && !read.some((x) => x.name === name)) read.push({ name, spots: (r[2] ?? "").split(/[,;]/).map((x) => x.trim()).filter(Boolean) });
    }
  }
  // an explicit "Mode: answer" wins over stray File lines: a question never turns into files
  if (files.length && mode !== "answer") return { mode: "build", design, files: collapseSmall(files, design, request, existing).slice(0, MAX_PLAN_FILES), read: [] };
  if (mode === "answer" || (mode === null && existing.length)) return { mode: "answer", design: "", files: [], read: read.slice(0, 3) };
  if (!existing.length && BUILD_WORDS.test(request)) {
    // no plan came back: a web request still gets the usual three files
    if (WEB_WORDS.test(request)) {
      const one = GAME_OR_TOOL.test(request) && !SITE_WORDS.test(request) && !WANTS_SEPARATE_FILES.test(request);
      const base: PlanFile[] = one ? [{ name: "index.html", action: "new", job: "everything the user asked for, in this one file: page, styling and working behaviour" }]
        : [{ name: "index.html", action: "new", job: "the page the user asked for" }, { name: "style.css", action: "new", job: "all the styling" }];
      if (!one && (BEHAVIOUR_WORDS.test(request) || WANTS_SEPARATE_FILES.test(request))) base.push({ name: "script.js", action: "new", job: "the behaviour the user asked for" });
      return { mode: "build", design: "", files: base, read: [] };
    }
    // no usable plan for a request the words say is a program: one file with everything in it, so the request
    // still goes through the construction engine instead of being answered in the chat
    return { mode: "build", design: "", files: [{ name: "index.html", action: "new", job: "everything the user asked for, in this one file: page, styling and working behaviour" }], read: [] };
  }
  return { mode: "answer", design: "", files: [], read: [] };
}
