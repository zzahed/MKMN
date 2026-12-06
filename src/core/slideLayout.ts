import { backgroundPrims } from "./look";
import { inkOn, mixColor } from "./color";
import { figureKey } from "./figures";
import { type Slide, lum, mix, styledTheme } from "./slideSource";
import { type Theme } from "./slideThemes";
import { type Pic, figurePic, type Pics } from "./slidePics";
import { type Prim, type Laid, wrapLines, paraHeight, fitParas, fitOne, short, chartPrims, flowPrims, tablePrims, statsPrims, timelinePrims, columnsPrims, patternPrims } from "./slidePrims";

/** ONE layout per slide: where the title, the text and the blocks of each kind of slide go. Both renderers draw what this returns. */

export const SLIDE_PT = { w: 960, h: 540 };

function chrome(s: Slide, t: Theme, o: LayoutOptions, out: Laid, below: Prim[], above: Prim[]): { tx: number } {
  const W = SLIDE_PT.w, H = SLIDE_PT.h, M = 52;
  let titleColor = t.title;
  if (t.deco === "bar") below.push({ k: "rect", x: 0, y: 0, w: 16, h: H, fill: t.accent });
  if (t.deco === "top") below.push({ k: "rect", x: 0, y: 0, w: W, h: 10, fill: t.accent });
  if (t.deco === "band") { below.push({ k: "rect", x: 0, y: 0, w: W, h: 108, fill: t.accent }); titleColor = lum(t.accent) > 0.45 ? "111827" : "FFFFFF"; }
  below.push(...patternPrims(t, W, H));
  below.push({ k: "line", x1: M, y1: H - 38, x2: W - M, y2: H - 38, color: mix(t.bg, t.text, 0.14), width: 0.75 });
  const tx = t.deco === "bar" ? M + 8 : M;
  const tsize = fitOne(s.title, W - tx - M, 72, 34, 22);
  out.title = { x: tx, y: t.deco === "band" ? 12 : 26, w: W - tx - M, h: t.deco === "band" ? 84 : 76, spec: { s: s.title, size: tsize, bold: true, color: titleColor, anchor: "ctr", font: t.titleFont } };
  if (t.deco !== "band") above.push({ k: "rect", x: tx, y: 106, w: 54, h: 4, fill: t.accent });
  above.push({ k: "text", x: W - M - 60, y: H - 30, w: 60, h: 20, text: { s: `${o.index + 1} / ${o.count}`, size: 11, color: t.muted, font: t.bodyFont, align: "r", anchor: "ctr" } });
  return { tx };
}

