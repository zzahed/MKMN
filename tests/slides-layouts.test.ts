import { describe, expect, it } from "vitest";
import {
  THEMES, buildPptx, chartPrims, changedSlide, clipPhrase, colorOf, deckHtml, deckPrintHtml, figuresOfDeck, fitParas, imageSize,
  layoutAll, layoutSlide, parseStyle, picFromData, plain, primsSvg, slideHtml, slideProblems, slidesOf, styledTheme, themeOf,
  trimSlide, tweakTheme, wikiFile, wikiFilesIn, type Pic, type Prim, type Slide
} from "../src/core/slides";
import { figureKey } from "../src/core/figures";
import { fromBytes, readZip } from "../src/core/zip";

const base = THEMES[0];
const dark = THEMES.find((t) => t.dark)!;

/** A PNG header that says w × h (the rest of the file is never read by the layout). */
function pngBytes(w: number, h: number): Uint8Array {
  const b = new Uint8Array(40);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  b.set([(w >>> 24) & 255, (w >>> 16) & 255, (w >>> 8) & 255, w & 255], 16);
  b.set([(h >>> 24) & 255, (h >>> 16) & 255, (h >>> 8) & 255, h & 255], 20);
  return b;
}
const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const pic = (w: number, h: number, credit = "Photo: A, CC BY (Wikimedia Commons)"): Pic => {
  const bytes = pngBytes(w, h);
  return { dataUrl: `data:image/png;base64,${toB64(bytes)}`, bytes, mime: "image/png", w, h, credit };
};
const slide = (o: Partial<Slide>): Slide => ({ title: "A title", lines: [], table: null, notes: "", ...o });
const opts = { index: 2, count: 5, pics: {} };
const kinds = (ps: Prim[]) => ps.map((p) => p.k);

describe("colours and styles a slide asks for", () => {
  it("reads hex, short hex and colour names, and nothing else", () => {
    expect(colorOf("#1a2B3c")).toBe("1A2B3C");
    expect(colorOf("abc")).toBe("AABBCC");
    expect(colorOf(" Navy ")).toBe("1E3A8A");
    expect(colorOf("not-a-colour")).toBeUndefined();
  });
  it("parses every key of a Style line and ignores unknown values", () => {
    const st = parseStyle('bg=navy accent2=teal bg2=#000 bgkind=nonsense seed=12 font="segoe_ui" titlefont=Georgia size=big color=gold');
    expect(st).toMatchObject({ bg: "1E3A8A", accent2: "0D9488", bg2: "000000", seed: 12, size: "large", accent: "CA8A04" });
    expect(st?.bgkind).toBeUndefined();
    expect(parseStyle("size=s")?.size).toBe("small");
    // an unknown value leaves the key without a value
    expect(parseStyle("size=medium")?.size).toBeUndefined();
    expect(parseStyle("seed=abc")?.seed).toBeUndefined();
    expect(parseStyle("no keys at all")).toBeUndefined();
  });
  it("makes the text light on a dark background and dark on a light one", () => {
    const onNavy = styledTheme(base, { bg: "0F172A" });
    expect(onNavy.dark).toBe(true);
    const onCream = styledTheme(dark, { bg: "FFF8F0" });
    expect(onCream.dark).toBe(false);
    expect(styledTheme(base)).toBe(base);
  });
  it("replaces an accent that would vanish into the background, and keeps a readable one", () => {
    const same = styledTheme(base, { bg: "FFFFFF", accent: "FEFEFE" });
    expect(same.accent).not.toBe("FEFEFE");
    const kept = styledTheme(base, { bg: "FFFFFF", accent: "1E3A8A", accent2: "DC2626", seed: 3, bg2: "EEEEEE" });
    expect(kept.accent).toBe("1E3A8A");
    expect(kept.bgseed).toBe(3);
  });
  it("uses the body font for titles too unless a title font is given", () => {
    const font = parseStyle("font=Georgia")?.font;
    expect(font).toBeDefined();
    const t = styledTheme(base, { font });
    expect(t.titleFont).toBe(font);
  });
});

