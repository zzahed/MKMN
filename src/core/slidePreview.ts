import { esc } from "./xml";
import { type Slide, themeOf, slidesOf } from "./slideSource";
import { type Theme } from "./slideThemes";
import { type Pics } from "./slidePics";
import { type TextSpec, type Prim, type Laid } from "./slidePrims";
import { SLIDE_PT, layoutSlide } from "./slideLayout";

/** The HTML preview of a deck: the same shapes as the .pptx, drawn in a page, so the screenshot of the preview is what the file contains. */

const css = (v: number, of: number) => `${((v / of) * 100).toFixed(3)}%`;
const cqw = (pt: number) => `${(pt / 9.6).toFixed(3)}cqw`;
const FONT = (f: string) => `'${f}',Calibri,'Segoe UI',Arial,sans-serif`;
function textStyle(t: TextSpec) {
  return `font:${t.italic ? "italic " : ""}${t.bold ? "700 " : "400 "}${cqw(t.size)}/1.2 ${FONT(t.font)};color:#${t.color};text-align:${t.align === "ctr" ? "center" : t.align === "r" ? "right" : "left"};justify-content:${t.anchor === "ctr" ? "center" : t.anchor === "b" ? "flex-end" : "flex-start"}`;
}
const box = (x: number, y: number, w: number, h: number) => `left:${css(x, SLIDE_PT.w)};top:${css(y, SLIDE_PT.h)};width:${css(w, SLIDE_PT.w)};height:${css(h, SLIDE_PT.h)}`;
const runsHtml = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?![*\w])/g, "<i>$1</i>").replace(/`([^`]+)`/g, "$1");

/** Shapes as an SVG that fills its box (`aspect` is the preserveAspectRatio: "none" stretches, "xMidYMid slice" covers). */
export const primsSvg = (prims: Prim[], aspect = "xMidYMid slice") => svgOf(prims, aspect);
function svgOf(prims: Prim[], aspect = "none"): string {
  const parts: string[] = [];
  for (const p of prims) {
    if ((p.k === "rect" || p.k === "round") && p.grad) {
      const id = `g${parts.length}x${Math.round(p.x)}${Math.round(p.y)}`, a = (p.grad.angle * Math.PI) / 180;
      parts.push(`<defs><linearGradient id="${id}" x1="${0.5 - Math.cos(a) / 2}" y1="${0.5 - Math.sin(a) / 2}" x2="${0.5 + Math.cos(a) / 2}" y2="${0.5 + Math.sin(a) / 2}"><stop offset="0" stop-color="#${p.fill}"/><stop offset="1" stop-color="#${p.grad.to}"/></linearGradient></defs><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" fill="url(#${id})"/>`);
    } else if (p.k === "rect" || p.k === "round") parts.push(`<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}"${p.k === "round" ? ' rx="14"' : ""} fill="${p.fill ? `#${p.fill}` : "none"}"${p.alpha !== undefined ? ` fill-opacity="${p.alpha}"` : ""}${p.line ? ` stroke="#${p.line}" stroke-width="1"` : ""}/>`);
    else if (p.k === "ellipse") parts.push(`<ellipse cx="${p.x + p.w / 2}" cy="${p.y + p.h / 2}" rx="${p.w / 2}" ry="${p.h / 2}" fill="${p.fill ? `#${p.fill}` : "none"}"${p.alpha !== undefined ? ` fill-opacity="${p.alpha}"` : ""}${p.line ? ` stroke="#${p.line}" stroke-width="1.5"` : ""}/>`);
    else if (p.k === "pie") {
      const r = p.w / 2, cx = p.x + r, cy = p.y + r, a = ((p.from - 90) * Math.PI) / 180, b = ((p.to - 90) * Math.PI) / 180;
      parts.push(`<path d="M${cx} ${cy} L${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)} A${r} ${r} 0 ${p.to - p.from > 180 ? 1 : 0} 1 ${cx + r * Math.cos(b)} ${cy + r * Math.sin(b)} Z" fill="#${p.fill}" stroke="#fff" stroke-width="1"/>`);
    } else if (p.k === "line") {
      parts.push(`<line x1="${p.x1}" y1="${p.y1}" x2="${p.x2}" y2="${p.y2}" stroke="#${p.color}" stroke-width="${p.width}"/>`);
      if (p.arrow) { const a = Math.atan2(p.y2 - p.y1, p.x2 - p.x1), s = 9; parts.push(`<polygon points="${p.x2},${p.y2} ${p.x2 - s * Math.cos(a - 0.45)},${p.y2 - s * Math.sin(a - 0.45)} ${p.x2 - s * Math.cos(a + 0.45)},${p.y2 - s * Math.sin(a + 0.45)}" fill="#${p.color}"/>`); }
    } else if (p.k === "poly") parts.push(`<polyline points="${p.pts.map((q) => q.join(",")).join(" ")}" fill="none" stroke="#${p.color}" stroke-width="${p.width}" stroke-linejoin="round"/>`);
  }
  return `<svg viewBox="0 0 ${SLIDE_PT.w} ${SLIDE_PT.h}" preserveAspectRatio="${aspect}">${parts.join("")}</svg>`;
}
function htmlPrims(prims: Prim[], pics: Pics): string {
  const shapes = prims.filter((p) => p.k !== "text" && p.k !== "image");
  let out = "";
  // images and shapes in their order: an image under a shade, a shape over a picture
  let batch: Prim[] = [];
  const flush = () => { if (batch.length) { out += svgOf(batch); batch = []; } };
  for (const p of prims) {
    if (p.k === "image") {
      flush();
      const pic = pics[p.file];
      if (pic?.dataUrl) out += `<img alt="${esc(p.alt)}" src="${pic.dataUrl}" style="${box(p.x, p.y, p.w, p.h)};object-fit:${p.contain ? "contain" : "cover"};${p.w < SLIDE_PT.w && !p.contain ? "border-radius:1.2cqw" : ""}">`;
    } else if (p.k === "table") {
      flush();
      const cols = Math.max(1, ...p.rows.map((r) => r.length));
      out += `<table class="grid" style="${box(p.x, p.y, p.w, 0)};height:${css(p.rowH * p.rows.length, SLIDE_PT.h)};font:${cqw(p.size)}/1.2 ${FONT(p.font)};color:#${p.text}">${p.rows.map((r, y) => `<tr style="height:${css(p.rowH, p.rowH * p.rows.length)};background:#${y === 0 ? p.head : y % 2 ? p.stripe : p.bg};${y === 0 ? "color:#fff;font-weight:700" : ""}">${Array.from({ length: cols }, (_, x) => `<td style="border:1px solid #${p.line};padding:0 ${cqw(8)};${/^-?[\d.,%]+$/.test(r[x] ?? "") && y ? "text-align:right" : ""}">${runsHtml(r[x] ?? "")}</td>`).join("")}</tr>`).join("")}</table>`;
    } else if (p.k === "text") { flush(); out += `<div class="t" style="${box(p.x, p.y, p.w, p.h)};${textStyle(p.text)}">${runsHtml(p.text.s)}</div>`; }
    else {
      batch.push(p);
      if ((p.k === "rect" || p.k === "round") && p.text) { flush(); out += `<div class="t" style="${box(p.x, p.y, p.w, p.h)};${textStyle(p.text)};padding:0 0.6cqw">${runsHtml(p.text.s)}</div>`; }
    }
  }
  flush();
  return shapes.length || prims.length ? out : "";
}