/** Cover, section divider and closing: one look, chosen by the theme (deep full page, split, light, framed). */
function coverSlide(s: Slide, t: Theme, o: LayoutOptions, kind: "cover" | "section" | "closing", out: Laid, below: Prim[], bullets: Slide["lines"]): Laid {
  const W = SLIDE_PT.w, H = SLIDE_PT.h;
  const deep = t.dark ? t.bg : t.title, onDeep = "FFFFFF", softDeep = mix(deep, "FFFFFF", 0.7);
  const bright = mix(t.accent, "FFFFFF", t.dark ? 0 : 0.3);
  const sub = (x: number, y: number, w: number, color: string, align: "l" | "ctr" = "l") => { if (bullets.length) out.body = { x, y, w, h: 100, paras: fitParas(bullets.map((l) => ({ ...l, bullet: false })), w, 100, 26, 16).paras, color, font: t.bodyFont, align }; };
  const size = kind === "section" ? 46 : 54;
  // a procedural background (kind and seed from the theme) replaces the stock circles; each cover, divider and closing gets its own picture from the same seed
  const procedural = !!t.bgkind && t.bgkind !== "plain";
  const proc = (bgColor: string, region?: { x: number; y: number; w: number; h: number }): Prim[] => (procedural ? backgroundPrims(t.bgkind!, (t.bgseed ?? 1) + (kind === "section" ? 7 : kind === "closing" ? 13 : 0), { ...t, bg: bgColor, text: inkOn(bgColor) }, 1, region) : []);
  if (t.cover === "light" || t.cover === "frame") {
    out.bg = t.bg;
    if (procedural) below.push(...(t.bg2 ? [{ k: "rect" as const, x: 0, y: 0, w: W, h: H, fill: t.bg, grad: { to: t.bg2, angle: 60 } }] : []), ...proc(t.bg));
    if (t.cover === "frame") {
      const f = 34, th = 8;
      below.push({ k: "rect", x: f, y: f, w: W - 2 * f, h: th, fill: t.accent }, { k: "rect", x: f, y: H - f - th, w: W - 2 * f, h: th, fill: t.accent }, { k: "rect", x: f, y: f, w: th, h: H - 2 * f, fill: t.accent }, { k: "rect", x: W - f - th, y: f, w: th, h: H - 2 * f, fill: t.accent });
      below.push({ k: "rect", x: W / 2 - 40, y: 300, w: 80, h: 5, fill: t.accent });
      out.title = { x: 110, y: 120, w: W - 220, h: 170, spec: { s: s.title, size: fitOne(s.title, W - 220, 160, size, 30), bold: true, color: t.title, align: "ctr", anchor: "b", font: t.titleFont } };
      sub(130, 326, W - 260, t.muted, "ctr");
    } else {
      if (!procedural) below.push({ k: "ellipse", x: W - 380, y: -180, w: 560, h: 560, fill: t.accent, alpha: 0.16 }, { k: "ellipse", x: W - 230, y: H - 250, w: 340, h: 340, fill: t.accents[1] ?? t.accent, alpha: 0.13 });
      below.push({ k: "rect", x: 0, y: H - 16, w: W, h: 16, fill: t.accent });
      below.push({ k: "rect", x: 90, y: 150, w: 84, h: 8, fill: t.accent });
      out.title = { x: 90, y: 176, w: W - 330, h: 200, spec: { s: s.title, size: fitOne(s.title, W - 330, 190, size, 30), bold: true, color: t.title, align: "l", anchor: "t", font: t.titleFont } };
      sub(90, 392, W - 330, t.muted);
    }
    return out;
  }
  if (t.cover === "split") {
    out.bg = t.bg;
    const lw = Math.round(W * 0.6);
    below.push({ k: "rect", x: 0, y: 0, w: lw, h: H, fill: t.dark ? t.panel : t.title });
    if (procedural) below.push(...proc(t.bg, { x: lw, y: 0, w: W - lw, h: H }), ...proc(t.dark ? t.panel : t.title, { x: 0, y: 0, w: lw, h: H }));
    else below.push({ k: "ellipse", x: lw - 120, y: H - 300, w: 520, h: 520, fill: t.accent, alpha: 0.3 }, { k: "ellipse", x: lw + 120, y: -140, w: 330, h: 330, fill: t.accents[1] ?? t.accent, alpha: 0.35 });
    below.push({ k: "rect", x: 70, y: 150, w: 84, h: 8, fill: bright });
    out.title = { x: 70, y: 176, w: lw - 130, h: 220, spec: { s: s.title, size: fitOne(s.title, lw - 130, 210, size - 6, 28), bold: true, color: onDeep, align: "l", anchor: "t", font: t.titleFont } };
    sub(70, 408, lw - 130, softDeep);
    return out;
  }
  // deep
  out.bg = deep;
  if (procedural) below.push({ k: "rect", x: 0, y: 0, w: W, h: H, fill: deep, grad: { to: t.bg2 ?? mixColor(deep, t.accent, 0.3), angle: 35 } }, ...proc(deep));
  else below.push({ k: "ellipse", x: W - 400, y: -190, w: 600, h: 600, fill: t.accent, alpha: 0.24 }, { k: "ellipse", x: W - 250, y: H - 270, w: 360, h: 360, fill: t.accents[1] ?? t.accent, alpha: 0.2 }, { k: "ellipse", x: -120, y: H - 140, w: 260, h: 260, fill: t.accent, alpha: 0.14 });
  below.push({ k: "rect", x: 90, y: 150, w: 84, h: 8, fill: bright });
  out.title = { x: 90, y: 176, w: W - 330, h: 200, spec: { s: s.title, size: fitOne(s.title, W - 330, 190, size, 30), bold: true, color: onDeep, align: "l", anchor: "t", font: t.titleFont } };
  sub(90, 392, W - 330, softDeep);
  return out;
}

