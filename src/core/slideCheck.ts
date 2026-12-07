import { type Slide, plain } from "./slideSource";
import { type Laid, short } from "./slidePrims";

/** Problems a layout can see before a slide is drawn (limits of the plan, text that cannot fit), and trimming a slide to those limits. */

/** What is wrong with a slide before it is drawn (limits of the plan, text that cannot fit). */
export const LIMITS = { titleWords: 9, titleChars: 70, bullets: 6, bulletWords: 14, notesWords: 60 };
export function slideProblems(s: Slide, laid?: Laid): string[] {
  const out: string[] = [];
  const words = (x: string) => plain(x).trim().split(/\s+/).filter(Boolean).length;
  if (!s.title) out.push("The slide has no title (a line starting with #).");
  else if (words(s.title) > LIMITS.titleWords || s.title.length > LIMITS.titleChars) out.push(`The title is too long (${words(s.title)} words): at most ${LIMITS.titleWords} words.`);
  const b = s.lines.filter((l) => l.bullet || s.lines.length > 1);
  if (s.lines.length > LIMITS.bullets) out.push(`Too many lines (${s.lines.length}): at most ${LIMITS.bullets}.`);
  const long = b.filter((l) => words(l.text) > LIMITS.bulletWords);
  if (long.length) out.push(`${long.length} line(s) are too long: at most ${LIMITS.bulletWords} words each, for example "${short(plain(long[0].text), 50)}".`);
  if (s.blocks?.some((b) => words(b.text) > 30)) out.push("A text block is too long: at most 30 words.");
  if (s.stats?.some((x) => x.value.length > 10 || words(x.label) > 6)) out.push("A figure is too long: a value of 10 characters at most (\"$27.6bn\") and a label of 6 words at most.");
  if (s.columns?.some((c) => c.lines.length > 3 || c.lines.some((l) => words(l) > 10) || words(c.head) > 4)) out.push("A column is too long: a heading of 4 words at most, 3 lines of 10 words at most.");
  if (words(s.notes) > LIMITS.notesWords) out.push(`The notes are too long: at most ${LIMITS.notesWords} words.`);
  if (laid) out.push(...laid.overflow);
  return out;
}

/** The last resort when a model could not keep to the limits: cut the slide down so it fits. */
const DANGLING = /^(?:a|an|the|of|in|on|at|to|for|from|with|by|and|or|but|as|than|that|which|who|its|their|his|her|is|are|was|were)$/i;
/** A phrase cut to at most `n` words at a place where a thought ends (a comma, a semicolon, a linking word), never in the middle of one and never with "…". */
export function clipPhrase(x: string, n: number): string {
  const text = x.trim().replace(/\s+/g, " ");
  const w = text.split(" ");
  if (w.length <= n) return text;
  const head = w.slice(0, n);
  // the last clause boundary inside the limit, when it keeps at least half of it
  for (let i = head.length - 1; i >= Math.floor(n / 2); i--) {
    if (/[,;:]$/.test(head[i]) || (i + 1 < w.length && /^(?:while|which|but|and|as|because|so|with|after|when|where|car)$/i.test(w[i + 1]))) return head.slice(0, i + 1).join(" ").replace(/[,;:]$/, "");
  }
  while (head.length > 1 && DANGLING.test(head[head.length - 1].replace(/[^\p{L}]/gu, ""))) head.pop();
  return head.join(" ").replace(/[,;:]$/, "");
}

/** A slide brought within the limits by shortening phrases at a natural place. */
export function trimSlide(s: Slide): Slide {
  const cut = clipPhrase;
  return { ...s, title: cut(s.title, LIMITS.titleWords), lines: s.lines.slice(0, LIMITS.bullets).map((l) => ({ ...l, text: cut(l.text, LIMITS.bulletWords) })), notes: cut(s.notes, LIMITS.notesWords),
    blocks: s.blocks?.map((b) => ({ ...b, text: cut(b.text, 30) })),
    stats: s.stats?.map((x) => ({ value: x.value.slice(0, 10), label: cut(x.label, 6) })),
    timeline: s.timeline?.slice(0, 7).map((x) => ({ when: x.when.slice(0, 12), what: cut(x.what, 7) })),
    columns: s.columns?.map((c) => ({ head: cut(c.head, 4), lines: c.lines.slice(0, 3).map((l) => cut(l, 10)) })) };
}
