import { describe, expect, it, vi } from "vitest";
import {
  chartFlaw, chartModel, chartOutputs, fmt, fmtFull, formulaLines, healChartText, linePath, mendLeakedFormulas, niceTicks,
  parseChartSpec, parseFormula, partialChartSpec, repairJson, settleCharts, xRange, type ChartSpec
} from "../src/core/chart";

const spec = (o: object): ChartSpec => {
  const s = parseChartSpec(JSON.stringify(o));
  if (typeof s === "string") throw new Error(s);
  return s;
};
const f = (src: string, names: string[] = [], vars: Record<string, number> = {}) => {
  const g = parseFormula(src, names);
  return typeof g === "string" ? g : g(vars);
};

describe("formulas", () => {
  it("follows precedence, implicit products, signs and the unicode operators", () => {
    expect(f("2^3^2")).toBe(512);
    expect(f("-2^2")).toBe(-4);
    expect(f("2^-1")).toBe(0.5);
    expect(f("3x", ["x"], { x: 2 })).toBe(6);
    expect(f("2(1+1)")).toBe(4);
    expect(f("5 × 4 ÷ 2 − 1")).toBe(9);
    expect(f("x² + x³", ["x"], { x: 2 })).toBe(12);
    expect(f("7 % 4 + +1")).toBe(4);
    expect(f("1.5e1 / .5")).toBe(30);
  });
  it("knows its functions and constants, and lets a variable named like a constant win", () => {
    expect(f("max(1, 5, 3) + min(2, 1)")).toBe(6);
    expect(f("sum(1,2,3) + avg(2,4) + average() + count(1,1)")).toBe(11);
    expect(f("round(PI)")).toBe(3);
    expect(f("e", ["e"], { e: 10 })).toBe(10);
    expect(f("sqrt(abs(-16))")).toBe(4);
  });
  it("says why a formula cannot be read", () => {
    expect(f("1 + @")).toBe('unexpected "@"');
    expect(f("foo(1)")).toBe("unknown function foo");
    expect(f("y + 1", ["x"])).toBe("unknown name y (the names are x)");
    expect(f("y", [])).toMatch(/the names are none/);
    expect(f("(1 + 2")).toBe("a bracket is not closed");
    expect(f("max(1, 2")).toBe("a bracket is not closed");
    expect(f("1 +")).toBe("the formula ends too early");
    expect(f("1 2")).toBe("unexpected \"2\"");
    expect(f(")")).toBe('unexpected ")"');
  });
});

describe("mending a model's JSON", () => {
  it("fixes each usual slip, or gives up", () => {
    expect(repairJson('{"a":1}')).toBe('{"a":1}');
    expect(JSON.parse(repairJson("{'type': 'line'}")!)).toEqual({ type: "line" });
    expect(JSON.parse(repairJson('{type: "line", x: 1,}')!)).toEqual({ type: "line", x: 1 });
    expect(JSON.parse(repairJson('{"max:30}')!)).toEqual({ max: 30 });
    expect(JSON.parse(repairJson('{"y":[[=P*2]]}')!)).toEqual({ y: "P*2" });
    expect(JSON.parse(repairJson('{"s":["{"a":1}]}')!)).toEqual({ s: [{ a: 1 }] });
    expect(JSON.parse(repairJson('{"a":[1,2')!)).toEqual({ a: [1, 2] });
    expect(JSON.parse(repairJson('```json\n{"a":"x\\"y"\n```')!)).toEqual({ a: 'x"y' });
    expect(repairJson("not json at all ::")).toBeNull();
  });
});

