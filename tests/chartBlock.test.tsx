// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { ChartBlock } from "../src/renderer/ChartBlock";

/**
 * A chart a model wrote, drawn in the chat: its sliders change the curve and the results,
 * the pointer reads a value off it, the JSON can be shown and copied, and a chart that
 * cannot be drawn is mended (by hand first, then by the model) or explained.
 */

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const draw = (raw: unknown, live?: boolean) => render(createElement(ChartBlock, { raw: typeof raw === "string" ? raw : JSON.stringify(raw), live }));
const setApi = (fixBlock: (kind: string, text: string, why: string) => Promise<string | null>) => { (window as unknown as { mkmn: unknown }).mkmn = { fixBlock }; };

describe("a calculator chart", () => {
  const calc = {
    type: "line", title: "Savings", note: "Monthly compounding.",
    params: [{ id: "P", label: "Start", min: 0, max: 5000, value: 1000, unit: "€" }],
    x: { min: 0, max: 10, label: "Years" }, yLabel: "Amount",
    series: [{ name: "Balance", y: "P*(1+0.05)^x" }],
    outputs: [{ label: "After 10 years", y: "P*(1+0.05)^x", unit: "€" }],
    formulas: [{ label: "Rule", tex: "A = [[P]] \\cdot 1.05^{10}" }],
  };

  it("shows its inputs first, then the results, the formula and the curve", () => {
    const { container } = draw(calc);
    expect(screen.getByText("Savings")).toBeTruthy();
    expect(screen.getByText("After 10 years")).toBeTruthy();
    expect(screen.getByText("Monthly compounding.")).toBeTruthy();
    expect(container.querySelector(".chart-params")!.compareDocumentPosition(container.querySelector("svg")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector(".chart-param-unit")?.textContent).toBe("€");
  });

  it("works the results out again when a slider or the exact field changes", () => {
    const { container } = draw(calc);
    const before = container.querySelector(".chart-output strong")!.textContent;
    fireEvent.change(screen.getByLabelText("Start"), { target: { value: "2000" } });
    const after = container.querySelector(".chart-output strong")!.textContent;
    expect(after).not.toBe(before);
    fireEvent.change(screen.getByLabelText("Start, exact value"), { target: { value: "3000.5" } });
    expect((screen.getByLabelText("Start, exact value") as HTMLInputElement).value).toBe("3000.5");
    // an empty field is ignored, not read as zero
    fireEvent.change(screen.getByLabelText("Start, exact value"), { target: { value: "" } });
    expect((screen.getByLabelText("Start") as HTMLInputElement).value).toBe("3000.5");
  });

  it("switches to its JSON and back, and offers the JSON file to export", () => {
    draw(calc);
    fireEvent.click(screen.getByText("View JSON"));
    expect(screen.getByText("View chart")).toBeTruthy();
    fireEvent.click(screen.getByText("Export"));
    expect(screen.getByText("JSON file")).toBeTruthy();
    fireEvent.click(screen.getByText("View chart"));
    expect(screen.getByText("SVG")).toBeTruthy();
    expect(screen.getByText("PNG")).toBeTruthy();
  });

  it("copies its text and says so", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    draw(calc);
    fireEvent.click(screen.getByText("Copy"));
    await waitFor(() => expect(screen.getByText("Copied")).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith(JSON.stringify(calc));
  });
});

describe("each kind of chart", () => {
  it("draws stacked and side-by-side bars and reads a value under the pointer", () => {
    const { container } = draw({ type: "bar", stack: true, title: "Sales", labels: ["Jan", "Feb"], series: [{ name: "A", data: [3, -1] }, { name: "B", data: [2, 4] }] });
    expect(container.querySelectorAll("rect.chart-bar").length).toBe(4);
    const area = container.querySelector('rect[fill="transparent"]')!;
    area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 544, height: 248, right: 544, bottom: 248, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerMove(area, { clientX: 10, clientY: 10 });
    expect(container.querySelector(".chart-tiphead")?.textContent).toBe("Jan");
    fireEvent.pointerLeave(area);
    expect(container.querySelector(".chart-tiphead")).toBeNull();
    cleanup();
    const side = draw({ type: "bar", labels: ["a", "b"], series: [{ data: [1, 2] }, { data: [2, 1] }] });
    expect(side.container.querySelectorAll("rect.chart-bar").length).toBe(4);
  });

  it("draws an area, a line with a guide on hover, and a scatter with point titles", () => {
    const area = draw({ type: "area", x: { min: 0, max: 4 }, series: [{ name: "s", y: "x^2" }] });
    expect(area.container.querySelectorAll("path").length).toBeGreaterThanOrEqual(2);
    const r = area.container.querySelector('rect[fill="transparent"]')!;
    r.getBoundingClientRect = () => ({ left: 0, top: 0, width: 544, height: 248, right: 544, bottom: 248, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerMove(r, { clientX: 300 });
    expect(area.container.querySelector(".chart-guide")).not.toBeNull();
    cleanup();
    const sc = draw({ type: "scatter", series: [{ name: "pts", points: [[1, 2], [3, 4]] }] });
    expect(sc.container.querySelectorAll("circle title").length).toBe(2);
  });

  it("draws a pie and a radar", () => {
    const pie = draw({ type: "pie", labels: ["a", "b"], series: [{ data: [1, 3] }] });
    expect(pie.container.querySelector("svg")).not.toBeNull();
    cleanup();
    const radar = draw({ type: "radar", labels: ["speed", "size", "cost"], series: [{ name: "X", data: [1, 2, 3] }, { name: "Y", data: [3, 2, 1] }] });
    const groups = radar.container.querySelectorAll("g[opacity]");
    expect(groups.length).toBe(2);
    fireEvent.pointerEnter(groups[0]);
    expect(groups[1].getAttribute("opacity")).toBe("0.3");
    fireEvent.pointerLeave(groups[0]);
    expect(groups[1].getAttribute("opacity")).toBe("1");
  });

  it("says what is wrong when the numbers give nothing to draw", () => {
    draw({ series: [{ y: "sqrt(-1-x)" }] });
    expect(screen.getByText(/no formula gives a number/)).toBeTruthy();
  });
});

describe("a chart that cannot be drawn as written", () => {
  it("shows progress while a reply is still being written", () => {
    const { container } = draw('{"type":"line","ser', true);
    expect(container.querySelector(".chart-block")).not.toBeNull();
    expect(container.querySelector("svg.chart-svg")).toBeNull();
  });

  it("reads the usual slips of JSON as written, without asking the model", async () => {
    const fix = vi.fn(async () => null);
    setApi(fix);
    const { container } = draw('{series:[{y:"x"}],title:"Mended one"}');
    expect(screen.getByText("Mended one")).toBeTruthy();
    expect(container.querySelector("svg.chart-svg")).not.toBeNull();
    expect(fix).not.toHaveBeenCalled();
  });

  it("asks the model when it cannot, and explains when the model cannot either", async () => {
    const fix = vi.fn(async () => '{"title":"From the model","series":[{"y":"x"}]}');
    setApi(fix);
    draw('{"title":"Model one","series":[]}');
    await waitFor(() => expect(screen.getByText("Corrected automatically by the assistant.")).toBeTruthy());
    expect(fix).toHaveBeenCalledWith("chart", expect.any(String), expect.stringMatching(/no series/));
    cleanup();
    setApi(async () => null);
    draw('{"title":"Hopeless","series":[]}');
    await waitFor(() => expect(screen.getByText(/could not be drawn, even after being corrected/)).toBeTruthy());
  });
});
