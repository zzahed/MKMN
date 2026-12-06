import { backgroundPrims } from "./look";
import { type ChartKind, plain } from "./slideSource";
import { type Theme } from "./slideThemes";

/** The shapes a slide is drawn with (text, boxes, lines, pictures), fitting text into a box, and the blocks drawn from them: charts, flows, tables, big figures, timelines, columns, background patterns. */

export interface TextSpec { s: string; size: number; bold?: boolean; color: string; align?: "l" | "ctr" | "r"; anchor?: "t" | "ctr" | "b"; font: string; italic?: boolean }
export type Prim =
  | { k: "rect" | "round" | "ellipse"; x: number; y: number; w: number; h: number; fill?: string; alpha?: number; line?: string; text?: TextSpec; grad?: { to: string; angle: number } }
  | { k: "pie"; x: number; y: number; w: number; h: number; from: number; to: number; fill: string }
  | { k: "line"; x1: number; y1: number; x2: number; y2: number; color: string; width: number; arrow?: boolean }
  | { k: "poly"; pts: [number, number][]; color: string; width: number }
  | { k: "image"; x: number; y: number; w: number; h: number; file: string; alt: string; contain?: boolean }
  | { k: "text"; x: number; y: number; w: number; h: number; text: TextSpec; /** chart decoration (axis numbers, ticks, value labels): skipped when the deck is read back, body text is not */ deco?: boolean }
  | { k: "table"; x: number; y: number; w: number; h: number; rows: string[][]; size: number; font: string; head: string; stripe: string; bg: string; text: string; line: string; rowH: number };
export interface Para { text: string; level: number; bullet: boolean; size: number }
export interface Laid {
  bg: string;
  below: Prim[];
  title?: { x: number; y: number; w: number; h: number; spec: TextSpec };
  body?: { x: number; y: number; w: number; h: number; paras: Para[]; color: string; font: string; align: "l" | "ctr" };
  above: Prim[];
  notes: string;
  /** Problems the layout itself can see: text that cannot fit even at the smallest size. */
  overflow: string[];
}

const AVG = 0.5;
export const wrapLines = (text: string, size: number, width: number) => Math.max(1, Math.ceil((plain(text).length * size * AVG) / Math.max(10, width)));
export function paraHeight(p: Para, width: number) { const ind = p.bullet ? p.size * 1.1 + p.level * p.size * 1.1 : 0; return wrapLines(p.text, p.size, width - ind) * p.size * 1.2 + p.size * 0.45; }
export function fitParas(items: { text: string; level: number; bullet: boolean }[], w: number, h: number, max: number, min = 14): { paras: Para[]; fits: boolean } {
  for (let size = max; size >= min; size -= 2) {
    const paras = items.map((l) => ({ ...l, size: l.level ? size - 4 : size }));
    if (paras.reduce((n, p) => n + paraHeight(p, w), 0) <= h) return { paras, fits: true };
  }
  return { paras: items.map((l) => ({ ...l, size: l.level ? min - 2 : min })), fits: false };
}
export function fitOne(text: string, w: number, h: number, max: number, min: number): number {
  for (let size = max; size >= min; size -= 2) if (wrapLines(text, size, w) * size * 1.2 <= h) return size;
  return min;
}