/** A quotation on a page of its own: a large mark, the words set big, who said them. */
function quoteSlide(s: Slide, t: Theme, out: Laid, below: Prim[], above: Prim[], bullets: Slide["lines"]): Laid {
  const W = SLIDE_PT.w, H = SLIDE_PT.h, M = 90;
  const q = s.blocks?.find((b) => b.kind === "quote") ?? s.blocks?.[0];
  const text = q?.text ?? bullets[0]?.text ?? s.title, by = q?.by ?? "";
  below.push(...patternPrims(t, W, H));
  below.push({ k: "rect", x: 0, y: 0, w: 14, h: H, fill: t.accent });
  below.push({ k: "text", x: M - 6, y: 40, w: 200, h: 190, text: { s: "“", size: 190, bold: true, color: mix(t.bg, t.accent, 0.5), font: t.titleFont, anchor: "t" } });
  const size = fitOne(text, W - 2 * M, 250, 40, 22);
  out.title = { x: M, y: 46, w: W - 2 * M, h: 36, spec: { s: s.title, size: 16, bold: true, color: t.muted, anchor: "ctr", font: t.bodyFont } };
  above.push({ k: "text", x: M, y: 150, w: W - 2 * M, h: 250, text: { s: text, size, italic: true, color: t.title, font: t.titleFont, anchor: "ctr" } });
  if (by) above.push({ k: "text", x: M, y: 420, w: W - 2 * M, h: 34, text: { s: `— ${by}`, size: 20, bold: true, color: t.accent, font: t.bodyFont, anchor: "ctr" } });
  return out;
}

/** One figure as the whole point of the slide: huge on the left, what it means on the right. */
function bigNumberSlide(s: Slide, t: Theme, out: Laid, below: Prim[], above: Prim[], bullets: Slide["lines"]): Laid {
  const W = SLIDE_PT.w, H = SLIDE_PT.h, M = 52;
  const st = s.stats![0];
  const lw = Math.round(W * 0.5);
  below.push(...patternPrims(t, W, H));
  below.push({ k: "rect", x: 0, y: 0, w: lw, h: H, fill: t.dark ? t.panel : mix(t.bg, t.accent, 0.1) });
  below.push({ k: "rect", x: 0, y: 0, w: 14, h: H, fill: t.accent });
  const vsize = Math.max(50, Math.min(150, Math.floor((lw - 90) / (Math.max(1, st.value.length) * 0.58))));
  above.push({ k: "text", x: 40, y: 130, w: lw - 60, h: 190, text: { s: st.value, size: vsize, bold: true, color: t.accent, font: t.titleFont, align: "ctr", anchor: "b" } });
  if (st.label) above.push({ k: "text", x: 50, y: 330, w: lw - 80, h: 90, text: { s: st.label, size: 24, color: t.text, font: t.bodyFont, align: "ctr", anchor: "t" } });
  out.title = { x: lw + 40, y: 90, w: W - lw - 40 - M, h: 150, spec: { s: s.title, size: fitOne(s.title, W - lw - 40 - M, 140, 34, 22), bold: true, color: t.title, anchor: "b", font: t.titleFont } };
  above.push({ k: "rect", x: lw + 40, y: 252, w: 54, h: 4, fill: t.accent });
  if (bullets.length) out.body = { x: lw + 40, y: 276, w: W - lw - 40 - M, h: 220, paras: fitParas(bullets, W - lw - 40 - M, 220, 24, 14).paras, color: t.text, font: t.bodyFont, align: "l" };
  return out;
}