describe("reading a chart", () => {
  it("defaults to a line, takes aliases, and refuses an unknown or non-text type", () => {
    expect(spec({ series: [{ y: "x" }] }).type).toBe("line");
    expect(spec({ type: "Stacked-Bar", labels: ["a", "b"], series: [{ data: [1, 2] }] })).toMatchObject({ type: "bar", stack: true });
    expect(parseChartSpec('{"type":"cake","series":[{"y":"x"}]}')).toMatch(/unknown type "cake"/);
    expect(parseChartSpec('{"type":5,"series":[{"y":"x"}]}')).toMatch(/unknown type/);
    expect(parseChartSpec("[1,2]")).toBe("it must be a JSON object");
    expect(parseChartSpec("{{{")).toMatch(/not valid JSON/);
  });
  it("cleans params, and reads axis ends written as formulas of them", () => {
    const s = spec({
      params: [{ id: "t", label: "Years", min: 1, max: 30, value: 99, unit: "years-long" }, { id: "bad id" }, null, { id: "r", min: "5", max: 1 }],
      x: { min: "0", max: "t*12", step: -1, label: "Months" },
      series: [{ name: "Grow", y: "[[=x*r]]" }],
    });
    expect(s.params.map((p) => p.id)).toEqual(["t", "r"]);
    expect(s.params[0]).toMatchObject({ value: 30, unit: "years-lo" });
    expect(s.params[1].max).toBeGreaterThan(s.params[1].min);
    expect(s.x).toMatchObject({ min: 0, max: 360, step: 1, maxExpr: "t*12" });
    expect(s.series[0].y).toBe("x*r");
    expect(xRange(s, { t: 2 })).toEqual({ min: 0, max: 24 });
    // an end that cannot be read keeps the default
    expect(spec({ x: { max: "nope+" }, series: [{ y: "x" }] }).x.max).toBe(10);
  });
  it("refuses what cannot be drawn, saying what is missing", () => {
    expect(parseChartSpec('{"x":{"min":5,"max":1},"series":[{"y":"x"}]}')).toBe("x.max must be above x.min");
    expect(parseChartSpec('{"series":[]}')).toMatch(/no series/);
    expect(parseChartSpec('{"series":[{"name":"S","y":"x+"}]}')).toMatch(/formula of "S" cannot be read/);
    expect(parseChartSpec('{"type":"pie","series":[{"y":"x"}]}')).toMatch(/a pie needs/);
    expect(parseChartSpec('{"type":"radar","labels":["a"],"series":[{"data":[1]}]}')).toMatch(/a radar needs/);
    expect(parseChartSpec('{"type":"bar","series":[{"y":"x"}]}')).toMatch(/a bar chart needs/);
    expect(parseChartSpec('{"series":[{"y":"x"}],"outputs":[{"label":"R","y":"x+"}]}')).toMatch(/result "R"/);
    expect(parseChartSpec('{"series":[{"y":"x"}],"formulas":["A = [[q+]]"]}')).toMatch(/\[\[q\+\]\] which cannot be read/);
  });
  it("reads points as pairs or objects, and drops what is not a number", () => {
    const s = spec({ type: "scatter", series: [{ data: [[1, 2], { x: 3, y: 4 }, ["a", 1]] }, { points: [] }, { name: "no data" }] });
    expect(s.series).toEqual([{ name: "Series 1", points: [[1, 2], [3, 4]] }]);
    expect(parseChartSpec('{"type":"scatter","series":[{"name":"n"}]}')).toMatch(/no series/);
  });
  it("keeps outputs and formulas, in their different spellings", () => {
    const s = spec({ series: [{ y: "x" }], outputs: [{ label: "End", value: "x*2", unit: "€" }, { label: "skip" }], formulas: [{ label: "Rule", latex: "y = [[x]]" }, "plain", { tex: " " }] });
    expect(s.outputs).toEqual([{ label: "End", y: "x*2", unit: "€" }]);
    expect(s.formulas).toEqual([{ label: "Rule", tex: "y = [[x]]" }, { label: undefined, tex: "plain" }]);
    expect(spec({ series: [{ y: "x" }], formulas: "single" }).formulas).toHaveLength(1);
  });
  it("draws a reply still being written from its last complete piece", () => {
    expect(partialChartSpec('{"type":"line","series":[{"y":"x"}]}')?.type).toBe("line");
    const cut = partialChartSpec('{"type":"bar","labels":["a","b"],"series":[{"data":[1,2]},{"data":[3,');
    expect(cut?.series.map((x) => x.data)).toEqual([[1, 2], [3]]);
    expect(partialChartSpec('{"type":')).toBeNull();
  });
});