describe("the theme line of a deck", () => {
  it("falls back to the first theme when none is named", () => {
    expect(themeOf("# Hello").id).toBe(base.id);
  });
  it("finds a listed theme by name and applies the changes after the bar", () => {
    const other = THEMES[3];
    const t = themeOf(`Theme: ${other.name} | deco=band cover=split pattern=grid title=000000 text=111111 accent3=teal power=3\n---\n# A`);
    expect(t.deco).toBe("band");
    expect(t.cover).toBe("split");
    expect(t.pattern).toBe("grid");
    expect(t.bgpower).toBe(1);
  });
  it("keeps the theme's own decoration when the asked one is unknown", () => {
    const t = tweakTheme(base, "deco=zigzag cover=nope pattern=dots power=abc");
    expect(t.deco).toBe(base.deco);
    expect(t.cover).toBe(base.cover);
  });
});

describe("reading the slide text", () => {
  it("reads wikimedia addresses, even badly encoded ones", () => {
    expect(wikiFile("wikimedia:File:Mount_Fuji.jpg")).toBe("Mount Fuji.jpg");
    expect(wikiFile("wikimedia:Bad%E0%A4%A.jpg")).toBe("Bad%E0%A4%A.jpg");
    expect(wikiFile("https://example.com/a.jpg")).toBeNull();
  });
  it("strips bold, italic and code marks", () => {
    expect(plain("**bold** and *it* and `code`")).toBe("bold and it and code");
  });
  it("reads every kind of line a slide may hold", () => {
    const src = [
      "Theme: ocean",
      "# Cover title",
      "Subtitle: the subtitle line",
      "---",
      "# Everything",
      "## A second heading",
      "Layout: compare",
      "Layout: unknown-layout",
      "Flow: Plan -> Build → Test => Ship",
      "Flow: only-one",
      "- Style: bg=navy accent=gold",
      "Callout: Watch this | Someone",
      "Quote: To be or not — Hamlet",
      "Quote: a third block is plain text",
      "Stats: 42% | of users; 3x | faster; | empty",
      "Timeline: 2020 | start; 2021 | growth",
      "Timeline: lonely | event",
      "Column: Pros | fast; cheap",
      "Column: Cons | slow",
      "Column: Extra | x",
      "Column: Fourth | y",
      "Column: | headless",
      "![A mountain](wikimedia:File:Fuji.jpg)",
      "![Second](wikimedia:Other.jpg)",
      "![Not wiki](https://x/y.png)",
      "1. numbered",
      "  - nested",
      "\t- tabbed",
      "```mermaid",
      "graph TD; A-->B",
      "```",
      "```chart",
      "second figure is ignored",
      "```",
      "```diagram",
      "```",
      "Notes: first note",
      "second note line",
    ].join("\n");
    const [cover, s] = slidesOf(src);
    expect(cover.title).toBe("Cover title");
    expect(cover.lines[0].text).toBe("the subtitle line");
    expect(s.title).toBe("Everything");
    expect(s.lines[0]).toMatchObject({ text: "A second heading", bullet: false });
    expect(s.layout).toBe("compare");
    expect(s.flow).toEqual(["Plan", "Build", "Test", "Ship"]);
    expect(s.style).toMatchObject({ bg: "1E3A8A" });
    expect(s.blocks).toEqual([{ kind: "callout", text: "Watch this", by: "Someone" }, { kind: "quote", text: "To be or not", by: "Hamlet" }]);
    expect(s.stats).toEqual([{ value: "42%", label: "of users" }, { value: "3x", label: "faster" }]);
    expect(s.timeline).toHaveLength(2);
    expect(s.columns?.map((c) => c.head)).toEqual(["Pros", "Cons", "Extra"]);
    expect(s.image).toEqual({ caption: "A mountain", file: "Fuji.jpg" });
    expect(s.figure).toEqual({ lang: "mermaid", raw: "graph TD; A-->B" });
    expect(s.notes).toBe("first note\nsecond note line");
    expect(s.lines.some((l) => l.text === "nested" && l.level === 1)).toBe(true);
    expect(figuresOfDeck(src)).toHaveLength(1);
    expect(wikiFilesIn(src)).toEqual(["Fuji.jpg"]);
  });
  it("turns a table after a Chart line into a chart of the asked kind", () => {
    const deck = (k: string) => slidesOf(`# T\nChart: ${k}\n| a | b |\n|---|---|\n| x | 1 |`)[0];
    expect(deck("donut").chart).toBe("pie");
    expect(deck("curve").chart).toBe("line");
    expect(deck("columns").chart).toBe("bar");
    expect(deck("bar").table).toEqual([["a", "b"], ["x", "1"]]);
    expect(slidesOf("# T\n| a | b |\n| x | 1 |")[0].chart).toBeUndefined();
  });
  it("keeps a slide that has only a layout, and drops an empty chunk", () => {
    expect(slidesOf("Layout: agenda\n---\n   \n---")).toHaveLength(1);
  });
});

