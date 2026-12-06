import { escText, esc } from "./xml";
import { toBytes, writeZip, type ZipFiles } from "./zip";
import * as P from "./officeParts";
import { type Pic, type Pics } from "./slidePics";
import { type TextSpec, type Prim, type Laid } from "./slidePrims";
import { SLIDE_PT, layoutSlide } from "./slideLayout";
import { layoutAll } from "./slidePreview";

/** The real .pptx of a deck, drawn from the same layout as the preview. */

const EMU = 12700;

const emu = (pt: number) => Math.round(pt * EMU);
const xfrm = (x: number, y: number, w: number, h: number, extra = "") => `<a:xfrm${extra}><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm>`;
const fillXml = (c?: string, alpha?: number) => (c ? `<a:solidFill><a:srgbClr val="${c}">${alpha !== undefined ? `<a:alpha val="${Math.round(alpha * 100000)}"/>` : ""}</a:srgbClr></a:solidFill>` : "<a:noFill/>");
const lnXml = (c?: string, w = 0.75) => (c ? `<a:ln w="${emu(w)}"><a:solidFill><a:srgbClr val="${c}"/></a:solidFill></a:ln>` : "<a:ln><a:noFill/></a:ln>");

function runsXml(text: string, size: number, color: string, font: string, bold = false, italic = false): string {
  const parts: { t: string; b?: boolean; i?: boolean }[] = [];
  const re = /\*\*(.+?)\*\*|(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?![*\w])|`([^`]+)`/g;
  let at = 0;
  for (let m; (m = re.exec(text)); ) { if (m.index > at) parts.push({ t: text.slice(at, m.index) }); parts.push(m[1] !== undefined ? { t: m[1], b: true } : m[2] !== undefined ? { t: m[2], i: true } : { t: m[3] }); at = re.lastIndex; }
  if (at < text.length) parts.push({ t: text.slice(at) });
  return parts.filter((p) => p.t).map((p) => `<a:r><a:rPr lang="en-US" sz="${Math.round(size * 100)}"${bold || p.b ? ' b="1"' : ""}${italic || p.i ? ' i="1"' : ""} dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="${esc(font)}"/></a:rPr><a:t>${escText(p.t)}</a:t></a:r>`).join("") || `<a:endParaRPr lang="en-US" sz="${Math.round(size * 100)}"/>`;
}
const bodyPr = (t: TextSpec | undefined, autofit = false) => `<a:bodyPr wrap="square" lIns="${t ? 45720 : 91440}" rIns="${t ? 45720 : 91440}" tIns="45720" bIns="45720" anchor="${t?.anchor ?? "t"}">${autofit ? "<a:normAutofit/>" : ""}</a:bodyPr>`;

export interface Media { rel: string; target: string }

function primXml(p: Prim, id: () => number, media: (file: string) => string | null): string {
  const nv = (name: string, tx = false) => `<p:cNvPr id="${id()}" name="${name}"/><p:cNvSpPr${tx ? ' txBox="1"' : ""}/><p:nvPr/>`;
  const textBody = (t: TextSpec) => `<p:txBody>${bodyPr(t)}<a:lstStyle/><a:p><a:pPr algn="${t.align ?? "l"}"/>${runsXml(t.s, t.size, t.color, t.font, t.bold, t.italic)}</a:p></p:txBody>`;
  switch (p.k) {
    case "text": return `<p:sp><p:nvSpPr>${nv(p.deco ? "npu-label" : "npu-text", true)}</p:nvSpPr><p:spPr>${xfrm(p.x, p.y, p.w, p.h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>${textBody(p.text)}</p:sp>`;
    case "rect": case "round": case "ellipse": {
      const geom = p.k === "rect" ? "rect" : p.k === "round" ? "roundRect" : "ellipse";
      return `<p:sp><p:nvSpPr>${nv(p.text ? "Box" : "Shape", !!p.text)}</p:nvSpPr><p:spPr>${xfrm(p.x, p.y, p.w, p.h)}<a:prstGeom prst="${geom}"><a:avLst/></a:prstGeom>${p.grad && p.fill ? `<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="${p.fill}"/></a:gs><a:gs pos="100000"><a:srgbClr val="${p.grad.to}"/></a:gs></a:gsLst><a:lin ang="${Math.round(((p.grad.angle + 360) % 360) * 60000)}" scaled="0"/></a:gradFill>` : fillXml(p.fill, p.alpha)}${lnXml(p.line)}</p:spPr>${p.text ? textBody(p.text) : ""}</p:sp>`;
    }
    case "pie": {
      const a1 = Math.round(((p.from - 90 + 360) % 360) * 60000), a2 = Math.round(((p.to - 90 + 360) % 360) * 60000);
      return `<p:sp><p:nvSpPr>${nv("Slice")}</p:nvSpPr><p:spPr>${xfrm(p.x, p.y, p.w, p.h)}<a:prstGeom prst="pie"><a:avLst><a:gd name="adj1" fmla="val ${a1}"/><a:gd name="adj2" fmla="val ${a2}"/></a:avLst></a:prstGeom>${fillXml(p.fill)}<a:ln w="12700"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></p:spPr></p:sp>`;
    }
    case "line": {
      const fx = p.x2 < p.x1, fy = p.y2 < p.y1;
      return `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id()}" name="Line"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${xfrm(Math.min(p.x1, p.x2), Math.min(p.y1, p.y2), Math.abs(p.x2 - p.x1), Math.abs(p.y2 - p.y1), `${fx ? ' flipH="1"' : ""}${fy ? ' flipV="1"' : ""}`)}<a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln w="${emu(p.width)}"><a:solidFill><a:srgbClr val="${p.color}"/></a:solidFill>${p.arrow ? '<a:tailEnd type="triangle" w="med" len="med"/>' : ""}</a:ln></p:spPr></p:cxnSp>`;
    }
    case "poly": {
      const xs = p.pts.map((q) => q[0]), ys = p.pts.map((q) => q[1]);
      const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(1, Math.max(...xs) - x), h = Math.max(1, Math.max(...ys) - y);
      const pt = (q: [number, number]) => `<a:pt x="${emu(q[0] - x)}" y="${emu(q[1] - y)}"/>`;
      return `<p:sp><p:nvSpPr>${nv("Line series")}</p:nvSpPr><p:spPr>${xfrm(x, y, w, h)}<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${emu(w)}" h="${emu(h)}" fill="none"><a:moveTo>${pt(p.pts[0])}</a:moveTo>${p.pts.slice(1).map((q) => `<a:lnTo>${pt(q)}</a:lnTo>`).join("")}</a:path></a:pathLst></a:custGeom><a:noFill/><a:ln w="${emu(p.width)}" cap="rnd"><a:solidFill><a:srgbClr val="${p.color}"/></a:solidFill><a:round/></a:ln></p:spPr></p:sp>`;
    }
    case "table": {
      const cols = Math.max(1, ...p.rows.map((r) => r.length)), cw = p.w / cols;
      const ln = (tag: string) => `<a:${tag} w="6350"><a:solidFill><a:srgbClr val="${p.line}"/></a:solidFill></a:${tag}>`;
      const cell = (txt: string, head: boolean, y: number) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${/^-?[\d.,%]+$/.test(txt) && !head ? '<a:pPr algn="r"/>' : ""}${runsXml(txt || " ", p.size, head ? "FFFFFF" : p.text, p.font, head)}</a:p></a:txBody><a:tcPr anchor="ctr">${ln("lnL")}${ln("lnR")}${ln("lnT")}${ln("lnB")}${fillXml(head ? p.head : y % 2 ? p.stripe : p.bg)}</a:tcPr></a:tc>`;
      return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id()}" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${emu(p.x)}" y="${emu(p.y)}"/><a:ext cx="${emu(cw) * cols}" cy="${emu(p.rowH) * p.rows.length}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${Array(cols).fill(`<a:gridCol w="${emu(cw)}"/>`).join("")}</a:tblGrid>${p.rows.map((r, y) => `<a:tr h="${emu(p.rowH)}">${Array.from({ length: cols }, (_, x) => cell(r[x] ?? "", y === 0, y)).join("")}</a:tr>`).join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    }
    case "image": {
      const rid = media(p.file);
      return rid ? `<p:pic><p:nvPicPr><p:cNvPr id="${id()}" name="Picture" descr="${esc(p.alt)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/>@@CROP:${p.file}:${p.w}:${p.h}@@<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(p.x, p.y, p.w, p.h)}<a:prstGeom prst="${p.w < SLIDE_PT.w && !p.contain ? "roundRect" : "rect"}"><a:avLst>${p.w < SLIDE_PT.w && !p.contain ? '<a:gd name="adj" fmla="val 3500"/>' : ""}</a:avLst></a:prstGeom></p:spPr></p:pic>` : "";
    }
  }
}

