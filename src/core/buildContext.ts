import type { ArtifactKind, ChatMessage } from "../shared/types";
import { parseSegments } from "./artifacts";
import { FileLike, linkedFiles } from "./bundle";
import { Skeleton } from "./skeletons";
import { outline, outlineText } from "./focus";
import { stripEdits } from "./review";
import { inlineScripts } from "./codecheck";
import { stripSubagents } from "./agents";
import { type PlanFile } from "./buildPlan";

/** What the build's sessions get to see of the files: their kind, their stubs, what they share with each other, and the planner's question. */

export function kindOfFile(name: string): { kind: ArtifactKind; language: string } {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  if (ext === "html" || ext === "htm") return { kind: "html", language: "html" };
  if (ext === "svg") return { kind: "svg", language: "svg" };
  if (ext === "md") return { kind: "markdown", language: "markdown" };
  const lang: Record<string, string> = { js: "javascript", mjs: "javascript", ts: "typescript", py: "python", css: "css", json: "json", sh: "bash", ps1: "powershell", rs: "rust", cs: "csharp", cpp: "c++", yml: "yaml", yaml: "yaml", sql: "sql", txt: "text" };
  return { kind: "code", language: lang[ext] ?? (ext || "text") };
}

export const artifactText = (f: FileLike) =>
  `<artifact type="${f.kind}"${f.kind === "code" ? ` language="${f.language}"` : ""} title="${f.title.replace(/"/g, "'")}">\n${f.content.replace(/\s+$/, "")}\n</artifact>`;

/** A file as one line: what it is and what is in it. This is all the main session keeps of a file. */
export function stub(f: FileLike): string {
  const spots = outline(f.content).slice(0, 8).map((s) => s.name).join(", ");
  return `[file "${f.title}" — ${f.kind === "code" ? f.language : f.kind}, ${f.content.split("\n").length} lines${spots ? `; contains ${spots}` : ""}]`;
}

/** The conversation with every file reduced to its stub: the main session keeps talking without carrying the code. */
export function stubHistory(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) => {
    if (m.role !== "assistant" || typeof m.content !== "string") return m;
    const text = parseSegments(stripSubagents(m.content)).map((s) => (s.t === "text" ? s.v : ` ${stub(s)} `)).join("");
    return { ...m, content: stripEdits(text) || "(done)" };
  });
}

export const textOf = (m?: ChatMessage) => (!m ? "" : typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join(""));

const uniq = (xs: string[], max = 60) => [...new Set(xs)].slice(0, max);
const short = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * What a script offers and expects, read from its text without asking a model: the functions with their parameters, the
 * variables that hold its state, the elements it looks for in the page, the events it listens to. This is the contract the
 * other files (and the next part of the same file) must keep, and the part of a file worth keeping when there is no room for all of it.
 */