describe("pictures", () => {
  it("reads the size of PNG, GIF and JPEG headers", () => {
    expect(imageSize(pngBytes(640, 480))).toEqual({ w: 640, h: 480, mime: "image/png" });
    const gif = new Uint8Array(16); gif.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x20, 0x01, 0x10, 0x00]);
    expect(imageSize(gif)).toEqual({ w: 288, h: 16, mime: "image/gif" });
    // SOI, an APP0 segment of 4 bytes, a stray byte, then SOF0 with h=100 w=200
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x03, 0x00]);
    expect(imageSize(jpg)).toEqual({ w: 200, h: 100, mime: "image/jpeg" });
    const noFrame = new Uint8Array([0xff, 0xd8, 0xff, 0xc4, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    expect(imageSize(noFrame)).toBeNull();
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull();
  });
  it("reads a data address back into bytes and size", () => {
    const p = pic(300, 200);
    const back = picFromData(p.dataUrl!, "credit");
    expect(back).toMatchObject({ mime: "image/png", w: 300, h: 200, credit: "credit" });
    expect(picFromData("data:text/plain;base64,aGVsbG8=", "c")).toMatchObject({ mime: "text/plain", w: 0, h: 0 });
    expect(picFromData("data:image/png;base64,***", "c")).toBeNull();
    expect(picFromData("https://x/y.png", "c")).toBeNull();
  });
});

describe("charts drawn as shapes", () => {
  const rows = [["Year", "Sales", "Costs"], ["2022", "1,200", "-300"], ["2023", "15000", "2.5M"], ["2024", "n/a", "40"]];
  it("draws bars below the axis for negative values", () => {
    const ps = chartPrims("bar", rows, 0, 0, 600, 300, base);
    const bars = ps.filter((p) => p.k === "rect" && p.w > 12);
    expect(bars.length).toBe(6);
    // a legend for two series
    expect(ps.some((p) => p.k === "text" && p.text.s === "Sales")).toBe(true);
    // the scale labels use k; a value that is not a number ("2.5M", "n/a") counts as 0
    expect(ps.some((p) => p.k === "text" && /k$/.test(p.text.s))).toBe(true);
  });
  it("draws a line with a point per value", () => {
    const ps = chartPrims("line", [["x", "y"], ["a", "1"], ["b", "3"]], 0, 0, 400, 200, dark);
    expect(kinds(ps).filter((k) => k === "poly")).toHaveLength(1);
    expect(kinds(ps).filter((k) => k === "ellipse")).toHaveLength(2);
  });
  it("draws a pie with a legend in percent, skipping empty slices", () => {
    const ps = chartPrims("pie", [["k", "v"], ["A", "3"], ["B", "1"], ["C", "0"]], 0, 0, 500, 250, base);
    expect(kinds(ps).filter((k) => k === "pie")).toHaveLength(2);
    expect(ps.some((p) => p.k === "text" && p.text.s.endsWith("75%"))).toBe(true);
    const whole = chartPrims("pie", [["k", "v"], ["All", "5"]], 0, 0, 500, 250, base).find((p) => p.k === "pie");
    expect(whole && whole.k === "pie" && whole.to).toBeLessThan(360);
  });
  it("draws nothing for a table with no rows", () => {
    expect(chartPrims("bar", [["a", "b"]], 0, 0, 100, 100, base)).toEqual([]);
  });
  it("shrinks text until it fits, and says when it cannot", () => {
    const short = fitParas([{ text: "one line", level: 0, bullet: true }], 400, 300, 30);
    expect(short).toMatchObject({ fits: true });
    expect(short.paras[0].size).toBe(30);
    const long = fitParas(Array.from({ length: 30 }, () => ({ text: "a long line of text ".repeat(6), level: 1, bullet: true })), 300, 100, 30);
    expect(long.fits).toBe(false);
    expect(long.paras[0].size).toBe(12);
  });
});