const num = (s: string): number | null => { const t = s.replace(/[\s,%$€£]/g, "").replace(/−/g, "-"); return t !== "" && /^-?\d*\.?\d+$/.test(t) ? Number(t) : null; };
const nice = (v: number) => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };
const fmt = (n: number) => (Math.abs(n) >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : Math.abs(n) >= 1e4 ? `${+(n / 1e3).toFixed(1)}k` : String(+n.toFixed(2)));
export const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A chart drawn with plain shapes in a region (so it shows in every viewer and edits like any shape). */
export function chartPrims(kind: ChartKind, rows: string[][], x0: number, y0: number, W: number, H: number, t: Theme): Prim[] {
  const head = rows[0] ?? [];
  const body = rows.slice(1).filter((r) => r[0] !== undefined).slice(0, 12);
  const series = Math.max(1, Math.min(3, head.length - 1));
  const data = body.map((r) => ({ label: r[0], v: Array.from({ length: series }, (_, k) => num(r[k + 1] ?? "") ?? 0) }));
  const out: Prim[] = [];
  const font = t.bodyFont;
  if (!data.length) return out;
  const label = (x: number, y: number, w: number, h: number, s: string, size: number, o: Partial<TextSpec> = {}): Prim => ({ k: "text", x, y, w, h, text: { s, size, color: t.muted, font, align: "ctr", anchor: "ctr", ...o }, deco: true });
  if (kind === "pie") {
    const vals = data.map((d) => Math.max(0, d.v[0]));
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    const d = Math.min(H - 10, W * 0.52);
    const px = x0 + 6, py = y0 + (H - d) / 2;
    let a = 0;
    vals.forEach((v, i) => { const span = (v / total) * 360; if (span > 0) out.push({ k: "pie", x: px, y: py, w: d, h: d, from: a, to: Math.min(360, a + span) - (span >= 360 ? 0.01 : 0), fill: t.accents[i % t.accents.length] }); a += span; });
    const lx = px + d + 22, lh = Math.min(30, (H - 10) / data.length);
    data.forEach((r, i) => {
      const y = y0 + (H - lh * data.length) / 2 + i * lh;
      out.push({ k: "rect", x: lx, y: y + lh / 2 - 6, w: 12, h: 12, fill: t.accents[i % t.accents.length] });
      out.push({ k: "text", x: lx + 20, y, w: x0 + W - lx - 20, h: lh, text: { s: `${short(r.label, 22)}  ${Math.round((vals[i] / total) * 100)}%`, size: 14, color: t.text, font, anchor: "ctr" } });
    });
    return out;
  }
  const legendH = series > 1 ? 24 : 0;
  const left = 46, bottom = 30;
  const px = x0 + left, py = y0 + legendH + 8, pw = W - left - 6, ph = H - legendH - 8 - bottom;
  // The scale spans the real data: negative values draw BELOW the baseline instead of
  // being clamped into tiny positive stubs at the axis.
  const dataMax = Math.max(...data.flatMap((d) => d.v), 0.0001);
  const dataMin = Math.min(...data.flatMap((d) => d.v), 0);
  const max = nice(dataMax);
  const min = dataMin < 0 ? -nice(-dataMin) : 0;
  const span = max - min || 1;
  const yOf = (v: number) => py + ph - ((v - min) / span) * ph;
  const zeroY = yOf(0);
  for (let g = 0; g <= 4; g++) {
    const v = min + (span * g) / 4;
    const y = yOf(v);
    out.push({ k: "line", x1: px, y1: y, x2: px + pw, y2: y, color: t.dark ? "334155" : "D9D9D9", width: v === 0 ? 1 : 0.5 });
    out.push(label(x0, y - 9, left - 6, 18, fmt(v), 11, { align: "r" }));
  }
  if (series > 1) head.slice(1, series + 1).forEach((h, k) => {
    const lx = px + k * 150;
    out.push({ k: "rect", x: lx, y: y0 + 6, w: 12, h: 12, fill: t.accents[k] });
    out.push({ k: "text", x: lx + 18, y: y0, w: 126, h: 24, text: { s: short(h, 16), size: 13, color: t.text, font, anchor: "ctr" } });
  });
  const slot = pw / data.length;
  data.forEach((d, i) => {
    const cx = px + slot * i;
    out.push(label(cx - 2, py + ph + 4, slot + 4, 22, short(d.label, Math.max(4, Math.floor(slot / 6.5))), slot < 50 ? 10 : 12));
    if (kind === "bar") {
      const bw = Math.min(54, (slot * 0.7) / series);
      d.v.forEach((v, k) => {
        const bx = cx + slot / 2 - (bw * series) / 2 + bw * k;
        const top = Math.min(yOf(v), zeroY);
        out.push({ k: "rect", x: bx, y: top, w: bw - 2, h: Math.max(1, Math.abs(zeroY - yOf(v))), fill: t.accents[k] });
        if (bw >= 22 || series === 1) out.push(label(bx - 12, v < 0 ? top + 24 : top - 20, bw + 22, 18, fmt(v), 11, { color: t.text }));
      });
    }
  });
  if (kind === "line") for (let k = 0; k < series; k++) {
    const pts = data.map((d, i): [number, number] => [px + slot * i + slot / 2, yOf(d.v[k])]);
    out.push({ k: "poly", pts, color: t.accents[k], width: 3 });
    pts.forEach(([x, y], i) => {
      out.push({ k: "ellipse", x: x - 4.5, y: y - 4.5, w: 9, h: 9, fill: t.accents[k] });
      if (series === 1 || k === 0) out.push(label(x - 24, y - 24, 48, 18, fmt(data[i].v[k]), 11, { color: t.text }));
    });
  }
  return out;
}