export function scriptSurface(code: string): string[] {
  const fns: string[] = [];
  const state: string[] = [];
  for (const line of code.split("\n")) {
    if (line.length > 400) continue;
    let m = /^\s{0,2}(?:export\s+)?(?:async\s+)?function\*?\s+([\w$]+)\s*\(([^)]*)\)/.exec(line);
    if (m) { fns.push(`${m[1]}(${short(m[2].replace(/\s+/g, " ").trim(), 40)})`); continue; }
    m = /^\s{0,2}(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\s*\(([^)]*)\)|\(([^)]*)\)\s*=>|([\w$]+)\s*=>)/.exec(line);
    if (m) { fns.push(`${m[1]}(${short((m[2] ?? m[3] ?? m[4] ?? "").replace(/\s+/g, " ").trim(), 40)})`); continue; }
    m = /^\s{0,2}class\s+([\w$]+)/.exec(line);
    if (m) { fns.push(`class ${m[1]}`); continue; }
    m = /^(?:const|let|var)\s+(.*)$/.exec(line);
    if (m) state.push(...[...m[1].matchAll(/(?:^|,)\s*([\w$]+)\s*(?==(?!=)|;|,|$)/g)].map((x) => x[1]));
  }
  const ids = [...code.matchAll(/getElementById\(\s*["']([^"']+)["']\s*\)/g)].map((m) => `#${m[1]}`).concat([...code.matchAll(/querySelector(?:All)?\(\s*["']([#.][\w-]+)["']\s*\)/g)].map((m) => m[1]));
  const events = [...code.matchAll(/addEventListener\(\s*["'](\w+)["']/g)].map((m) => m[1]);
  return [
    fns.length ? `defines: ${uniq(fns).join(", ")}` : "",
    state.length ? `state: ${uniq(state, 30).join(", ")}` : "",
    ids.length ? `looks for: ${uniq(ids, 30).join(" ")}` : "",
    events.length ? `listens to: ${uniq(events, 12).join(", ")}` : ""
  ].filter(Boolean);
}

/** The script of a file: the file itself, or the scripts a page holds. */
export const scriptOf = (f: { kind: string; language: string; content: string }) => (f.kind === "html" ? inlineScripts(f.content).map((s) => s.code).join("\n") : f.content);

/**
 * What a script had that works and a change took away: functions, events it listened to, the keys it handled. A small model that
 * is asked for one change often rewrites the controls on the way ("the arrow keys do not turn any more") and nothing throws,
 * so this is what tells. Anything the request itself names is allowed to go.
 */
export function lostSurface(before: FileLike, after: FileLike, request: string): { names: string[]; lines: number[] } {
  const a = scriptOf(before), b = scriptOf(after);
  if (!a.trim()) return { names: [], lines: [] };
  const sets = (code: string) => {
    const fns = new Set([...(scriptSurface(code).find((l) => l.startsWith("defines: "))?.slice(9).split(/,\s*(?![^()]*\))/) ?? [])].map((x) => x.replace(/\(.*$/, "").replace(/^class /, "")).filter(Boolean));
    const events = new Set([...code.matchAll(/addEventListener\(\s*["'](\w+)["']/g)].map((m) => `the "${m[1]}" listener`));
    const keys = new Set([...code.matchAll(/\b(Arrow(?:Up|Down|Left|Right)|Enter|Escape|Backspace)\b/g)].map((m) => `the ${m[1]} key`));
    return [...fns, ...events, ...keys];
  };
  const have = new Set(sets(b));
  const asked = request.toLowerCase();
  const names = sets(a).filter((n) => !have.has(n) && !asked.includes(n.replace(/^the "?|"? (?:listener|key)$/g, "").toLowerCase()));
  const lines: number[] = [];
  a.split("\n").forEach((l, i) => { if (names.some((n) => { const w = n.replace(/^the "?|"? (?:listener|key)$/g, ""); return l.includes(n.startsWith("the ") ? (n.endsWith("listener") ? `"${w}"` : w) : `${w}(`) || l.includes(`function ${w}`); })) lines.push(i + 1); });
  return { names: [...new Set(names)].slice(0, 8), lines };
}

/** What the files share, as the other files must know it: ids and classes of a page, selectors of a stylesheet, functions of a script. */
export function interfaceOf(f: FileLike): string {
  if (f.kind === "html") {
    const ids = uniq([...f.content.matchAll(/\bid\s*=\s*["']([\w-]+)["']/gi)].map((m) => `#${m[1]}`));
    const classes = uniq([...f.content.matchAll(/\bclass\s*=\s*["']([^"']+)["']/gi)].flatMap((m) => m[1].split(/\s+/).filter(Boolean).map((c) => `.${c}`)));
    const tags = uniq([...f.content.matchAll(/<(canvas|button|input|form|select|textarea|table|ul|ol|nav|header|footer|main|section|article|img|video|audio|svg)\b/gi)].map((m) => m[1].toLowerCase()), 20);
    const links = linkedFiles(f.content);
    const inline = inlineScripts(f.content).flatMap((s) => scriptSurface(s.code)).map((l) => `page script ${l}`);
    const calls = uniq([...f.content.matchAll(/\bon\w+\s*=\s*["']\s*([\w$]+)\s*\(/g)].map((m) => m[1]), 20);
    return [`ids: ${ids.join(" ") || "none"}`, `classes: ${classes.join(" ") || "none"}`, tags.length ? `elements: ${tags.join(", ")}` : "", links.length ? `links: ${links.join(", ")}` : "", calls.length ? `the page calls: ${calls.join(", ")}` : "", ...inline].filter(Boolean).join("\n");
  }
  if (f.language === "css") {
    const sel = uniq([...f.content.matchAll(/(^|\})\s*([^{}@][^{}]*)\{/g)].flatMap((m) => m[2].split(",").map((s) => s.trim())).filter((s) => s && s.length < 60));
    const vars = uniq([...f.content.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]), 20);
    return `selectors: ${sel.join(" | ") || "none"}${vars.length ? `\nvariables: ${vars.join(" ")}` : ""}`;
  }
  if (/^(javascript|js|typescript|ts)$/i.test(f.language)) return scriptSurface(f.content).join("\n") || "defines: nothing named";
  const spots = outline(f.content).slice(0, 40).map((s) => s.name);
  return `defines: ${spots.join(", ") || "nothing named"}`;
}

/** A file for another session: whole when it is small, otherwise its map and what it shares. */
export function shown(f: FileLike, room: number): string {
  if (f.content.length <= room) return artifactText(f);
  return `${outlineText(f.title, f.content)}\n${interfaceOf(f)}\n[the file is long, so only its map is shown]`;
}

export function fileMap(files: FileLike[]): string {
  if (!files.length) return "(no file exists yet)";
  return files.slice(0, 12).map((f) => `- ${f.title} (${f.kind === "code" ? f.language : f.kind}, ${f.content.split("\n").length} lines) ${interfaceOf(f).split("\n")[0].slice(0, 160)}`).join("\n");
}

export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The planner's question: recent talk without code, the files that exist, the request. */
export function plannerPrompt(history: ChatMessage[], files: FileLike[]): string {
  const talk = stubHistory(history).filter((m) => m.role !== "system");
  const request = textOf(talk.at(-1));
  const before = talk.slice(0, -1).slice(-6).map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${clip(textOf(m).replace(/\s+/g, " "), 500)}`).join("\n");
  return `${before ? `Conversation so far (code left out):\n${before}\n\n` : ""}Files that exist:\n${fileMap(files)}\n\nThe user's new request:\n${clip(request, 2500)}\n\nPlan it.`;
}

export const rank = (name: string) => (/\.html?$/i.test(name) ? 0 : /\.css$/i.test(name) ? 1 : /\.m?js$/i.test(name) ? 2 : 3);

/** The part of a starting point that belongs to one file, when the program is planned as page, stylesheet and script. */
export function skeletonFile(s: Skeleton, file: PlanFile, plan: PlanFile[]): Skeleton | null {
  if (!plan.every((f) => /\.(html?|css|m?js)$/i.test(f.name))) return null;
  const css = plan.find((f) => /\.css$/i.test(f.name));
  const js = plan.find((f) => /\.m?js$/i.test(f.name));
  const style = /<style>([\s\S]*?)<\/style>/.exec(s.html)?.[1];
  const script = /<script>([\s\S]*?)<\/script>/.exec(s.html)?.[1];
  const dedent = (t: string) => t.replace(/^\n+/, "").replace(/\s+$/, "").split("\n").map((l) => l.replace(/^ {2}/, "")).join("\n") + "\n";
  const k = kindOfFile(file.name);
  if (k.kind === "html") {
    let h = s.html;
    if (css && style) h = h.replace(/<style>[\s\S]*?<\/style>/, `<link rel="stylesheet" href="${css.name}">`);
    if (js && script) h = h.replace(/<script>[\s\S]*?<\/script>/, `<script src="${js.name}"></script>`);
    return { ...s, html: h };
  }
  if (k.language === "css") return style && css ? { ...s, html: dedent(style) } : null;
  if (k.language === "javascript") return script && js ? { ...s, html: dedent(script) } : null;
  return null;
}