/** The plan of the talk: numbered topics in one or two columns. */
function agendaSlide(s: Slide, t: Theme, out: Laid, below: Prim[], above: Prim[], bullets: Slide["lines"]): Laid {
  const W = SLIDE_PT.w, H = SLIDE_PT.h, M = 52;
  const o: LayoutOptions = { index: 0, count: 0, pics: {} };
  const { tx } = chrome(s, t, o, out, below, above);
  above.pop(); // no page number on the plan: it is not part of the count
  const items = bullets.slice(0, 8), cols = items.length > 4 ? 2 : 1, per = Math.ceil(items.length / cols);
  const area = { x: tx, y: 140, w: W - tx - M, h: H - 140 - 56 }, gap = 16, cw = (area.w - gap * (cols - 1)) / cols;
  const rh = Math.min(84, (area.h - 12 * (per - 1)) / per);
  items.forEach((l, i) => {
    const c = Math.floor(i / per), r = i % per, x = area.x + c * (cw + gap), y = area.y + r * (rh + 12), color = t.accents[i % t.accents.length];
    above.push({ k: "round", x, y, w: cw, h: rh, fill: t.panel });
    above.push({ k: "text", x: x + 12, y, w: 64, h: rh, text: { s: String(i + 1).padStart(2, "0"), size: 30, bold: true, color, font: t.titleFont, align: "ctr", anchor: "ctr" } });
    above.push({ k: "text", x: x + 82, y, w: cw - 96, h: rh, text: { s: l.text, size: fitOne(l.text, cw - 96, rh - 8, 24, 15), color: t.text, font: t.bodyFont, anchor: "ctr" } });
  });
  return out;
}

export interface LayoutOptions { index: number; count: number; pics: Pics }

