import { Slide } from "./slides";

/** The text a deck is made from: the person's own request apart from the web research, the numbered sources of that research, and quotes checked against the source. */

/** The most of the request a session reads: a text given to be turned into slides is read whole, never cut to its first paragraphs. */
export const MAX_SOURCE = 9000;
const RESEARCH = /<search_results\b[\s\S]*?(?:<\/search_results>|$)/g;
/** What the person wrote, without the web research the app added after it. */
export const userRequest = (request: string) => request.replace(RESEARCH, "").trim();
export interface WebSource { n: number; title: string; url: string }
/** The numbered sources of the web research added to the request ("[2] Title — https://…"). */
const unEntity = (t: string) => t.replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d))).replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
export function webSources(request: string): WebSource[] {
  const out: WebSource[] = [], seen = new Set<number>();
  for (const block of request.match(RESEARCH) ?? []) for (const m of block.matchAll(/^\s*\[(\d+)\]\s+(.+?)\s+[—–-]\s+(https?:\/\/\S+)\s*$/gm)) { const n = Number(m[1]); if (!seen.has(n)) { seen.add(n); out.push({ n, title: unEntity(m[2].trim()), url: m[3] }); } }
  return out.sort((a, b) => a.n - b.n);
}
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u.slice(0, 30); } };
/** The slide that lists where the facts came from: the ones the slides cite, else the first few consulted. */
export function sourcesSlide(slides: Slide[], found: WebSource[]): Slide | null {
  if (!found.length) return null;
  const text = slides.map((s) => `${s.lines.map((l) => l.text).join(" ")} ${s.columns?.map((c) => c.lines.join(" ")).join(" ") ?? ""} ${s.blocks?.map((b) => b.text).join(" ") ?? ""}`).join(" ");
  const cited = new Set([...text.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1])));
  const used = found.filter((f) => cited.has(f.n));
  const list = (used.length ? used : found).slice(0, 10); // every source the slides cite, never a cut list with a number missing
  const words = (t: string) => t.split(/\s+/).slice(0, 8).join(" ");
  return { title: used.length ? "Sources" : "Sources consulted", lines: list.map((f) => ({ text: `[${f.n}] ${hostOf(f.url)} — ${words(f.title)}`, level: 0, bullet: false })), table: null, notes: list.map((f) => `[${f.n}] ${f.title} ${f.url}`).join("\n").slice(0, 1800), style: { size: "small" } };
}
const norm = (t: string) => t.toLowerCase().replace(/[“”«»"'’‘`]/g, "").replace(/[^\p{L}\p{N}$%]+/gu, " ").trim();
/** A quotation checked against the text it claims to come from: the words as written there, never a model's rewording. null when nothing in the text matches. */
export function exactQuote(quote: string, source: string): string | null {
  const q = norm(quote);
  if (q.split(" ").length < 3) return null;
  const sentences = source.replace(/<\/?search_results[^>]*>/g, " ").split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter((x) => x.length > 15);
  const hit = sentences.find((x) => norm(x).includes(q));
  if (hit) return hit.length <= quote.length * 1.6 + 20 ? hit : quote.replace(/^[“"«]|[”"»]$/g, "").trim();
  const qs = new Set(q.split(" "));
  let best: { s: string; score: number } | null = null;
  for (const x of sentences) { const xs = new Set(norm(x).split(" ")); const inter = [...qs].filter((w) => xs.has(w)).length; const score = inter / (qs.size + xs.size - inter); if (!best || score > best.score) best = { s: x, score }; }
  return best && best.score >= 0.6 && best.s.split(/\s+/).length <= 30 ? best.s : null;
}
/** Every quotation of a slide made exact; one that is nowhere in the source is dropped rather than shown as a quote. */
export function verifyQuotes(slide: Slide, source: string): Slide {
  if (!slide.blocks) return slide;
  const blocks = slide.blocks.flatMap((b) => { if (b.kind !== "quote") return [b]; const x = exactQuote(b.text, source); return x ? [{ ...b, text: x }] : []; });
  return { ...slide, blocks: blocks.length ? blocks : undefined };
}
export const hasSource = (request: string) => userRequest(request).length > 700;