describe("laying out each kind of slide", () => {
  it("draws a picture with a short title as a full-page hero with its credit", () => {
    const s = slide({ image: { caption: "", file: "f.png" }, lines: [{ text: "under it", level: 0, bullet: false }] });
    const laid = layoutSlide(s, base, { ...opts, pics: { "f.png": pic(800, 600) } });
    expect(laid.below[0]).toMatchObject({ k: "image", w: 960, h: 540 });
    expect(laid.body?.align).toBe("ctr");
    expect(laid.above.some((p) => p.k === "text" && p.text.s.includes("Wikimedia"))).toBe(true);
  });
  it("draws the named cover, section and closing layouts", () => {
    for (const layout of ["cover", "section", "closing"] as const) {
      const laid = layoutSlide(slide({ layout, lines: [{ text: "sub", level: 0, bullet: false }] }), base, opts);
      expect(laid.title?.spec.s).toBe("A title");
    }
  });
  it("draws a quote from the quote block, or from the first line", () => {
    const q = layoutSlide(slide({ layout: "quote", blocks: [{ kind: "quote", text: "Words", by: "Author" }] }), base, opts);
    expect(q.above.some((p) => p.k === "text" && p.text.s === "— Author")).toBe(true);
    const fromLine = layoutSlide(slide({ layout: "quote", lines: [{ text: "From the line", level: 0, bullet: false }] }), base, opts);
    expect(fromLine.above.some((p) => p.k === "text" && p.text.s === "From the line")).toBe(true);
  });
  it("draws a big number with its label and what it means", () => {
    const laid = layoutSlide(slide({ layout: "bignumber", stats: [{ value: "$27.6bn", label: "revenue" }], lines: [{ text: "up 4%", level: 0, bullet: true }] }), dark, opts);
    expect(laid.above.some((p) => p.k === "text" && p.text.s === "$27.6bn")).toBe(true);
    expect(laid.body?.paras[0].text).toBe("up 4%");
    // without a figure the named layout falls back to the plain one
    const plainOne = layoutSlide(slide({ layout: "bignumber", lines: [{ text: "x", level: 0, bullet: true }] }), base, opts);
    expect(plainOne.above.some((p) => p.k === "text" && p.text.s === "$27.6bn")).toBe(false);
  });
  it("numbers the agenda in two columns past four topics", () => {
    const lines = Array.from({ length: 6 }, (_, i) => ({ text: `Topic ${i + 1}`, level: 0, bullet: true }));
    const laid = layoutSlide(slide({ layout: "agenda", lines }), base, opts);
    const numbers = laid.above.filter((p) => p.k === "text" && /^0\d$/.test(p.text.s));
    expect(numbers).toHaveLength(6);
    const xs = new Set(laid.above.filter((p) => p.k === "round").map((p) => (p as { x: number }).x));
    expect(xs.size).toBe(2);
  });
  it("draws blocks alone in the middle, or on top of the other content", () => {
    const alone = layoutSlide(slide({ blocks: [{ kind: "callout", text: "Alone" }, { kind: "quote", text: "Q", by: "B" }] }), base, opts);
    expect(alone.body).toBeUndefined();
    const withText = layoutSlide(slide({ blocks: [{ kind: "callout", text: "Band" }], lines: [{ text: "a", level: 0, bullet: true }] }), base, opts);
    expect(withText.above.some((p) => p.k === "round")).toBe(true);
    const tooLong = layoutSlide(slide({ blocks: [{ kind: "quote", text: "word ".repeat(400) }] }), base, opts);
    expect(tooLong.overflow).toContain("The text blocks are too long for the slide.");
  });
  it("draws a timeline and figures above the text, or alone", () => {
    const tl = [{ when: "2020", what: "a" }, { when: "2021", what: "b" }];
    const st = [{ value: "1", label: "one" }, { value: "2", label: "two" }];
    const alone = layoutSlide(slide({ timeline: tl }), base, opts);
    expect(alone.above.length).toBeGreaterThan(0);
    const both = layoutSlide(slide({ timeline: tl, stats: st, lines: [{ text: "x", level: 0, bullet: false }] }), base, opts);
    expect(both.body).toBeDefined();
    const statsAlone = layoutSlide(slide({ stats: st }), base, opts);
    expect(statsAlone.body).toBeUndefined();
  });
  it("draws columns and says when their text cannot fit", () => {
    const ok = layoutSlide(slide({ columns: [{ head: "A", lines: ["x"] }, { head: "B", lines: ["y"] }] }), base, opts);
    expect(ok.overflow).toEqual([]);
    const huge = layoutSlide(slide({ columns: [{ head: "A", lines: ["word ".repeat(3000)] }] }), base, opts);
    expect(huge.overflow).toContain("The text of the columns is too long for the slide.");
  });
  it("sets two to five short lines as numbered cards", () => {
    const lines = ["first point", "second point", "third point"].map((text) => ({ text, level: 0, bullet: true }));
    const laid = layoutSlide(slide({ lines }), base, opts);
    expect(laid.above.filter((p) => p.k === "ellipse" && p.text)).toHaveLength(3);
    expect(laid.body).toBeUndefined();
    // a small style turns the cards off
    const small = layoutSlide(slide({ lines, style: { size: "small" } }), base, opts);
    expect(small.body?.paras).toHaveLength(3);
  });
  it("sets long or many lines as a text body, larger for a large style", () => {
    const lines = Array.from({ length: 7 }, (_, i) => ({ text: `point ${i}`, level: i % 2, bullet: true }));
    const normal = layoutSlide(slide({ lines }), base, opts);
    const large = layoutSlide(slide({ lines, style: { size: "large" } }), base, opts);
    expect(large.body!.paras[0].size).toBeGreaterThanOrEqual(normal.body!.paras[0].size);
    const overflow = layoutSlide(slide({ lines: Array.from({ length: 40 }, () => ({ text: "x ".repeat(60), level: 0, bullet: true })) }), base, opts);
    expect(overflow.overflow[0]).toMatch(/too long for the slide \(40 lines\)/);
  });
  it("puts a visual beside the text: picture, figure, flow, chart or table", () => {
    const lines = Array.from({ length: 7 }, (_, i) => ({ text: `p${i}`, level: 0, bullet: true }));
    const withPic = layoutSlide(slide({ lines, image: { caption: "cap", file: "f.png" } }), base, { ...opts, pics: { "f.png": pic(400, 300) } });
    expect(withPic.above.some((p) => p.k === "image")).toBe(true);
    expect(withPic.above.some((p) => p.k === "text" && p.text.s.startsWith("cap ·"))).toBe(true);
    const noCredit = layoutSlide(slide({ lines, image: { caption: "", file: "f.png" } }), base, { ...opts, pics: { "f.png": pic(400, 300, "") } });
    expect(noCredit.above.filter((p) => p.k === "text" && p.text.italic && p.text.font === "Calibri")).toHaveLength(0);

    // a figure the window has not drawn yet takes no room; a drawn one is shown whole and centred
    const fig = "# Figure\n```mermaid\ngraph TD; A-->B\n```";
    expect(layoutAll(fig).laid[0].above.some((p) => p.k === "image")).toBe(false);
    const key = figureKey("mermaid", "graph TD; A-->B");
    const drawn = layoutAll(fig, { [key]: pic(400, 100) }).laid[0].above.find((p) => p.k === "image");
    expect(drawn).toMatchObject({ contain: true, file: key });
    expect(drawn && drawn.k === "image" && drawn.w / drawn.h).toBeCloseTo(4);
    const unsized = layoutAll(fig, { [key]: { ...pic(1, 1), w: 0, h: 0 } }).laid[0].above.find((p) => p.k === "image");
    expect(unsized).toBeDefined();

    const flow = layoutSlide(slide({ flow: ["a", "b", "c"] }), base, opts);
    expect(flow.above.some((p) => p.k === "line" && p.arrow)).toBe(true);
    const chart = layoutSlide(slide({ table: [["k", "v"], ["a", "1"]], chart: "bar" }), base, opts);
    expect(chart.above.some((p) => p.k === "rect")).toBe(true);
    const table = layoutSlide(slide({ table: [["k", "v"], ["a", "1"]] }), base, opts);
    expect(table.above.some((p) => p.k === "table")).toBe(true);
  });
});

