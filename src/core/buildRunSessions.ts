import type { BuildStage, ChatEvent, ChatMessage, ChatStats, WriterRole } from "../shared/types";
import { withAnswer } from "./chat";
import type { FileLike } from "./bundle";
import { Range, errorLines, excerpts } from "./focus";
import { applyEdits, parseReply, rawFile, REPAIR_INSTRUCTIONS, repairPrompt } from "./review";
import { quickErrors } from "./codecheck";
import { artifactsIn } from "./artifacts";
import { artifactText } from "./buildContext";
import { EDITOR_INSTRUCTIONS, editorPrompt, cleanFile } from "./buildPrompts";
import { plural } from "./buildChecks";
import { headOf, liveOf, outputCap, userOf, type RunContext } from "./buildRunContext";

/**
 * The sessions a build runs, each one seen while it works: a whole file shown in its panel as it comes, a stage whose note counts
 * the lines, any other helper whose words scroll in the strip, a unit of the construction engine, and the mending of a file from a
 * list of problems.
 */

/** A whole file written by a session, shown as it comes: the file's panel fills while the session works. Returns the raw reply. */
export async function* writeLive(c: RunContext, sid: string, msgs: ChatMessage[], role: WriterRole | undefined, before: string, head: string): AsyncGenerator<ChatEvent, string> {
  const { o, add, counting, counted, recordCall, aborted } = c;
  let raw = "";
  let last = 0;
  const began = Date.now();
  let stats: ChatStats | null = null;
  let failure = "";
  try {
    for await (const ev of o.stream(sid, msgs, true, role)) {
      if (ev.type === "done") { add(ev.stats); stats = ev.stats; }
      if (ev.type !== "answer" && ev.type !== "retract") continue;
      raw = withAnswer(raw, ev);
      counting(raw);
      if (Date.now() - last < 150) continue; // often, so the panel gets small steady pieces to smooth, not bursts of lines
      last = Date.now();
      const partial = cleanFile(raw, false);
      if (partial.trim()) { c.text = before + head + partial; yield { id: o.id, type: "replace", text: c.text }; }
    }
  } catch (e) {
    if (o.signal?.aborted) throw e;
    failure = (e as Error).message;
    throw e;
  }
  finally { counted(); recordCall(sid, msgs, raw, "", began, stats, role, failure || undefined); }
  aborted();
  return raw;
}

/**
 * A session whose work is seen while it happens: the stage note says what it is doing and how far it is (thinking for so many
 * seconds, so many lines written), refreshed every second, so a slow model never looks stuck.
 */
export async function* shown(c: RunContext, sid: string, msgs: ChatMessage[], role: WriterRole | undefined, st: BuildStage, base: string, schema?: object): AsyncGenerator<ChatEvent, string> {
  const { o, add, ctl, counting, counted, aborted, run } = c;
  let reply = "", thought = 0, last = 0, think = "";
  const t0 = Date.now();
  const skipAt = ctl().n;
  for await (const ev of o.stream(sid, msgs, true, role, schema)) {
    if (ctl().n > skipAt) break;
    if (ev.type === "done") add(ev.stats);
    if (ev.type === "thinking") { thought += ev.text.length; think += ev.text; }
    reply = withAnswer(reply, ev);
    counting(reply, think);
    if (Date.now() - last > 400) {
      last = Date.now();
      c.live = liveOf(reply, think);
      const secs = Math.round((Date.now() - t0) / 1000);
      st.note = reply ? `${base} · ${plural(reply.split("\n").length, "line")} so far` : thought ? `${base} · thinking, ${secs}s` : `${base} · waiting for the model, ${secs}s`;
      yield run("running");
    }
  }
  c.live = "";
  counted();
  aborted();
  return reply;
}