export function layoutSlide(s: Slide, theme: Theme, o: LayoutOptions): Laid {
  const t = styledTheme(theme, s.style);
  const W = SLIDE_PT.w, H = SLIDE_PT.h, M = 52;
  const overflow: string[] = [];
  const below: Prim[] = [], above: Prim[] = [];
  const pic = s.image ? o.pics[s.image.file] : undefined;
  const fig = figurePic(s, o.pics);
  const cols = s.columns?.length ? s.columns : null;
  const hasVisual = !cols && !s.timeline && !!(s.table || s.flow || (s.image && pic) || fig);
  const bullets = cols ? [] : s.lines;
  const cover = !s.layout && o.index === 0 && !hasVisual && !s.stats && !s.blocks && !cols && bullets.every((l) => !l.bullet) && bullets.length <= 3;
  const hero = !!pic && !s.stats && !s.blocks && !cols && !s.table && !s.flow && bullets.length <= 2 && bullets.every((l) => !l.bullet);
  const out: Laid = { bg: t.bg, below, above, notes: s.notes, overflow };

  if (hero && pic) {
    below.push({ k: "image", x: 0, y: 0, w: W, h: H, file: s.image!.file, alt: s.image!.caption || s.title });
    below.push({ k: "rect", x: 0, y: 0, w: W, h: H, fill: "000000", alpha: 0.5 });
    const tsize = fitOne(s.title, W - 2 * 90, 150, 48, 28);
    out.title = { x: 90, y: 150, w: W - 180, h: 160, spec: { s: s.title, size: tsize, bold: true, color: "FFFFFF", align: "ctr", anchor: "b", font: t.titleFont } };
    if (bullets.length) out.body = { x: 120, y: 330, w: W - 240, h: 110, paras: fitParas(bullets.map((l) => ({ ...l, bullet: false })), W - 240, 110, 24, 16).paras, color: "F1F5F9", font: t.bodyFont, align: "ctr" };
    credit(above, pic, 14, H - 26, W - 28, "FFFFFF");
    return out;
  }
  const named = s.layout;
  if (cover || named === "cover" || named === "closing" || named === "section") {
    return coverSlide(s, t, o, named === "section" ? "section" : named === "closing" ? "closing" : "cover", out, below, bullets);
  }
  if (named === "quote") return quoteSlide(s, t, out, below, above, bullets);
  if (named === "bignumber" && s.stats?.length) return bigNumberSlide(s, t, out, below, above, bullets);
  if (named === "agenda") return agendaSlide(s, t, out, below, above, bullets);

  // decoration and title
  const { tx } = chrome(s, t, o, out, below, above);

  const top = 128, bottom = H - 44;
  const left = tx, right = W - M;
  const area = { x: left, y: top, w: right - left, h: bottom - top };
  if (s.blocks?.length) {
    const alone = !bullets.length && !hasVisual && !cols && !s.stats && !s.timeline;
    const size = alone ? 30 : 22, bw = area.w - 20, gap = 16;
    const hs = s.blocks.map((b) => Math.ceil(wrapLines(b.text, size, bw - 40) * size * 1.25) + (b.by ? 26 : 0) + 28);
    const total = hs.reduce((a, b) => a + b, 0) + gap * (hs.length - 1);
    let y = alone ? area.y + Math.max(0, (area.h - total) / 2) : area.y;
    s.blocks.forEach((b, i) => {
      const band = b.kind === "callout" && !alone, ink = band ? (lum(t.accent) > 0.45 ? "111827" : "FFFFFF") : t.text;
      above.push({ k: band ? "round" : "rect", x: area.x, y, w: area.w, h: hs[i], fill: band ? t.accent : t.panel });
      if (!band) above.push({ k: "rect", x: area.x, y, w: 8, h: hs[i], fill: t.accents[i % t.accents.length] });
      above.push({ k: "text", x: area.x + 28, y: y + 10, w: bw - 28, h: hs[i] - (b.by ? 36 : 20), text: { s: b.kind === "quote" ? `“${b.text}”` : b.text, size, bold: b.kind === "callout", italic: b.kind === "quote", color: ink, font: b.kind === "quote" ? t.titleFont : t.bodyFont, anchor: "ctr" } });
      if (b.by) above.push({ k: "text", x: area.x + 28, y: y + hs[i] - 30, w: bw - 28, h: 22, text: { s: `— ${b.by}`, size: 14, color: t.muted, font: t.bodyFont, anchor: "ctr" } });
      y += hs[i] + gap;
    });
    if (total > area.h) overflow.push("The text blocks are too long for the slide.");
    if (alone) area.h = 0; else { area.y += total + 18; area.h -= total + 18; }
  }
  if (s.timeline?.length) {
    const alone = !bullets.length && !hasVisual && !cols && !s.stats;
    const th = alone ? Math.min(300, area.h * 0.7) : 230, ty = alone ? area.y + (area.h - th) / 2 : area.y;
    above.push(...timelinePrims(s.timeline, area.x, ty, area.w, th, t));
    if (!alone) { area.y += th + 14; area.h -= th + 14; } else area.h = 0;
  }
  if (s.stats?.length) {
    const alone = !bullets.length && !hasVisual && !cols;
    const sh = alone ? Math.min(230, area.h * 0.6) : 118, sy = alone ? area.y + (area.h - sh) / 2 : area.y;
    above.push(...statsPrims(s.stats, area.x, sy, area.w, sh, t));
    if (!alone) { area.y += sh + 20; area.h -= sh + 20; } else { area.h = 0; }
  }
  if (cols && area.h > 0) {
    const r = columnsPrims(cols, area.x, area.y, area.w, area.h, t);
    above.push(...r.prims);
    if (!r.fits) overflow.push("The text of the columns is too long for the slide.");
  }
  const textW = hasVisual && bullets.length ? Math.round(area.w * 0.45) : area.w;
  const cardable = bullets.length >= 2 && bullets.length <= 5 && bullets.every((l) => l.level === 0 && l.text.split(/\s+/).length <= 22) && (hasVisual ? Math.round(area.w * 0.45) : area.w) >= 300 && s.style?.size !== "small";
  if (cardable) {
    const cw = hasVisual ? Math.round(area.w * 0.45) : area.w;
    const gap = 14, n = bullets.length;
    const cap = n <= 2 ? 130 : n === 3 ? 108 : 88;
    const ch = Math.min(cap, (area.h - gap * (n - 1)) / n);
    const total = ch * n + gap * (n - 1);
    let y = area.y + (area.h - total) / 2;
    bullets.forEach((l, i) => {
      const color = t.accents[i % t.accents.length], tw = cw - 24 - 62;
      let size = 26; while (size > 15 && wrapLines(l.text, size, tw) * size * 1.22 > ch - 12) size -= 2;
      if (wrapLines(l.text, size, tw) * size * 1.22 > ch - 8) overflow.push(`The text is too long for the slide (${n} lines).`);
      above.push({ k: "round", x: area.x, y, w: cw, h: ch, fill: t.panel });
      above.push({ k: "ellipse", x: area.x + 14, y: y + (ch - 38) / 2, w: 38, h: 38, fill: color, text: { s: String(i + 1), size: 18, bold: true, color: lum(color) > 0.45 ? "111827" : "FFFFFF", font: t.titleFont, align: "ctr", anchor: "ctr" } });
      above.push({ k: "text", x: area.x + 62, y: y + 4, w: tw + 12, h: ch - 8, text: { s: l.text, size, color: t.text, font: t.bodyFont, align: "l", anchor: "ctr" } });
      y += ch + gap;
    });
  }
  if (bullets.length && !cardable) {
    const h = hasVisual && !bullets.length ? 0 : area.h;
    const big = s.style?.size === "large" ? 36 : s.style?.size === "small" ? 20 : 0;
    // a few short lines are set large and centred in the space, never as a small block at the top of an empty page
    const few = bullets.length <= 3 && !s.style?.size;
    const max = big ? (hasVisual ? big - 4 : big) : hasVisual ? (few ? 28 : 24) : few ? 40 : 30;
    const fit = fitParas(bullets, textW - 6, h, max, s.style?.size === "small" ? 12 : 14);
    if (!fit.fits) overflow.push(`The text is too long for the slide (${bullets.length} lines).`);
    const used = Math.min(h, fit.paras.reduce((n, p) => n + paraHeight(p, textW - 6), 0) + 8);
    out.body = { x: area.x, y: area.y + (few ? Math.max(0, (h - used) / 2) : 0), w: textW, h: few ? used : h, paras: fit.paras, color: t.text, font: t.bodyFont, align: "l" };
  }
  if (hasVisual) {
    const vx = bullets.length ? area.x + textW + 28 : area.x, vw = bullets.length ? area.w - textW - 28 : area.w;
    if (s.image && pic) {
      const cap = Math.max(0, pic.credit ? 22 : 0);
      above.push({ k: "image", x: vx, y: area.y, w: vw, h: area.h - cap - 4, file: s.image.file, alt: s.image.caption || s.title });
      if (pic.credit) credit(above, pic, vx, area.y + area.h - cap, vw, t.muted, s.image.caption);
    } else if (s.figure && fig) {
      // a diagram is never cut: it is shown whole, as large as the region allows, centred
      const ar = fig.w > 0 && fig.h > 0 ? fig.w / fig.h : vw / area.h;
      const w = Math.min(vw, area.h * ar), h = w / ar;
      above.push({ k: "image", x: vx + (vw - w) / 2, y: area.y + (area.h - h) / 2, w, h, file: figureKey(s.figure.lang, s.figure.raw), alt: s.title, contain: true });
    } else if (s.flow) above.push(...flowPrims(s.flow, vx, area.y, vw, area.h, t));
    else if (s.table && s.chart) above.push(...chartPrims(s.chart, s.table, vx, area.y, vw, area.h, t));
    else if (s.table) above.push(...tablePrims(s.table, vx, area.y, vw, area.h, t));
  }
  return out;
}
function credit(into: Prim[], pic: Pic, x: number, y: number, w: number, color: string, caption?: string) {
  into.push({ k: "text", x, y, w, h: 20, text: { s: short([caption, pic.credit].filter(Boolean).join(" · "), Math.floor(w / 5.2)), size: 10, color, font: "Calibri", italic: true, anchor: "ctr" } });
}
