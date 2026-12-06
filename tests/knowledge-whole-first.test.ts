import { describe, it, expect } from "vitest";
import { packSections, wholeFirst, type RetrSection } from "../src/core/knowledge/retrieve";

/**
 * Recorded on the Aramco Q3 2026 interim report, "Did Aramco make a profit for Q3 2026?",
 * Qwen3-8B with a 4,778-character knowledge budget: the keyword order put p. 33 (accounting
 * policies, 4,771 characters, score 6.17) a hair above p. 1 (the results, 3,601 characters,
 * score 5.83). p. 33 did not fit whole, was cut to fill the whole budget, and the results page
 * never rode: the answer said the report gave no profit figures.
 */
const page = (doc: number, p: number, text: string): RetrSection => ({ doc, fileId: "f", file: "report.pdf", title: `[page ${p}]`, text, page: p });
const policies = page(32, 33, `IFRS 18 replaces IAS 1 and changes the statement of profit or loss. ${"x".repeat(4700)}`);
const results = page(0, 1, `Aramco announces third quarter 2026 results. Net income $36.25 billion. ${"y".repeat(3520)}`);
const glossary = page(22, 23, `Currencies and units of measurement. ${"z".repeat(3160)}`);
const BUDGET = 4778;

describe("a near tie between a section that must be cut and one that fits whole", () => {
  it("the old order loses the results page", () => {
    const packed = packSections([policies, results, glossary], [0, 1, 2], BUDGET);
    expect(packed.loadedIdx).toEqual([0]);
  });

  it("puts the one that fits whole first, so the results page rides complete", () => {
    const order = wholeFirst([policies, results, glossary], [0, 1, 2], [6.17, 5.83, 3.15], BUDGET);
    expect(order).toEqual([1, 0, 2]);
    const packed = packSections([policies, results, glossary], order, BUDGET);
    expect(packed.loaded[0].text).toBe(results.text); // whole, not cut
    expect(packed.loadedIdx).toContain(0); // the policies page still rides, cut to what is left
  });

  it("keeps the order when the next one is not close, or does not fit either", () => {
    expect(wholeFirst([policies, results, glossary], [0, 1, 2], [6.17, 3.0, 2.9], BUDGET)).toEqual([0, 1, 2]);
    const big = page(5, 6, "w".repeat(6000));
    expect(wholeFirst([policies, big], [0, 1], [6.17, 6.1], BUDGET)).toEqual([0, 1]);
  });

  it("keeps the order when the top section fits whole", () => {
    expect(wholeFirst([results, policies], [0, 1], [6.17, 6.1], BUDGET)).toEqual([0, 1]);
  });
});