/** The part of a picture that stays when it is cut to fill a box (a:srcRect, in thousandths of a percent). */
function cropXml(pic: Pic, w: number, h: number): string {
  const ar = w / h, par = pic.w / pic.h;
  if (!(par > 0) || Math.abs(ar - par) < 0.01) return "";
  if (par > ar) { const keep = ar / par, side = Math.round(((1 - keep) / 2) * 100000); return `<a:srcRect l="${side}" r="${side}"/>`; }
  const keep = par / ar, side = Math.round(((1 - keep) / 2) * 100000);
  return `<a:srcRect t="${side}" b="${side}"/>`;
}

function slidePptx(laid: Laid, index: number, pics: Pics, addMedia: (file: string) => string | null): string {
  let n = 1;
  const id = () => ++n;
  const prim = (p: Prim) => primXml(p, id, addMedia).replace(/@@CROP:(.+?):([\d.]+):([\d.]+)@@/g, (_, f, w, h) => (pics[f] ? cropXml(pics[f], Number(w), Number(h)) : ""));
  const parts: string[] = laid.below.map(prim);
  if (laid.title) {
    const t = laid.title;
    parts.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id()}" name="Title ${index + 1}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(t.x, t.y, t.w, t.h)}</p:spPr><p:txBody>${bodyPr(t.spec, true)}<a:lstStyle/><a:p><a:pPr algn="${t.spec.align ?? "l"}"/>${runsXml(t.spec.s, t.spec.size, t.spec.color, t.spec.font, t.spec.bold)}</a:p></p:txBody></p:sp>`);
  }
  if (laid.body) {
    const b = laid.body;
    const paras = b.paras.map((p) => {
      const ind = Math.round(p.size * 1.1 * EMU);
      const pPr = p.bullet
        ? `<a:pPr marL="${ind * (p.level + 1)}" indent="-${ind}" lvl="${p.level}" algn="l"><a:spcBef><a:spcPts val="${Math.round(p.size * 45)}"/></a:spcBef><a:buClr><a:srgbClr val="${b.color}"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="${p.level ? "–" : "•"}"/></a:pPr>`
        : `<a:pPr marL="0" indent="0" algn="${b.align === "ctr" ? "ctr" : "l"}"><a:spcBef><a:spcPts val="${Math.round(p.size * 45)}"/></a:spcBef><a:buNone/></a:pPr>`;
      return `<a:p>${pPr}${runsXml(p.text, p.size, b.color, b.font)}</a:p>`;
    }).join("");
    parts.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id()}" name="Content ${index + 1}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(b.x, b.y, b.w, b.h)}</p:spPr><p:txBody>${bodyPr(undefined, true)}<a:lstStyle/>${paras}</p:txBody></p:sp>`);
  }
  parts.push(...laid.above.map(prim));
  return `${P.XML_HEAD}<p:sld ${P.NS_A}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${laid.bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${parts.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

const notesXml = (text: string) => `${P.XML_HEAD}<p:notes ${P.NS_A}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${text.split("\n").map((l) => `<a:p><a:r><a:rPr lang="en-US" dirty="0"/><a:t>${escText(l)}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;

const EMBEDDABLE: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif" };

export async function buildPptx(src: string, pics: Pics = {}): Promise<Uint8Array> {
  const { slides, laid, theme } = layoutAll(src, pics);
  const list = laid.length ? laid : [layoutSlide({ title: "", lines: [], table: null, notes: "" }, theme, { index: 0, count: 1, pics })];
  const withNotes = list.some((l) => l.notes);
  const CT = "application/vnd.openxmlformats-officedocument.presentationml";
  const media: ZipFiles = {};
  const mediaOf = new Map<string, string>(); // picture file -> media path
  const exts = new Set<string>();
  const files: ZipFiles = {};
  list.forEach((l, i) => {
    const relsList: { id: string; type: string; target: string }[] = [{ id: "rId1", type: "slideLayout", target: "../slideLayouts/slideLayout1.xml" }];
    let next = 2;
    const mine = new Map<string, string>();
    const addMedia = (file: string): string | null => {
      const pic = pics[file];
      const ext = pic && EMBEDDABLE[pic.mime];
      if (!pic?.bytes || !ext) return null;
      if (!mine.has(file)) {
        if (!mediaOf.has(file)) { const path = `ppt/media/image${mediaOf.size + 1}.${ext}`; media[path] = pic.bytes; mediaOf.set(file, path); exts.add(ext); }
        const rid = `rId${next++}`;
        mine.set(file, rid);
        relsList.push({ id: rid, type: "image", target: `../${mediaOf.get(file)!.replace(/^ppt\//, "")}` });
      }
      return mine.get(file)!;
    };
    const xml = slidePptx(l, i, pics, addMedia);
    if (l.notes) relsList.push({ id: `rId${next++}`, type: "notesSlide", target: `../notesSlides/notesSlide${i + 1}.xml` });
    files[`ppt/slides/slide${i + 1}.xml`] = toBytes(xml);
    files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = toBytes(P.rels(relsList));
    if (l.notes) {
      files[`ppt/notesSlides/notesSlide${i + 1}.xml`] = toBytes(notesXml(l.notes));
      files[`ppt/notesSlides/_rels/notesSlide${i + 1}.xml.rels`] = toBytes(P.rels([{ id: "rId1", type: "notesMaster", target: "../notesMasters/notesMaster1.xml" }, { id: "rId2", type: "slide", target: `../slides/slide${i + 1}.xml` }]));
    }
  });
  const imageTypes: [string, string][] = [...exts].map((e) => [e, e === "jpg" ? "image/jpeg" : `image/${e}`]);
  Object.assign(files, media, {
    "[Content_Types].xml": toBytes(P.contentTypes([...P.DEFAULT_TYPES, ...imageTypes], [
      ["/ppt/presentation.xml", `${CT}.presentation.main+xml`],
      ["/ppt/slideMasters/slideMaster1.xml", `${CT}.slideMaster+xml`],
      ["/ppt/slideLayouts/slideLayout1.xml", `${CT}.slideLayout+xml`],
      ["/ppt/theme/theme1.xml", "application/vnd.openxmlformats-officedocument.theme+xml"],
      ...(withNotes ? [["/ppt/notesMasters/notesMaster1.xml", `${CT}.notesMaster+xml`], ["/ppt/theme/theme2.xml", "application/vnd.openxmlformats-officedocument.theme+xml"]] as [string, string][] : []),
      ...list.map((_, i): [string, string] => [`/ppt/slides/slide${i + 1}.xml`, `${CT}.slide+xml`]),
      ...list.flatMap((l, i): [string, string][] => (l.notes ? [[`/ppt/notesSlides/notesSlide${i + 1}.xml`, `${CT}.notesSlide+xml`]] : [])),
      ...P.CORE_PROPS_TYPES
    ])),
    "_rels/.rels": toBytes(P.rels([{ id: "rId1", type: "officeDocument", target: "ppt/presentation.xml" }, ...P.CORE_PROPS_RELS])),
    "docProps/core.xml": toBytes(P.CORE_PROPS),
    "docProps/app.xml": toBytes(P.APP_PROPS),
    "ppt/presentation.xml": toBytes(`${P.XML_HEAD}<p:presentation ${P.NS_A}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>${withNotes ? `<p:notesMasterIdLst><p:notesMasterId r:id="rId${list.length + 3}"/></p:notesMasterIdLst>` : ""}<p:sldIdLst>${list.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${P.SLIDE_W}" cy="${P.SLIDE_H}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`),
    "ppt/_rels/presentation.xml.rels": toBytes(P.rels([
      { id: "rId1", type: "slideMaster", target: "slideMasters/slideMaster1.xml" },
      { id: "rId2", type: "theme", target: "theme/theme1.xml" },
      ...list.map((_, i) => ({ id: `rId${i + 3}`, type: "slide", target: `slides/slide${i + 1}.xml` })),
      ...(withNotes ? [{ id: `rId${list.length + 3}`, type: "notesMaster", target: "notesMasters/notesMaster1.xml" }] : [])
    ])),
    "ppt/slideMasters/slideMaster1.xml": toBytes(P.SLIDE_MASTER),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": toBytes(P.rels([{ id: "rId1", type: "slideLayout", target: "../slideLayouts/slideLayout1.xml" }, { id: "rId2", type: "theme", target: "../theme/theme1.xml" }])),
    "ppt/slideLayouts/slideLayout1.xml": toBytes(P.SLIDE_LAYOUT),
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": toBytes(P.rels([{ id: "rId1", type: "slideMaster", target: "../slideMasters/slideMaster1.xml" }])),
    "ppt/theme/theme1.xml": toBytes(P.themeXml(theme))
  });
  if (withNotes) {
    files["ppt/notesMasters/notesMaster1.xml"] = toBytes(P.NOTES_MASTER);
    files["ppt/notesMasters/_rels/notesMaster1.xml.rels"] = toBytes(P.rels([{ id: "rId1", type: "theme", target: "../theme/theme2.xml" }]));
    files["ppt/theme/theme2.xml"] = toBytes(P.NOTES_THEME);
  }
  void slides;
  return writeZip(files);
}