describe("what is drawn", () => {
  it("draws a radar up to a ring above the top value, and refuses all zeros", () => {
    const m = chartModel(spec({ type: "radar", labels: ["a", "b", "c"], series: [{ data: [1, 7, 3] }, { y: "x" }] }));
    expect(m.series).toHaveLength(1);
    expect(m.yMax).toBeGreaterThanOrEqual(7);
    expect(chartModel(spec({ type: "radar", labels: ["a", "b", "c"], series: [{ data: [0, 0, 0] }] })).problem).toMatch(/all zero/);
  });
  it("shares out a pie, ignoring negative parts, and refuses an empty one", () => {
    const m = chartModel(spec({ type: "donut", labels: ["a"], series: [{ data: [3, -1, 1] }] }));
    expect(m.slices?.map((s) => s.name)).toEqual(["a", "Part 2", "Part 3"]);
    expect(m.slices?.[0].share).toBe(0.75);
    expect(chartFlaw(JSON.stringify({ type: "pie", series: [{ data: [0, -2] }] }))).toMatch(/add up to nothing/);
  });
  it("draws stacked bars to the sum of their series, from zero", () => {
    const m = chartModel(spec({ type: "bar", stack: true, labels: ["a", "b"], series: [{ data: [2, 3] }, { data: [4, 5] }] }));
    expect(m.yMin).toBe(0);
    expect(m.yMax).toBeGreaterThanOrEqual(8);
    expect(m.xTicks.map((t) => t.label)).toEqual(["a", "b"]);
    expect(m.xMin).toBe(-0.5);
  });
  it("samples a formula along the axis, at most 400 points, ending on the last value", () => {
    const m = chartModel(spec({ x: { min: 0, max: 1000, step: 1 }, params: [{ id: "k", value: 2, min: 0, max: 5 }], series: [{ y: "k*x" }] }), { k: 3 });
    expect(m.series[0].pts).toHaveLength(400);
    expect(m.series[0].pts.at(-1)).toEqual({ x: 1000, y: 3000 });
    const odd = chartModel(spec({ x: { min: 0, max: 1, step: 0.3 }, series: [{ y: "x" }] }));
    expect(odd.series[0].pts.map((p) => p.x)).toEqual([0, 0.3, 0.6, 0.9, 1]);
  });
  it("follows a series' own points, and pads a single point", () => {
    const m = chartModel(spec({ type: "scatter", series: [{ points: [[5, 1], [1, 2]] }] }));
    expect(m.series[0].pts[0]).toEqual({ x: 1, y: 2 });
    expect(m.xMin).toBeLessThan(1);
    const one = chartModel(spec({ type: "scatter", series: [{ points: [[2, 2]] }] }));
    expect([one.xMin, one.xMax]).toEqual([1.5, 2.5]);
    const labelled = chartModel(spec({ type: "scatter", labels: ["p", "q"], series: [{ data: [1, 2] }] }));
    expect(labelled.xTicks.map((t) => t.label)).toEqual(["p", "q"]);
  });
  it("says when no formula gives a number", () => {
    expect(chartModel(spec({ series: [{ y: "sqrt(-1 - x)" }] })).problem).toMatch(/no formula gives a number/);
    // a flat line still gets a scale
    expect(chartModel(spec({ type: "area", series: [{ y: "0*x" }] })).yMax).toBeGreaterThan(0);
  });
  it("works out the result cards and fills the typeset formulas", () => {
    const s = spec({ params: [{ id: "P", value: 1000, min: 0, max: 5000 }], x: { min: 0, max: 2 }, series: [{ y: "P*x" }], outputs: [{ label: "Total", y: "P*x", unit: "€" }], formulas: [{ tex: "A = [[P]] \\cdot [[=P*x]] + {{x}}" }, { tex: "no marks" }] });
    expect(chartOutputs(s)).toEqual([{ label: "Total", value: 2000, text: "2 000 €" }]);
    const lines = formulaLines(s, { P: 1500 });
    expect(lines[0]).toMatchObject({ filled: true, tex: "A = 1\\,500 \\cdot 3\\,000 + 2" });
    expect(lines[1].filled).toBe(false);
  });
});

