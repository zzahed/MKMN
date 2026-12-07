import { findTheme, themeFromId } from "./themeGen";
import { LOOK_FONTS } from "./fonts";
import { BG_KINDS, legalize, type BgKind } from "./look";
import { type FigureLang } from "./figures";
import { type Theme, THEMES } from "./slideThemes";

/** A deck's text form read into slides: the slide fields, the per-slide style line, the theme line and its tweaks. */

export interface Slide {
  title: string;
  lines: { text: string; level: number; bullet: boolean }[];
  table: string[][] | null;
  notes: string;
  image?: { caption: string; file: string };
  chart?: ChartKind;
  flow?: string[];
  /** This slide's own look: background, accent colour, fonts, size of the text (hex or a colour name). */
  style?: SlideStyle;
  /** Highlighted text blocks (a key message, a quote) above the rest of the slide. */
  blocks?: { kind: "callout" | "quote"; text: string; by?: string }[];
  /** Big figures in cards ("930bn" over "Trade in 2025"), a row above the rest of the slide. */
  stats?: { value: string; label: string }[];
  /** The named template this slide uses (cover, section, agenda, quote, bignumber, compare, closing); without one the layout follows what the slide holds. */
  layout?: SlideLayout;
  /** Dated events in order (year over a short event), drawn along a line. */
  timeline?: { when: string; what: string }[];
  /** Two or three columns, each a heading and a few short lines (a comparison, parts of a whole); they take the place of the bullets and of the visual. */
  columns?: { head: string; lines: string[] }[];
  /** A diagram (Mermaid) or a chart block the window draws; shown as a picture. */
  figure?: { lang: FigureLang; raw: string };
}
export const SLIDE_LAYOUTS = ["cover", "section", "agenda", "quote", "bignumber", "compare", "closing"] as const;
export type SlideLayout = (typeof SLIDE_LAYOUTS)[number];
export type ChartKind = "bar" | "line" | "pie";
export interface SlideStyle { bg?: string; accent?: string; accent2?: string; font?: string; titleFont?: string; size?: "small" | "large"; bgkind?: BgKind; seed?: number; bg2?: string }

