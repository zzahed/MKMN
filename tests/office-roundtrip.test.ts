import { describe, expect, it } from "vitest";
import { blockToMarkdown, buildOffice, docHtml, officeForModel, officeKindOf, officePreview, readOffice, runsOf, sheetsPrintHtml } from "../src/core/office";
import { figureKey } from "../src/core/figures";
import { readZip, fromBytes } from "../src/core/zip";

/**
 * Office files made from the text form and read back into it: what a person sees in Word,
 * Excel or PowerPoint is what the model wrote, and what the model reads of an attached
 * file is what the file holds.
 */

const png = (() => { const b = new Uint8Array(40); b.set([0x89, 0x50, 0x4e, 0x47]); b[19] = 200; b[23] = 100; return b; })();

describe("names and inline text", () => {
  it("knows each office kind, macro files included", () => {
    expect(officeKindOf("report.DOCM")).toBe("docx");
    expect(officeKindOf("a.xlsm")).toBe("xlsx");
    expect(officeKindOf("deck.pptx")).toBe("pptx");
    expect(officeKindOf("notes.txt")).toBeNull();
  });
  it("splits bold, italic, underscored bold and code into runs", () => {
    expect(runsOf("a **b** *c* __d__ `e` f")).toEqual([{ t: "a " }, { t: "b", b: true }, { t: " " }, { t: "c", i: true }, { t: " " }, { t: "d", b: true }, { t: " " }, { t: "e" }, { t: " f" }]);
    expect(runsOf("")).toEqual([{ t: "" }]);
  });
});

describe("blocks the app draws, as markdown a Word file can hold", () => {
  it("turns figures, cards, checklists, quizzes and sheets into tables and lists", () => {
    expect(blockToMarkdown("kpi", "Revenue | $12M | up 4%")).toContain("| Revenue | $12M | up 4% |");
    expect(blockToMarkdown("cards", "What is 2+2? | 4")).toContain("| Question | Answer |");
    expect(blockToMarkdown("checklist", "- [x] done\n- [ ] todo")).toBe("- ☑ done\n- ☐ todo");
    const quiz = blockToMarkdown("quiz", "Q: Capital of France?\n+ Paris\n- Rome\nWhy: it is.");
    expect(quiz).toContain("**1. Capital of France?**");
    expect(quiz).toContain("- Paris ✓");
    expect(blockToMarkdown("sheet", "| a | b |\n| 2 | =A2*2 |")).toContain("| 2 | 4 |");
    for (const lang of ["kpi", "cards", "checklist", "quiz", "sheet"]) expect(blockToMarkdown(lang, "")).toBeNull();
    expect(blockToMarkdown("python", "x = 1")).toBeNull();
  });
});

describe("Word", () => {
  const src = [
    "# Report", "Intro **bold** and *italic*,", "soft wrapped.", "", "## Lists", "- one", "  - nested", "1. first", "2. second", "", "- again",
    "| Name | Score |", "|---|---|", "| Ann | 3 |", "", "```js", "let x = 1;", "```", "```", "", "```", "---", "```mermaid", "graph TD; A-->B", "```",
    "```chart", "{}", "```", "```kpi", "Users | 10k", "```", "<pagebreak/>", "Last line.",
  ].join("\n");
  it("writes a document Word opens and reads it back as the same text", async () => {
    const pics = { [figureKey("mermaid", "graph TD; A-->B")]: { bytes: png, mime: "image/png", w: 200, h: 100, credit: "", dataUrl: "data:image/png;base64,AA==" } };
    const bytes = await buildOffice("docx", src, pics);
    const files = await readZip(bytes);
    expect(files["word/media/figure1.png"]).toBeDefined();
    const xml = fromBytes(files["word/document.xml"]);
    expect(xml).toContain("Heading1");
    expect(xml).toContain("chart not drawn");
    expect(xml).toContain('w:type="page"');
    const back = await readOffice("docx", bytes);
    expect(back).toContain("# Report");
    expect(back).toContain("Intro **bold** and *italic*, soft wrapped.");
    expect(back).toMatch(/- one/);
    expect(back).toMatch(/1\. first/);
    expect(back).toContain("| Ann | 3 |");
    expect(back).toContain("Users");
  });
  it("draws the document as one printable page", () => {
    const html = docHtml(src, { [figureKey("mermaid", "graph TD; A-->B")]: { mime: "image/png", w: 1, h: 1, credit: "", dataUrl: "data:image/png;base64,AA==" } });
    expect(html).toContain("<h1>Report</h1>");
    expect(html).toContain("<ul>");
    expect(html).toContain("<ol>");
    expect(html).toContain("<pre>let x = 1;</pre>");
    expect(html).toContain('<img src="data:image/png;base64,AA=="');
    expect(html).toContain("<i>(chart not drawn)</i>");
    expect(html).toContain("break-after:page");
    expect(html).toContain("<th>Name</th>");
  });
  it("refuses a damaged file with a message", async () => {
    await expect(readOffice("docx", new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });
});

describe("Excel", () => {
  const src = "## Sales\n| Item | Qty | Price | Total |\n|---|---|---|---|\n| Pen | 3 | 1.5 | =B2*C2 |\n| Ink | 2 | 4 | =B3*C3 |\n| Sum | | | =SUM(D2:D3) |\n| Flag | TRUE | text | =1/0 |\n## Notes\n| just text |";
  it("writes a workbook and reads back its sheets, values and formulas", async () => {
    const bytes = await buildOffice("xlsx", src);
    const back = await readOffice("xlsx", bytes);
    expect(back).toContain("## Sales");
    expect(back).toContain("=B2*C2");
    expect(back).toContain("=SUM(D2:D3)");
    expect(back).toContain("## Notes");
    expect(back).toContain("just text");
  });
  it("gives the model the formulas' results with the text", () => {
    const text = officeForModel("xlsx", src);
    expect(text).toContain("[Calculated results of the formulas]");
    expect(text).toContain("Sales!D4 =SUM(D2:D3) = 12.5");
    expect(officeForModel("xlsx", "| a |")).not.toContain("Calculated");
    expect(officeForModel("docx", "# x")).toMatch(/^\[Word document, shown as text/);
  });
  it("previews the grid with numbers, errors, formulas and the cell tools when asked", () => {
    const html = officePreview("xlsx", src, {}, undefined, true, true);
    expect(html).toContain('class="h"');
    expect(html).toContain('title="=B2*C2"');
    expect(html).toMatch(/class="e"[^>]*>#DIV\/0!/);
    expect(html).toContain("npuPick");
    expect(html).toContain("npuEditCell");
    expect(officePreview("xlsx", "no table")).toContain("No sheet yet.");
    expect(officePreview("xlsx", src)).not.toContain("npuEditCell");
  });
  it("prints the sheets with their formulas worked out", () => {
    const html = sheetsPrintHtml(src);
    expect(html).toContain("<h2>Sales</h2>");
    expect(html).toContain("<td>12.5</td>");
  });
});

describe("PowerPoint", () => {
  it("writes a deck and reads back its slides, tables and notes", async () => {
    const src = "# Cover\nSubtitle\n---\n# Facts\n- one\n- two\n| k | v |\n| a | 1 |\nNotes: say this";
    const back = await readOffice("pptx", await buildOffice("pptx", src));
    expect(back).toContain("# Cover");
    expect(back).toContain("# Facts");
    expect(back).toMatch(/one/);
    expect(back).toContain("| a | 1 |");
    expect(back).toMatch(/Notes: say this/);
    expect(officePreview("pptx", src, {}, [1])).toContain('class="pick on"');
  });
});