export function slideHtml(laid: Laid, pics: Pics, index: number): string {
  const parts: string[] = [htmlPrims(laid.below, pics)];
  if (laid.title) parts.push(`<div class="t title" data-s="${index}" style="${box(laid.title.x, laid.title.y, laid.title.w, laid.title.h)};${textStyle(laid.title.spec)}">${runsHtml(laid.title.spec.s)}</div>`);
  if (laid.body) {
    const b = laid.body;
    const paras = b.paras.map((p) => `<p style="font-size:${cqw(p.size)};margin:0 0 ${cqw(p.size * 0.45)};${p.bullet ? `padding-left:${cqw(p.size * 1.1 * (p.level + 1))};text-indent:${cqw(-p.size * 1.1)}` : ""}">${p.bullet ? `<span style="display:inline-block;width:${cqw(p.size * 1.1)};text-indent:0;color:inherit">${p.level ? "–" : "•"}</span>` : ""}${runsHtml(p.text)}</p>`).join("");
    parts.push(`<div class="t body" data-s="${index}" style="${box(b.x, b.y, b.w, b.h)};font-family:${FONT(b.font)};color:#${b.color};line-height:1.2;text-align:${b.align === "ctr" ? "center" : "left"}">${paras}</div>`);
  }
  parts.push(htmlPrims(laid.above, pics));
  return `<section class="slide" data-i="${index}" style="background:#${laid.bg}">${parts.join("")}</section>${laid.notes ? `<div class="notes">Notes: ${esc(laid.notes)}</div>` : ""}`;
}