/** A process drawn as numbered boxes joined by arrows, across a wide region and down a tall one. */
export function flowPrims(steps: string[], x0: number, y0: number, W: number, H: number, t: Theme): Prim[] {
  const n = steps.length, out: Prim[] = [];
  const gap0 = Math.min(40, W / (n * 3));
  const horizontal = W >= H * 1.15 && n * 150 + (n - 1) * gap0 <= W;
  const gap = horizontal ? gap0 : Math.min(34, H / (n * 3));
  const bw = horizontal ? (W - gap * (n - 1)) / n : Math.min(W, 420);
  const bh = horizontal ? Math.min(150, H * 0.62) : (H - gap * (n - 1)) / n;
  const y = horizontal ? y0 + (H - bh) / 2 : y0;
  const x = horizontal ? x0 : x0 + (W - bw) / 2;
  steps.forEach((s, i) => {
    const bx = horizontal ? x + i * (bw + gap) : x, by = horizontal ? y : y0 + i * (bh + gap);
    const longest = Math.max(...s.split(/\s+/).map((w) => w.length));
    const size = Math.max(10, Math.min(fitOne(s, bw - 20, Math.min(bh - 16, 90), 22, 12), Math.floor((bw - 20) / (longest * 0.58))));
    out.push({ k: "round", x: bx, y: by, w: bw, h: bh, fill: i % 2 ? t.panel : t.accent, line: t.accent, text: { s, size, bold: true, color: i % 2 ? t.title : "FFFFFF", font: t.bodyFont, align: "ctr", anchor: "ctr" } });
    if (i < n - 1) out.push(horizontal
      ? { k: "line", x1: bx + bw + 4, y1: by + bh / 2, x2: bx + bw + gap - 4, y2: by + bh / 2, color: t.muted, width: 2.5, arrow: true }
      : { k: "line", x1: bx + bw / 2, y1: by + bh + 3, x2: bx + bw / 2, y2: by + bh + gap - 3, color: t.muted, width: 2.5, arrow: true });
  });
  return out;
}

export function tablePrims(rows: string[][], x0: number, y0: number, W: number, H: number, t: Theme): Prim[] {
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const shown = rows.slice(0, 12).map((r) => Array.from({ length: cols }, (_, x) => plain(r[x] ?? "")));
  const rowH = Math.min(46, H / shown.length);
  const size = rowH >= 38 && cols <= 4 ? 16 : cols > 5 || shown.length > 8 ? 12 : 14;
  return [{ k: "table", x: x0, y: y0, w: W, h: rowH * shown.length, rows: shown, size, font: t.bodyFont, head: t.accent, stripe: t.panel, bg: t.bg, text: t.text, line: t.dark ? "334155" : "D9D9D9", rowH }];
}

/** Big figures in cards: the value large in the accent colour, its label under it. */
export function statsPrims(stats: { value: string; label: string }[], x0: number, y0: number, W: number, H: number, t: Theme): Prim[] {
  const n = stats.length, gap = 18, cw = (W - gap * (n - 1)) / n, out: Prim[] = [];
  stats.forEach((st, i) => {
    const x = x0 + i * (cw + gap);
    out.push({ k: "round", x, y: y0, w: cw, h: H, fill: t.panel, line: t.accents[i % t.accents.length] });
    out.push({ k: "rect", x: x + cw / 2 - 20, y: y0 + 12, w: 40, h: 4, fill: t.accents[i % t.accents.length] });
    const longest = Math.max(1, st.value.length);
    const vsize = Math.max(18, Math.min(H > 150 ? 54 : 40, Math.floor((cw - 20) / (longest * 0.6))));
    out.push({ k: "text", x: x + 8, y: y0 + H * 0.1, w: cw - 16, h: H * 0.5, text: { s: st.value, size: vsize, bold: true, color: t.accents[i % t.accents.length], font: t.titleFont, align: "ctr", anchor: "ctr" } });
    if (st.label) out.push({ k: "text", x: x + 10, y: y0 + H * 0.62, w: cw - 20, h: H * 0.34, text: { s: st.label, size: H > 150 ? 18 : 14, color: t.text, font: t.bodyFont, align: "ctr", anchor: "t" } });
  });
  return out;
}