/** The shape of a line with its numbers taken out: `const lives3 = lives2;` and `const lives4 = lives3;` are the same line. */
const shape = (l: string) => l.trim().replace(/\d+/g, "#");
/** A session that only repeats itself: a long stretch of one pattern, or many lines that are the same few lines with other numbers (a 4B writes `const x2 = x1; const x3 = x2;` until its limit). */
const runaway = (t: string) => {
  if (t.length < 1500) return false;
  if ((/(.{2,100}?)\1+$/s.exec(t.slice(-1500))?.[0].length ?? 0) >= 1200) return true;
  const rows = t.split("\n").map((l) => l.trim()).filter((l) => l.length > 12).slice(-40);
  return rows.length >= 40 && new Set(rows.map(shape)).size <= 8;
};
/** What a runaway session wrote, up to where one line shape came back for the fifth time: the rest is the loop. */
const trimRunaway = (t: string) => {
  // counted only inside the looping tail (the last 40 long lines runaway() judged): a drawing that
  // repeats `ctx.fillRect(x+10, y, 8, 8);` five times on purpose before the loop is not cut there
  const lines = t.split("\n");
  const starts: number[] = [];
  let pos = 0;
  for (const l of lines) { starts.push(pos); pos += l.length + 1; }
  const long = lines.map((l, i) => ({ l, i })).filter((x) => x.l.trim().length > 12);
  const from = long.length > 40 ? long[long.length - 40].i : 0;
  const seen = new Map<string, number>();
  for (let i = from; i < lines.length; i++) {
    const k = shape(lines[i]);
    if (k.length > 12) { const n = (seen.get(k) ?? 0) + 1; seen.set(k, n); if (n >= 5) return t.slice(0, starts[i]).trimEnd(); }
  }
  return t;
};
/** A planning question is answered in short lines; a long reply with none of them is an essay that only costs minutes. The length itself is bounded by outputCap on the line above. */
const essay = (sid: string, t: string) => /:(Structure|Style|Conventions|Wiring( \(review\))?|Shared|Screen|Actions|Calculations|Scenarios):\d+$/.test(sid) && t.length > 2500 && !/^[^\n|]{3,80}\|[^\n|]+\|/m.test(t);
/** Any other helper session: its words scroll in the strip while it works, whatever it writes. */
export async function* helper(c: RunContext, sid: string, msgs: ChatMessage[], role?: WriterRole, schema?: object, onText?: (text: string) => void): AsyncGenerator<ChatEvent, string> {
  const { o, add, ctl, counting, counted, recordCall, aborted, run } = c;
  let reply = "", last = 0, think = "", judgedAt = 0;
  const skipAt = ctl().n, began = Date.now();
  let stats: ChatStats | null = null, failure = "";
  try {
    for await (const ev of o.stream(sid, msgs, true, role, schema)) {
      if (ev.type === "done") { add(ev.stats); stats = ev.stats; }
      if (ev.type === "thinking") think += ev.text;
      reply = withAnswer(reply, ev);
      counting(reply, think);
      onText?.(reply);
      if (sid.includes(":Drawing ")) c.artDraft = reply.slice(Math.max(0, reply.lastIndexOf("<svg")));
      if (Date.now() - last > 400) { last = Date.now(); c.live = liveOf(reply, think); yield run("running"); }
      // a short piece of a page of blocks that runs away (the same row again and again, or far too long) is cut off here: what came is mended and the build goes on
      // the loop test is a backtracking pattern over 1500 characters: judged once per 200 new characters, not on every piece
      const loops = reply.length - judgedAt >= 200 && (judgedAt = reply.length, runaway(reply));
      if (sid.includes(":x:") && (loops || think.length > 8000 || reply.length > outputCap(sid, userOf(msgs)) || essay(sid, reply))) { if (/:Units?: /.test(sid) && loops) reply = trimRunaway(reply); break; }
      if (ctl().n > skipAt) break;
    }
  } catch (e) { failure = (e as Error).message; throw e; }
  finally { c.live = ""; c.artDraft = ""; counted(); recordCall(sid, msgs, reply, think, began, stats, role, failure || undefined); }
  aborted();
  return reply;
}