/** The number (from 0) of the first slide that is not the same in two texts of a deck, so a preview can stay on the slide being changed; null when no slide differs. */
export function changedSlide(before: string, now: string): number | null {
  const parts = (t: string) => { const p = t.replace(/\r/g, "").split(/^[ \t]*---+[ \t]*$/m).map((x) => x.trim()).filter(Boolean); if (p[0] && /^theme\s*:/i.test(p[0]) && !/^#/m.test(p[0])) p.shift(); return p; };
  const a = parts(before), b = parts(now);
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return Math.min(i, Math.max(0, b.length - 1));
  return null;
}

const DECK_CSS = "html,body{margin:0}body{font:14px system-ui,sans-serif;background:#d9d9d9;padding:18px}.slide{container-type:inline-size;position:relative;aspect-ratio:16/9;max-width:960px;margin:0 auto 6px;overflow:hidden;box-shadow:0 2px 10px #0004}.slide>svg{position:absolute;inset:0;width:100%;height:100%}.slide>img{position:absolute}.t{position:absolute;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box;word-break:break-word}.t.body{display:block}table.grid{position:absolute;border-collapse:collapse;table-layout:fixed}table.grid td{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.notes{max-width:960px;margin:-8px auto 18px;font-size:12px;color:#444;white-space:pre-wrap}.no{max-width:960px;margin:18px auto 0;height:24px;display:flex;align-items:flex-end;user-select:none}.no b{display:block;box-sizing:border-box;min-width:40px;height:24px;line-height:24px;padding:0 12px;border-radius:7px 7px 0 0;background:#3d3d3d;color:#fff;font:600 13px/24px system-ui,sans-serif;letter-spacing:.04em;text-align:center;font-variant-numeric:tabular-nums}.no .pick{all:unset;box-sizing:border-box;cursor:pointer;margin-left:2px;min-width:30px;height:24px;line-height:24px;padding:0 9px;border-radius:7px 7px 0 0;background:#3d3d3d;color:#fff;font:600 13px/24px system-ui,sans-serif;text-align:center}.no .pick:hover{background:#5a5a5a}.no .pick.on{background:#2f6fdb}.no .pick:focus-visible{outline:2px solid #2f6fdb;outline-offset:1px}";
const PICK_SCRIPT = `<script>document.addEventListener("click",function(e){var b=e.target.closest&&e.target.closest(".pick");if(!b)return;parent.postMessage({npuPickSlide:Number(b.getAttribute("data-n"))},"*")})</script>`;
/** `picked` (slide numbers, in the order chosen) turns on the "+" next to each number: the window passes the slide pointed at back to the app. */
export function deckHtml(src: string, pics: Pics = {}, only?: number, picked?: number[]): string {
  const slides = slidesOf(src), t = themeOf(src);
  // each slide is numbered in the grey margin above it, outside the slide (it is not part of the file), so a person can say "on slide 4"; a screenshot of one slide has no number
  const body = slides.map((s, i) => (only === undefined || only === i) ? `${only === undefined ? `<div class="no"><b>${i + 1}</b>${picked ? `<button type="button" class="pick${picked.includes(i + 1) ? " on" : ""}" data-n="${i + 1}" title="${picked.includes(i + 1) ? `Pointed at (${picked.indexOf(i + 1) + 1}): click to take it off` : "Add this slide to your message"}">${picked.includes(i + 1) ? `✓ ${picked.indexOf(i + 1) + 1}` : "+"}</button>` : ""}</div>` : ""}${slideHtml(layoutSlide(s, t, { index: i, count: slides.length, pics }), pics, i)}` : "").join("") || "<p>No slide yet.</p>";
  return `<!doctype html><html><head><meta charset="utf-8"><style>${DECK_CSS}</style></head><body>${body}${picked ? PICK_SCRIPT : ""}</body></html>`;
}

/** The deck as pages to print: one 16:9 page per slide, no margin, no grey around it, no notes (a PDF of the slides). */
export function deckPrintHtml(src: string, pics: Pics = {}): string {
  const slides = slidesOf(src), t = themeOf(src);
  const body = slides.map((s, i) => slideHtml(layoutSlide(s, t, { index: i, count: slides.length, pics }), pics, i).replace(/<div class="notes">[\s\S]*$/, "")).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>${DECK_CSS}@page{size:960px 540px;margin:0}html,body{background:#fff;padding:0}.slide{width:960px;height:540px;max-width:none;margin:0;box-shadow:none;break-after:page;break-inside:avoid}</style></head><body>${body || "<p>No slide yet.</p>"}</body></html>`;
}

/** Everything the layout and the picture lookup need from a slide text, for the pipeline. */
export function layoutAll(src: string, pics: Pics = {}): { slides: Slide[]; laid: Laid[]; theme: Theme } {
  const slides = slidesOf(src), theme = themeOf(src);
  return { slides, theme, laid: slides.map((s, i) => layoutSlide(s, theme, { index: i, count: slides.length, pics })) };
}
export const figuresOfDeck = (src: string) => slidesOf(src).flatMap((s) => (s.figure ? [s.figure] : []));
export const wikiFilesIn = (src: string): string[] => [...new Set(slidesOf(src).flatMap((s) => (s.image ? [s.image.file] : [])))];