export const FONTS = LOOK_FONTS;
const COLOR_NAMES: Record<string, string> = { red: "DC2626", orange: "EA580C", yellow: "F59E0B", gold: "CA8A04", green: "16A34A", teal: "0D9488", cyan: "0891B2", blue: "2563EB", navy: "1E3A8A", purple: "7C3AED", violet: "7C3AED", pink: "DB2777", brown: "92400E", black: "111111", white: "FFFFFF", gray: "6B7280", grey: "6B7280", cream: "FFF8F0", beige: "F5EBDD", sand: "F5EBDD", charcoal: "1F2937", midnight: "0F172A" };
export function colorOf(v: string): string | undefined {
  const x = v.trim().toLowerCase().replace(/^#/, "");
  if (/^[0-9a-f]{6}$/.test(x)) return x.toUpperCase();
  if (/^[0-9a-f]{3}$/.test(x)) return x.split("").map((c) => c + c).join("").toUpperCase();
  return COLOR_NAMES[x];
}
const fontOf = (v: string): string | undefined => FONTS.find((f) => f.toLowerCase() === v.trim().toLowerCase().replace(/_/g, " "));
export function parseStyle(line: string): SlideStyle | undefined {
  const st: SlideStyle = {};
  for (const m of line.matchAll(/(\w+)\s*=\s*("[^"]*"|[^\s,;]+)/g)) {
    const k = m[1].toLowerCase(), v = m[2].replace(/^"|"$/g, "");
    if (k === "bg" || k === "background") st.bg = colorOf(v) ?? st.bg;
    else if (k === "accent" || k === "color") st.accent = colorOf(v) ?? st.accent;
    else if (k === "accent2") st.accent2 = colorOf(v) ?? st.accent2;
    else if (k === "bg2") st.bg2 = colorOf(v) ?? st.bg2;
    else if (k === "bgkind") st.bgkind = (BG_KINDS as readonly string[]).includes(v.toLowerCase()) ? (v.toLowerCase() as BgKind) : st.bgkind;
    else if (k === "seed") st.seed = /^\d+$/.test(v) ? Number(v) : st.seed;
    else if (k === "font") st.font = fontOf(v) ?? st.font;
    else if (k === "titlefont") st.titleFont = fontOf(v) ?? st.titleFont;
    else if (k === "size") st.size = /^(small|s)/i.test(v) ? "small" : /^(large|big|l)/i.test(v) ? "large" : st.size;
  }
  return Object.keys(st).length ? st : undefined;
}
export const lum = (hex: string) => { const c = [0, 2, 4].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
export const mix = (a: string, b: string, k: number) => [0, 2, 4].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - k) + parseInt(b.slice(i, i + 2), 16) * k).toString(16).padStart(2, "0")).join("").toUpperCase();
/** The theme with a slide's own look on top: text colours follow the background so it stays readable. */
export function styledTheme(t: Theme, st?: SlideStyle): Theme {
  if (!st) return t;
  const o: Theme = { ...t };
  if (st.bg) {
    o.bg = st.bg; o.dark = lum(st.bg) < 0.3;
    o.text = o.dark ? "F1F5F9" : "1F2937"; o.title = o.dark ? "FFFFFF" : "111827"; o.muted = o.dark ? "B4BED0" : "6B7280";
    o.panel = mix(st.bg, o.dark ? "FFFFFF" : "000000", 0.1);
    if (Math.abs(lum(o.accent) - lum(st.bg)) < 0.12) { o.accent = o.dark ? "22D3EE" : "1F3864"; o.accents = [o.accent, ...t.accents.slice(1)]; }
  }
  if (st.accent && Math.abs(lum(st.accent) - lum(o.bg)) >= 0.12) { o.accent = st.accent; o.accents = [st.accent, ...t.accents.filter((a) => a !== t.accent).slice(0, 3)]; }
  if (st.font) { o.bodyFont = st.font; if (!st.titleFont) o.titleFont = st.font; }
  if (st.titleFont) o.titleFont = st.titleFont;
  if (st.accent2) o.accents = [o.accents[0], st.accent2, ...o.accents.slice(2)];
  if (st.bgkind) o.bgkind = st.bgkind;
  if (st.seed !== undefined) o.bgseed = st.seed;
  if (st.bg2) o.bg2 = st.bg2;
  return legalize(o).theme;
}

export const wikiFile = (href: string): string | null => {
  const m = /^wikimedia:(.+)$/i.exec(href.trim());
  if (!m) return null;
  try { return decodeURIComponent(m[1]).replace(/^File:/i, "").replace(/_/g, " ").trim(); } catch { return m[1].replace(/^File:/i, "").replace(/_/g, " ").trim(); }
};