describe("problems a slide shows before it is drawn", () => {
  it("names each limit it breaks", () => {
    const s = slide({
      title: "",
      lines: Array.from({ length: 8 }, () => ({ text: "word ".repeat(20), level: 0, bullet: true })),
      blocks: [{ kind: "callout", text: "w ".repeat(40) }],
      stats: [{ value: "12345678901", label: "x" }],
      columns: [{ head: "a b c d e", lines: [] }],
      notes: "n ".repeat(70),
    });
    const p = slideProblems(s, { bg: "", below: [], above: [], notes: "", overflow: ["laid"] });
    expect(p[0]).toMatch(/no title/);
    expect(p.join("\n")).toMatch(/Too many lines/);
    expect(p.join("\n")).toMatch(/text block is too long/);
    expect(p.join("\n")).toMatch(/figure is too long/);
    expect(p.join("\n")).toMatch(/column is too long/);
    expect(p.join("\n")).toMatch(/notes are too long/);
    expect(p).toContain("laid");
    expect(slideProblems(slide({ title: "one two three four five six seven eight nine ten" }))[0]).toMatch(/title is too long/);
  });
  it("cuts a phrase at a clause or before a dangling word", () => {
    expect(clipPhrase("one two three", 5)).toBe("one two three");
    expect(clipPhrase("alpha beta gamma, delta epsilon zeta eta", 5)).toBe("alpha beta gamma");
    expect(clipPhrase("we went home and then we ate supper late", 5)).toBe("we went home");
    expect(clipPhrase("alpha beta gamma delta of the end", 6)).toBe("alpha beta gamma delta");
  });
  it("brings every part of a slide within the limits", () => {
    const t = trimSlide(slide({
      lines: Array.from({ length: 9 }, () => ({ text: "x", level: 0, bullet: true })),
      blocks: [{ kind: "quote", text: "a" }],
      stats: [{ value: "123456789012", label: "l" }],
      timeline: Array.from({ length: 9 }, () => ({ when: "a very long date here", what: "w" })),
      columns: [{ head: "h", lines: ["1", "2", "3", "4"] }],
    }));
    expect(t.lines).toHaveLength(6);
    expect(t.stats?.[0].value).toHaveLength(10);
    expect(t.timeline).toHaveLength(7);
    expect(t.timeline?.[0].when).toHaveLength(12);
    expect(t.columns?.[0].lines).toHaveLength(3);
  });
});