/** Dated events along a line: the year over a dot, what happened under it. */
export function timelinePrims(ev: { when: string; what: string }[], x0: number, y0: number, W: number, H: number, t: Theme): Prim[] {
  const n = ev.length, cw = W / n, out: Prim[] = [];
  const ly = y0 + Math.min(H * 0.42, 84);
  out.push({ k: "line", x1: x0 + cw / 2 - 10, y1: ly, x2: x0 + W - cw / 2 + 10, y2: ly, color: t.muted, width: 2 });
  ev.forEach((e, i) => {
    const cx = x0 + cw * i + cw / 2, color = t.accents[i % t.accents.length];
    out.push({ k: "text", x: cx - cw / 2 + 2, y: ly - 62, w: cw - 4, h: 44, text: { s: e.when, size: n > 5 ? 22 : 26, bold: true, color, font: t.titleFont, align: "ctr", anchor: "b" } });
    out.push({ k: "ellipse", x: cx - 9, y: ly - 9, w: 18, h: 18, fill: color });
    out.push({ k: "text", x: cx - cw / 2 + 6, y: ly + 20, w: cw - 12, h: Math.max(60, H - (ly - y0) - 24), text: { s: e.what, size: n > 5 ? 15 : 18, color: t.text, font: t.bodyFont, align: "ctr", anchor: "t" } });
  });
  return out;
}

/** Two or three columns, each a coloured heading over a panel of short lines. */
export function columnsPrims(cols: { head: string; lines: string[] }[], x0: number, y0: number, W: number, H: number, t: Theme): { prims: Prim[]; fits: boolean } {
  const n = cols.length, gap = 20, cw = (W - gap * (n - 1)) / n, out: Prim[] = [], hh = 46;
  let fits = true;
  const need = Math.max(...cols.map((c) => c.lines.reduce((n, l) => n + wrapLines(`• ${l}`, 24, cw - 28) * 29 + 14, hh + 36)));
  const PH = Math.min(H, Math.max(Math.min(H, 300), need));
  cols.forEach((c, i) => {
    const x = x0 + i * (cw + gap), color = t.accents[i % t.accents.length];
    out.push({ k: "rect", x, y: y0, w: cw, h: PH, fill: t.panel });
    out.push({ k: "rect", x, y: y0, w: cw, h: hh, fill: color, text: { s: c.head, size: fitOne(c.head, cw - 20, hh - 8, 20, 14), bold: true, color: "FFFFFF", font: t.bodyFont, align: "ctr", anchor: "ctr" } });
    let size = 24, ys: number[] = [];
    for (; size >= 14; size -= 2) { let y = y0 + hh + 18; ys = c.lines.map((l) => { const at = y; y += wrapLines(`• ${l}`, size, cw - 28) * size * 1.2 + 14; return at; }); if (y <= y0 + PH - 6) break; }
    let end = y0 + hh + 18;
    c.lines.forEach((l, k) => { const h = wrapLines(`• ${l}`, size, cw - 28) * size * 1.2 + 6; out.push({ k: "text", x: x + 14, y: ys[k], w: cw - 28, h, text: { s: `• ${l}`, size, color: t.text, font: t.bodyFont, anchor: "t" } }); end = ys[k] + h; });
    if (end > y0 + PH + 2) fits = false;
  });
  return { prims: out, fits };
}

/** The soft shapes behind a slide, by the theme's pattern. */
export function patternPrims(t: Theme, W: number, H: number, strength = 0.45): Prim[] {
  if (t.bgkind && t.bgkind !== "plain") return [...(t.bg2 ? [{ k: "rect" as const, x: 0, y: 0, w: W, h: H, fill: t.bg, grad: { to: t.bg2, angle: 60 } }] : []), ...backgroundPrims(t.bgkind, t.bgseed ?? 1, t, t.bgpower ?? strength)];
  if (t.pattern === "circles") return [{ k: "ellipse", x: W - 190, y: -120, w: 300, h: 300, fill: t.accent, alpha: 0.09 }];
  if (t.pattern === "grid") {
    const out: Prim[] = [];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 6; c++) out.push({ k: "ellipse", x: W - 170 + c * 26, y: 22 + r * 26, w: 6, h: 6, fill: t.accent, alpha: 0.35 });
    return out;
  }
  return [];
}

/** What every content slide has: the theme's decoration, its pattern, the title with its rule, the footer line and the page number. Returns where the content starts across. */