describe("numbers and paths", () => {
  it("picks round ticks, even for odd ranges", () => {
    expect(niceTicks(0, 10, 5)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(niceTicks(3, 3)).toEqual([3, 3.2, 3.4, 3.6, 3.8, 4]);
    expect(niceTicks(NaN, 1)).toEqual([0, 1]);
    expect(niceTicks(1e16, 1e16 + 1)).toEqual([1e16, 1e16 + 1]);
  });
  it("writes axis numbers short and sentence numbers in full", () => {
    expect([fmt(2.5e9), fmt(3.2e6), fmt(12500), fmt(250.4), fmt(3.14159), fmt(0.012345), fmt(0), fmt(Infinity)]).toEqual(["2.5 G", "3.2 M", "12 500", "250", "3.14", "0.012", "0", "–"]);
    expect(fmtFull(1234.567)).toBe("1 234,57");
    expect(fmtFull(NaN)).toBe("–");
  });
  it("breaks a line where a value is missing", () => {
    expect(linePath([{ x: 0, y: 0 }, { x: 1, y: NaN }, { x: 2, y: 1 }, { x: 3, y: 2 }], (x) => x, (y) => y)).toBe("M0.0 0.0M2.0 1.0L3.0 2.0");
  });
});

describe("mending charts in a reply", () => {
  const good = '{"series":[{"y":"x"}]}';
  it("leaves a good chart alone and mends a usual slip without a model", async () => {
    expect(await healChartText(good)).toEqual({ text: good, how: "none" });
    expect(await healChartText('{series:[{y:"x"}],}')).toEqual({ text: good, how: "repaired" });
  });
  it("asks the model twice at most, and keeps the last reason when it never works", async () => {
    const ask = vi.fn().mockResolvedValueOnce("still broken").mockResolvedValueOnce(good);
    expect(await healChartText('{"series":[]}', ask)).toEqual({ text: good, how: "model" });
    const never = vi.fn().mockResolvedValue('{"series":[]}');
    expect(await healChartText('{"series":[]}', never)).toEqual({ error: expect.stringMatching(/no series/) });
    expect(never).toHaveBeenCalledTimes(2);
    const throws = vi.fn().mockRejectedValue(new Error("offline"));
    expect(await healChartText('{"series":[]}', throws)).toMatchObject({ error: expect.any(String) });
  });
  it("mends each chart block of a reply in place and lists what is left", async () => {
    const text = `A\n\`\`\`chart\n{series:[{y:"x"}],}\n\`\`\`\nB\n\`\`\`chart\n{"series":[]}\n\`\`\`\nC\n\`\`\`chart\n${good}\n\`\`\``;
    const r = await settleCharts(text, async () => "nope");
    expect(r.mended).toBe(1);
    expect(r.left).toHaveLength(1);
    expect(r.text).toContain('{"series":[{"y":"x"}]}\n```\nB');
  });
  it("fills leaked placeholders with the chart's numbers and typesets bare TeX", () => {
    const text = 'The amount (A = [[P]](1+\\frac{[[r]]}{100})) grows to [[=P*2]] and (plain (words)).\n```chart\n{"params":[{"id":"P","value":100,"min":0,"max":200},{"id":"r","value":5,"min":0,"max":10}],"series":[{"y":"P*x"}]}\n```\n$[[P]]$';
    const r = mendLeakedFormulas(text);
    expect(r.mended).toBe(true);
    expect(r.text).toContain("($A = 100(1+\\frac{5}{100})$)");
    expect(r.text).toContain("grows to 200");
    expect(r.text).toContain("(plain (words))");
    expect(r.text).toContain("$[[P]]$");
    expect(mendLeakedFormulas("no chart [[P]]")).toEqual({ text: "no chart [[P]]", mended: false });
  });
});