describe("the HTML preview", () => {
  const deck = "Theme: ocean\n# Cover\n---\n# Facts\n- **bold** and *it*\n- `code`\nNotes: said aloud\n---\n# Chart\nChart: line\n| k | v |\n| a | 1 |\n| b | 2 |";
  it("numbers each slide and shows the pick button when asked", () => {
    const html = deckHtml(deck, {}, undefined, [2]);
    expect(html).toContain('data-n="2"');
    expect(html).toMatch(/class="pick on"/);
    expect(html).toContain("<b>bold</b>");
    expect(html).toContain("Notes: said aloud");
    expect(html).toContain("npuPickSlide");
  });
  it("shows one slide alone, without its number", () => {
    const one = deckHtml(deck, {}, 1);
    expect(one.match(/class="slide"/g)).toHaveLength(1);
    expect(one).not.toContain('class="no"');
  });
  it("prints the slides without their notes", () => {
    const html = deckPrintHtml(deck);
    expect(html).toContain("@page");
    expect(html).not.toContain("Notes: said aloud");
  });
  it("draws pictures and gradient shapes in the preview", () => {
    const laid = layoutSlide(slide({ image: { caption: "", file: "f.png" } }), base, { ...opts, pics: { "f.png": pic(10, 10) } });
    expect(slideHtml(laid, { "f.png": pic(10, 10) }, 0)).toContain("<img");
    const svg = primsSvg([
      { k: "rect", x: 0, y: 0, w: 10, h: 10, fill: "000000", grad: { to: "FFFFFF", angle: 45 } },
      { k: "round", x: 0, y: 0, w: 10, h: 10, alpha: 0.5, line: "000000" },
      { k: "ellipse", x: 0, y: 0, w: 10, h: 10, fill: "111111", alpha: 0.2, line: "222222" },
      { k: "pie", x: 0, y: 0, w: 10, h: 10, from: 0, to: 270, fill: "333333" },
      { k: "line", x1: 0, y1: 0, x2: 5, y2: 5, color: "444444", width: 1, arrow: true },
      { k: "poly", pts: [[0, 0], [1, 1]], color: "555555", width: 2 },
    ]);
    expect(svg).toContain("linearGradient");
    expect(svg).toContain(' rx="14"');
    expect(svg).toContain("<polygon");
    expect(svg).toContain("<polyline");
    expect(svg).toMatch(/A5 5 0 1 1/);
  });
  it("finds the first slide that changed", () => {
    expect(changedSlide("# a\n---\n# b", "# a\n---\n# c")).toBe(1);
    expect(changedSlide("Theme: x\n---\n# a", "Theme: y\n---\n# a")).toBeNull();
    expect(changedSlide("# a\n---\n# b", "# a")).toBe(0);
    expect(changedSlide("# a", "# a")).toBeNull();
  });
});

