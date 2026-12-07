import { figureKey } from "./figures";
import { type Slide } from "./slideSource";

/** Pictures on slides: a figure's drawn picture, image sizes read from bytes, and Wikimedia credits. */

export interface Pic { dataUrl?: string; bytes?: Uint8Array; mime: string; w: number; h: number; credit: string }
/** The picture of a slide's figure, if the window has drawn it. */
export const figurePic = (s: Slide, pics: Pics): Pic | undefined => (s.figure ? pics[figureKey(s.figure.lang, s.figure.raw)] : undefined);
export type Pics = Record<string, Pic>;

/** Pixel size of a JPEG, PNG or GIF from its first bytes; null for anything else. */
export function imageSize(b: Uint8Array): { w: number; h: number; mime: string } | null {
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) return { w: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, h: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0, mime: "image/png" };
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49) return { w: b[6] | b[7] << 8, h: b[8] | b[9] << 8, mime: "image/gif" };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b[i + 5] << 8 | b[i + 6], w: b[i + 7] << 8 | b[i + 8], mime: "image/jpeg" };
      i += 2 + (b[i + 2] << 8 | b[i + 3]);
    }
  }
  return null;
}

/** A picture as the window or the exporter holds it: a data address (from Wikimedia through the app) read back into bytes. */
export function picFromData(dataUrl: string, credit: string): Pic | null {
  const m = /^data:([^;,]+);base64,(.+)$/.exec(dataUrl);
  if (!m) return null;
  let bytes: Uint8Array;
  try { const bin = atob(m[2]); bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0)); } catch { return null; }
  const size = imageSize(bytes);
  return { dataUrl, bytes, mime: size?.mime ?? m[1], w: size?.w ?? 0, h: size?.h ?? 0, credit };
}
export const wikiCredit = (p: { author: string; license: string }) => `Photo: ${p.author}, ${p.license} (Wikimedia Commons)`;
