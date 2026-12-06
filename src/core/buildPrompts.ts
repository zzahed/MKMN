import { VISUAL_OVERVIEW } from "./visualRoute";
import { BLOCK_INSTRUCTIONS } from "./blocks";
import { FileLike } from "./bundle";
import { Skeleton } from "./skeletons";
import { ENGINE_DOC } from "./engine";
import { type PlanFile } from "./buildPlan";
import { kindOfFile, shown, clip } from "./buildContext";

/** What the build tells the sessions that write and change files (rules, writer, editor and locator prompts), and the cleaning of what a writer sends back. */

/** A document can hold the app's drawn blocks: a session that changes one is told so (and how they are written). */
export const docNote = (name: string) => (kindOfFile(name).kind === "markdown" ? `\nThe document may hold drawn blocks (chart, mermaid, kpi, quiz, cards, checklist, sheet, tables, formulas); keep the ones that are there, and add one where a figure says it better than words.\n${VISUAL_OVERVIEW}\n${BLOCK_INSTRUCTIONS}` : "");

export const RULES = "Everything is inline or in the project's own files: no network, no CDN, no external images or fonts (draw with canvas, SVG or CSS). No eval.";

export const SPEC_INSTRUCTIONS = [
  "You write the rules of a small program before anyone codes it. You never write code.",
  "Reply with 5 to 8 short lines, one rule each, with concrete values: the screen or board and its size, the controls, how things move or change and how fast, what happens on a win, a loss or a collision, how the score or result is shown, how to start again.",
  "Only rules the user's request needs. No title, no introduction, no code."
].join("\n");

export const specPrompt = (request: string, file: PlanFile) => `The user asked:\n${clip(request.trim(), 1500)}\n\nThe program will be one file, ${file.name}: ${file.job}\n\nWrite its rules now.`;