describe("the PowerPoint file", () => {
  it("writes slides, notes, a cropped picture and its media once", async () => {
    const src = [
      "# Hero", "![](wikimedia:Wide.png)", "---",
      "# Beside", "- one", "- two", "- three", "- four", "- five", "- six", "- seven", "![cap](wikimedia:Wide.png)", "Notes: speak", "---",
      "# Tall", "![](wikimedia:Tall.png)", "- a", "- b", "- c", "- d", "- e", "- f", "- g", "---",
      "# Pie", "Chart: pie", "| k | v |", "| a | 1 |", "| b | 2 |", "---",
      "# Line", "Chart: line", "| k | v | w |", "| a | 1 | 2 |", "| b | 2 | 1 |", "---",
      "# Table", "| k | v |", "| a | 1 |", "| b | -2.5 |", "---",
      "# Flow", "Flow: a -> b -> c",
    ].join("\n");
    const pics = { "Wide.png": pic(1600, 400), "Tall.png": pic(200, 900), "Other.gif": { mime: "image/webp", w: 1, h: 1, credit: "" } };
    const files = await readZip(await buildPptx(src, pics));
    expect(Object.keys(files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))).toHaveLength(7);
    expect(Object.keys(files).filter((f) => f.startsWith("ppt/media/"))).toEqual(["ppt/media/image1.png", "ppt/media/image2.png"]);
    expect(files["ppt/notesSlides/notesSlide2.xml"]).toBeDefined();
    expect(fromBytes(files["ppt/presentation.xml"])).toContain("notesMasterIdLst");
    const s1 = fromBytes(files["ppt/slides/slide1.xml"]);
    expect(s1).toMatch(/<a:srcRect l="\d+" r="\d+"\/>/);
    expect(s1).not.toContain("@@CROP");
    expect(fromBytes(files["ppt/slides/slide3.xml"])).toMatch(/<a:srcRect t="\d+" b="\d+"\/>/);
    expect(fromBytes(files["ppt/slides/slide4.xml"])).toContain('prst="pie"');
    expect(fromBytes(files["ppt/slides/slide5.xml"])).toContain("<a:custGeom>");
    expect(fromBytes(files["ppt/slides/slide6.xml"])).toContain('<a:pPr algn="r"/>');
    expect(fromBytes(files["ppt/slides/slide7.xml"])).toContain("Line");
    expect(fromBytes(files["[Content_Types].xml"])).toContain('Extension="png"');
  });
  it("writes one empty slide for an empty deck, without notes parts", async () => {
    const files = await readZip(await buildPptx(""));
    expect(files["ppt/slides/slide1.xml"]).toBeDefined();
    expect(files["ppt/notesMasters/notesMaster1.xml"]).toBeUndefined();
  });
  it("leaves out a picture it cannot embed", async () => {
    const files = await readZip(await buildPptx("# x\n![](wikimedia:Odd.webp)", { "Odd.webp": { dataUrl: "data:image/webp;base64,AA==", bytes: new Uint8Array([0]), mime: "image/webp", w: 2, h: 1, credit: "" } }));
    expect(Object.keys(files).some((f) => f.startsWith("ppt/media/"))).toBe(false);
  });
});