export function plain(s: string): string { return s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?![*\w])/g, "$1").replace(/`([^`]+)`/g, "$1"); }

const cells = (line: string): string[] => line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
const isRule = (c: string[]) => c.length > 0 && c.every((x) => /^:?-{2,}:?$/.test(x));

const DECOS = ["bar", "top", "band", "none"], COVERS = ["deep", "split", "light", "frame"], PATTERNS = ["circles", "grid", "none"];
/** "Theme: sunrise" or "Theme: sunrise | accent=teal bg=cream titlefont=Georgia deco=band cover=split pattern=grid": a theme and the changes made to it, for every slide of the deck. */
export function themeOf(src: string): Theme {
  const m = /^\s*theme\s*:\s*(.+?)\s*$/im.exec(src.split(/^\s*-{3,}\s*$/m)[0] ?? "");
  const [name, ...rest] = (m?.[1] ?? "").split("|");
  const key = name.toLowerCase().replace(/[^a-z]/g, "");
  // a listed theme by its name, a made one by its id ("gen:200-dark-tech"), or words that describe the look ("old", "tech", "pour la classe")
  const base = THEMES.find((t) => t.id === key || t.name.toLowerCase().replace(/[^a-z]/g, "") === key) ?? themeFromId(name) ?? (name.trim() ? findTheme(name) : null) ?? THEMES[0];
  if (rest.length) return tweakTheme(base, rest.join(" "));
  const legal = legalize(base);
  return legal.fixes.length ? legal.theme : base;
}
/** A theme with changes: colours and fonts like a slide's Style, plus the decoration, the cover and the pattern. */
export function tweakTheme(base: Theme, line: string): Theme {
  let t = styledTheme(base, parseStyle(line));
  const get = (k: string) => new RegExp(`\\b${k}\\s*=\\s*([\\w-]+)`, "i").exec(line)?.[1]?.toLowerCase();
  const deco = get("deco"), cover = get("cover"), pattern = get("pattern");
  t = { ...t, deco: (DECOS.includes(deco ?? "") ? deco : t.deco) as Theme["deco"], cover: (COVERS.includes(cover ?? "") ? cover : t.cover) as Theme["cover"], pattern: (PATTERNS.includes(pattern ?? "") ? pattern : t.pattern) as Theme["pattern"] };
  // the colours of the text are only changed to ones that stay readable (legalize decides)
  const colour = (k: string) => { const v = get(k); return v ? colorOf(v) : undefined; };
  const title = colour("title"), text = colour("text"), a3 = colour("accent3"), power = get("power");
  if (title) t = { ...t, title };
  if (text) t = { ...t, text };
  if (a3) t = { ...t, accents: [t.accents[0], t.accents[1], a3, ...t.accents.slice(3)] };
  if (power && !Number.isNaN(Number(power))) t = { ...t, bgpower: Math.max(0, Math.min(1, Number(power))) };
  return legalize(t).theme;
}

export function slidesOf(src: string): Slide[] {
  const slides: Slide[] = [];
  for (const chunk of src.replace(/\u00A0/g, " ").replace(/\r/g, "").split(/^\s*-{3,}\s*$/m)) {
    if (!chunk.trim()) continue;
    const s: Slide = { title: "", lines: [], table: null, notes: "" };
    const lines = chunk.split("\n");
    let inNotes = false, chart: ChartKind | undefined;
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      let m: RegExpExecArray | null;
      if (inNotes) { s.notes += `${s.notes ? "\n" : ""}${line.trim()}`; continue; }
      if (!line.trim()) continue;
      if ((m = /^\s*(?:notes?|speaker notes?)\s*:\s*(.*)$/i.exec(line))) { inNotes = true; s.notes = m[1].trim(); continue; }
      if (/^\s*theme\s*:/i.test(line)) continue;
      // a small model writes the label of the line ("Subtitle: ...") in front of the line itself: the label is not slide text
      if ((m = /^(\s*)(?:sub-?title)\s*:\s*(\S.*)$/i.exec(line))) { line = m[1] + m[2]; }
      if ((m = /^\s*```(mermaid|diagram|chart)\s*$/i.exec(line))) {
        const body: string[] = [];
        while (++i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i]);
        if (!s.figure && body.join("").trim()) s.figure = { lang: m[1].toLowerCase() === "chart" ? "chart" : "mermaid", raw: body.join("\n").trim() };
        continue;
      }
      if ((m = /^\s*chart\s*:\s*(\w+)/i.exec(line))) { const k = m[1].toLowerCase(); chart = k.startsWith("pie") || k.startsWith("donut") ? "pie" : k.startsWith("line") || k.startsWith("curve") ? "line" : "bar"; continue; }
      if ((m = /^\s*(?:flow|diagram|process)\s*:\s*(.+)$/i.exec(line))) { const steps = m[1].split(/\s*(?:->|→|=>|>)\s*/).map((x) => plain(x.trim())).filter(Boolean); if (steps.length >= 2) { s.flow = steps.slice(0, 6); continue; } }
      // a model asked for one more point sometimes copies the Style line as a bullet ("- Style: bg=navy ..."): it is still the slide's setting
      if ((m = /^\s*(?:[-*+•]\s+)?(?:style|look)\s*:\s*(.+)$/i.exec(line)) && (/^\s*(?:style|look)/i.test(line) || /\w\s*=/.test(m[1]))) { const st = parseStyle(m[1]); if (st) { s.style = st; continue; } }
      if ((m = /^\s*(callout|quote)\s*:\s*(.+)$/i.exec(line))) {
        const [txt, ...by] = m[2].split(/\s+[|—–]\s+/);
        if ((s.blocks?.length ?? 0) < 2) { (s.blocks ??= []).push({ kind: m[1].toLowerCase() as "callout" | "quote", text: plain(txt.trim()), by: by.join(" ").trim() || undefined }); continue; }
      }
      if ((m = /^\s*stats?\s*:\s*(.+)$/i.exec(line))) {
        const st = m[1].split(/\s*;\s*/).map((x) => { const [v, ...l] = x.split("|"); return { value: plain((v ?? "").trim()), label: plain(l.join("|").trim()) }; }).filter((x) => x.value);
        if (st.length) { s.stats = st.slice(0, 4); continue; }
      }
      if ((m = /^\s*layout\s*:\s*([\w-]+)\s*$/i.exec(line))) { const l = m[1].toLowerCase() as SlideLayout; if ((SLIDE_LAYOUTS as readonly string[]).includes(l)) s.layout = l; continue; }
      if ((m = /^\s*timeline\s*:\s*(.+)$/i.exec(line))) {
        const ev = m[1].split(/\s*;\s*/).map((x) => { const [w, ...l] = x.split("|"); return { when: plain((w ?? "").trim()), what: plain(l.join("|").trim()) }; }).filter((x) => x.when && x.what);
        if (ev.length >= 2) { s.timeline = ev.slice(0, 7); continue; }
      }
      if ((m = /^\s*column\s*:\s*(.+)$/i.exec(line))) {
        const [h, ...rest] = m[1].split("|");
        const ls = rest.join("|").split(/\s*;\s*/).map((x) => plain(x.trim())).filter(Boolean);
        if ((h ?? "").trim() && (s.columns?.length ?? 0) < 3) { (s.columns ??= []).push({ head: plain(h.trim()), lines: ls.slice(0, 4) }); continue; }
      }
      if ((m = /^\s*!\[([^\]]*)\]\(([^)]+)\)\s*$/.exec(line))) { const f = wikiFile(m[2]); if (f && !s.image) { s.image = { caption: m[1].trim(), file: f }; continue; } }
      if ((m = /^#{1,6}\s+(.*)$/.exec(line))) { if (!s.title) s.title = plain(m[1].trim()); else s.lines.push({ text: m[1].trim(), level: 0, bullet: false }); continue; }
      if (/^\s*\|/.test(line)) {
        const rows: string[][] = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) { const c = cells(lines[i]); if (!isRule(c)) rows.push(c); i++; }
        i--;
        if (rows.length) { s.table = rows; if (chart) s.chart = chart; }
        chart = undefined;
        continue;
      }
      if ((m = /^(\s*)(?:[-*+•]|\d+[.)])\s+(.*)$/.exec(line))) { s.lines.push({ text: m[2].trim(), level: Math.min(1, Math.floor(m[1].replace(/\t/g, "  ").length / 2)), bullet: true }); continue; }
      s.lines.push({ text: line.trim(), level: 0, bullet: false });
    }
    if (s.title || s.lines.length || s.table || s.image || s.flow || s.figure || s.stats || s.columns || s.blocks || s.timeline || s.layout) slides.push(s);
  }
  return slides;
}