/** The rules as lines, cleaned of bullets and numbering, or "" when the reply holds none. */
export function cleanSpec(reply: string): string {
  const lines = reply.replace(/<think>[\s\S]*?<\/think>/g, "").split("\n").map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim()).filter((l) => l.length > 6 && !/^```/.test(l));
  return lines.slice(0, 8).map((l) => `- ${l.slice(0, 220)}`).join("\n");
}

export function writerInstructions(file: PlanFile, plan: PlanFile[], extra: { skeleton?: boolean; spec?: boolean; engine?: boolean } = {}): string {
  const hasCss = plan.some((f) => /\.css$/i.test(f.name));
  const hasJs = plan.some((f) => /\.m?js$/i.test(f.name));
  const kind = kindOfFile(file.name);
  const per = kind.kind === "html"
    ? [hasCss ? `Link the stylesheet with <link rel="stylesheet" href="${plan.find((f) => /\.css$/i.test(f.name))!.name}"> in the head and write no <style> block.` : "Put the styling in a <style> block in the head.",
      hasJs ? `Load the script with <script src="${plan.find((f) => /\.m?js$/i.test(f.name))!.name}"></script> just before </body> and write no inline <script>.` : "Put the behaviour in a <script> block just before </body>.",
      hasJs ? "Give every element the style or the script needs an id or a class. Structure and content only."
        : "This one file is the whole program: it must work as soon as it is opened. Write all of it, complete: no placeholder, no TODO, no \"add the rest here\". For a game that means the loop (requestAnimationFrame or setInterval), keyboard input, movement, collisions, score, game over and a way to restart, all wired to the elements you wrote."].join(" ")
    : kind.language === "css" ? "Style the ids and classes listed under the page's interface, nothing else; do not invent markup. Make it look good: spacing, colours, readable type."
      : kind.language === "javascript" ? "This is a plain script, not a module: never write import or export. The script runs after the page is loaded: use only the ids and classes listed under the page's interface, and never assume an element exists that is not listed. Do not wait for DOMContentLoaded."
        : kind.kind === "markdown" ? `It is a document: write it finished and well organised (headings, short paragraphs, lists). Where a figure, a diagram, a table, a quiz or a formula says it better than words, put a drawn block right there in the text instead of describing it, and never draw one with HTML or SVG.\n${VISUAL_OVERVIEW}\n${BLOCK_INSTRUCTIONS}`
        : "";
  const lead = extra.skeleton ? "You are given a working program that was tested. Start from it: keep everything that works exactly as it is and change only what the user's request asks for. " : extra.spec ? "Follow the rules you are given to the letter. " : "";
  const engine = extra.engine ? "The page uses a small game engine that is loaded for you: `Game.run({...})` plays the things and rules it is given (loop, keys, mouse, movement, collisions, score, lives and restart are done). Write the game the user asked for in the form of the examples you are given: a Game.run call with its things and its rules, with the things, numbers and rules that game needs. The examples are other games, only there to show the form. Write no loop, no key handling and no collision code, and do not write the engine. Speeds are in pixels per second.\n" + ENGINE_DOC + "\n" : "";
  return `You write exactly one file: ${file.name}. ${lead}${engine}Reply with the complete raw content of that file and nothing else: no explanation, no code fence, no <artifact> tag. ${per} ${RULES}`;
}

export function writerPrompt(request: string, plan: PlanFile[], file: PlanFile, done: FileLike[], room: number, design = "", extra: { spec?: string; skeleton?: Skeleton; example?: string } = {}): string {
  const others = plan.filter((f) => f.name !== file.name).map((f) => `- ${f.name}: ${f.job}`).join("\n");
  const context = done.length ? `\nWhat is already written:\n${done.map((f) => shown(f, room)).join("\n\n")}\n` : "";
  const rules = extra.spec ? `\nThe rules the program must follow (decided before coding):\n${extra.spec}\n` : "";
  const example = extra.example ? `\nHow a game is written with the engine, shown with other games (use only their form: the user's game is its own, with its own things, rules and look):\n${extra.example}\n` : "";
  const start = extra.skeleton ? `\nA working ${extra.skeleton.name} program, tested${file.name ? ` (this is its ${file.name}` : " ("}; adapt it to the request and send the complete adapted file):\n${extra.skeleton.html.replace(/\s+$/, "")}\n` : "";
  return `The user asked:\n${clip(request.trim(), 2500)}\n${design ? `\nDesign shared by every file: ${design}\n` : ""}\nThe project:\n- ${file.name} (yours): ${file.job}\n${others}\n${context}${rules}${example}${start}\n${extra.skeleton ? `Send the complete ${file.name}, adapted, now.` : `Write ${file.name} now.`}`;
}

/** A page that was cut off before its end still has to be a page. */
export function closeHtml(html: string): string {
  let out = html.replace(/\s+$/, "");
  if (!/<\/body\s*>/i.test(out)) out += "\n</body>";
  if (!/<\/html\s*>/i.test(out)) out += "\n</html>";
  return `${out}\n`;
}

/** The number of the slide a request is about ("on slide 3", "slide 2", "the 4th slide"); null when it names none. */
export function slideNumberOf(text: string): number | null {
  const m = /\b(?:slide|page)\s*(?:no\.?\s*)?#?(\d{1,2})\b/i.exec(text) ?? /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:slide)\b/i.exec(text);
  const n = m ? Number(m[1]) : 0;
  return n >= 1 ? n : null;
}

/** The text of slide `n` of a deck (the parts between lines of ---, the Theme line before the first slide not counted), with what comes before and after it, so that `before + text + after` is the deck. */
export function slideSpan(content: string, n: number): { before: string; text: string; after: string } | null {
  const spans: [number, number][] = [];
  let at = 0;
  for (const m of content.matchAll(/^[ \t]*---+[ \t]*$/gm)) { spans.push([at, m.index!]); at = m.index! + m[0].length; }
  spans.push([at, content.length]);
  const slides = spans.filter(([a, b]) => { const t = content.slice(a, b); return t.trim() && !(/^\s*Theme:/i.test(t) && !/^#/m.test(t)); });
  const pick = slides[n - 1];
  return pick ? { before: content.slice(0, pick[0]), text: content.slice(pick[0], pick[1]), after: content.slice(pick[1]) } : null;
}

export const EDITOR_INSTRUCTIONS = [
  "You change one file. You get the job and the part of the file that matters. Change only that, and keep everything else as it is.",
  "Reply with edit blocks and nothing else, with lines copied exactly from the file shown:",
  '<edit file="exact file name">',
  "<<<<<<< SEARCH",
  "the old lines",
  "=======",
  "the new lines",
  ">>>>>>> REPLACE",
  "</edit>",
  "Several blocks are fine; keep each SEARCH short (2 to 6 lines) but unique. To add something, SEARCH for a neighbouring line and REPLACE with that line plus the new ones.",
  RULES
].join("\n");

export const LOCATOR_INSTRUCTIONS = [
  "You only see a map of a file (its landmarks and the line each starts on), not its code. Say where a change goes.",
  "Reply with exactly one line: Where: <1 to 4 landmark names or line ranges from the map, separated by commas>"
].join("\n");

export function editorPrompt(request: string, file: FileLike, job: string, pieces: string, contract: string): string {
  return `The user asked:\n${clip(request.trim(), 1500)}\n\nChange to make in ${file.title}: ${job}\n${contract ? `\nThe other files of the project share this (keep it consistent):\n${contract}\n` : ""}\nThe part of the file that matters:\n${pieces}\n\nMake it with edit blocks. The old lines must be copied exactly from the part above; touch nothing else.`;
}

// ------------------------------------------------------------------ cleaning what a writer sends

/**
 * The file out of a writer's reply so far. Writers are told to send the raw file but often add a code fence or an
 * <artifact> tag. While streaming, a trailing piece that might be the start of a closing marker is held back.
 */
export function cleanFile(raw: string, final: boolean): string {
  let t = raw.replace(/^\s*\n/, "");
  const open = /^\s*<artifact\b[^>]*>\s*\n?/i.exec(t);
  if (open) t = t.slice(open[0].length);
  const fence = /^\s*```[\w+#.-]*[ \t]*\n?/.exec(t);
  if (fence) t = t.slice(fence[0].length);
  const closeAt = t.search(/\n?\s*(?:<\/artifact>|```)\s*(?:\n|$)/);
  if (closeAt >= 0 && (final || /(?:<\/artifact>|```)/.test(t))) t = t.slice(0, closeAt);
  else if (!final) {
    for (const marker of ["</artifact>", "```"]) {
      for (let k = Math.min(marker.length - 1, t.length); k > 0; k--) {
        if (marker.startsWith(t.slice(-k)) && /(^|\n)\s*$/.test(t.slice(0, -k))) { t = t.slice(0, -k); break; }
      }
    }
  }
  return final ? t.replace(/\s+$/, "") + "\n" : t;
}

/** A rewrite is kept only when it changed the file, did not cut it short and did not leave an elision in place of code. */
export function rewriteIsSound(before: string, after: string): boolean {
  if (!after.trim() || after.trim() === before.trim()) return false;
  if (after.length < before.length * 0.6) return false;
  const elision = /(?:rest|remainder|remaining) of (?:the )?(?:code|file|script|styles?)|\.\.\.\s*(?:existing|unchanged|same|previous)|(?:existing|unchanged) code (?:here|remains)/i;
  return !(elision.test(after) && !elision.test(before));
}