/** A session of the construction engine: when it writes a unit, the unit's code is shown in the panel while it comes. */
export async function* unitAsk(c: RunContext, sid: string, msgs: ChatMessage[], role: WriterRole | undefined, schema: object | undefined, label: string, onText?: (text: string) => void): AsyncGenerator<ChatEvent, string> {
  const name = /^Units?: ([^\s(,]+)/.exec(label)?.[1];
  try {
    return yield* helper(c, sid, msgs, role, schema, (t) => {
      if (name) c.activeUnit = { name, label: label.replace(/^Units?: /, ""), code: t.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, "").replace(/^\s*```\w*\n?/, "").replace(/\n?```[\s\S]*$/, "").trim().slice(-12000) };
      onText?.(t);
    });
  } finally { c.activeUnit = null; }
}

/** A whole file written by a session, shown in its panel while it comes; the file goes back to what it was when the session ends. */
export async function* rewriteShown(c: RunContext, file: FileLike, sid: string, msgs: ChatMessage[], role: WriterRole | undefined): AsyncGenerator<ChatEvent, string> {
  const { o, add, counting, counted, aborted } = c;
  const at = artifactsIn(c.text).map((a) => a.title.toLowerCase()).lastIndexOf(file.title.toLowerCase());
  const m = at >= 0 ? [...c.text.matchAll(/<artifact(?:\s[^>]*)?>[\s\S]*?<\/artifact>/g)][at] : undefined;
  if (!m || m.index === undefined) {
    let raw = "";
    for await (const ev of o.stream(sid, msgs, true, role)) { if (ev.type === "done") add(ev.stats); raw = withAnswer(raw, ev); counting(raw); }
    counted();
    aborted();
    return raw;
  }
  const keep = c.text;
  const reply = yield* writeLive(c, sid, msgs, role, c.text.slice(0, m.index), headOf(file.title));
  c.text = keep;
  yield { id: o.id, type: "replace", text: c.text };
  return reply;
}

/**
 * Mends a file from a list of problems. First the short way: edit blocks on the lines the problems name (a few seconds of
 * writing); only when those do not apply or make the file worse, the whole file again, shown while it is written.
 * Returns the new content, or null when nothing usable came back.
 */
export async function* mend(c: RunContext, owner: FileLike, problems: string[], others: string, sid: string, st: BuildStage, base: string, role?: WriterRole): AsyncGenerator<ChatEvent, string | null> {
  const { o, request, current, run } = c;
  const count = (content: string) => quickErrors({ title: owner.title, kind: owner.kind, language: owner.language, content }, [...current.values()].filter((f) => f.kind === "html").map((f) => f.content)).length;
  const lines = errorLines(problems);
  const whole = owner.content.length <= o.maxChars * 0.5;
  const pieces = whole ? artifactText(owner) : excerpts(owner.content, lines.length ? lines.map((l): Range => [Math.max(1, l - 15), l + 15]) : [[1, 80]], Math.max(1500, Math.floor(o.maxChars * 0.5)));
  const ask: ChatMessage[] = [{ role: "system", content: EDITOR_INSTRUCTIONS }, { role: "user", content: editorPrompt(request, owner, `fix these problems:\n${problems.map((p) => `- ${p}`).join("\n")}`, pieces, others) }];
  const reply = yield* shown(c, sid, ask, role, st, `${base} · writing the edit`);
  const done = applyEdits(owner.content, parseReply(reply).edits);
  if (done.applied && done.content !== owner.content && count(done.content) <= count(owner.content)) return done.content;
  st.note = `${base} · rewriting the whole file`;
  yield run("running");
  const full = yield* rewriteShown(c, owner, `${sid}:rewrite`, [{ role: "system", content: REPAIR_INSTRUCTIONS }, { role: "user", content: repairPrompt(request, owner, problems, others) }], role);
  const fixed = full ? rawFile(full, owner.language) : "";
  return fixed || null;
}
