// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { FigureProgress } from "../src/renderer/FigureProgress";

/**
 * What shows while a figure is written or mended: the right words for each kind, a clock
 * once it takes a while, the reason a drawing failed (cut when long), and the faulty line
 * struck with the mended one under it.
 */

afterEach(() => { cleanup(); vi.useRealTimers(); });
const show = (p: Parameters<typeof FigureProgress>[0]) => render(createElement(FigureProgress, p));

describe("figure progress", () => {
  it("names what is drawn or written for each kind", () => {
    const cases: [Parameters<typeof FigureProgress>[0]["kind"], string][] = [
      ["chart", "Drawing the chart"], ["diagram", "Drawing the diagram"], ["figures", "Drawing the figures"], ["cards", "Drawing the cards"],
      ["quiz", "Writing the quiz"], ["checklist", "Writing the list"], ["sheet", "Writing the sheet"],
    ];
    for (const [kind, text] of cases) {
      const { container } = show({ kind });
      expect(container.querySelector(".shimmer")!.textContent).toBe(text);
      expect(container.querySelector(".fp-svg")).not.toBeNull();
      cleanup();
    }
  });

  it("says it is correcting, why, and which line it mended", () => {
    const why = "x".repeat(200);
    const { container } = show({ kind: "diagram", fixing: true, why, source: { lines: ["graph TD", "A-->", ""], at: 1, now: "A-->B" } });
    expect(container.querySelector(".shimmer")!.textContent).toBe("Correcting the diagram");
    expect(container.querySelector(".fp-why")!.textContent).toHaveLength(119);
    expect(container.querySelector(".fp-src .gone")!.textContent).toBe("A-->");
    expect(container.querySelector(".fp-src .fixed")!.textContent).toBe("A-->B");
    expect(container.querySelector(".fp-scan")).not.toBeNull();
    cleanup();
    const before = show({ kind: "chart", fixing: true, why: "short", source: { lines: ["{"], at: 0 } });
    expect(before.container.querySelector(".fp-src .err")!.textContent).toBe("{");
    expect(before.container.querySelector(".fp-why")!.textContent).toBe("short");
  });

  it("shows a clock once the figure takes a few seconds", () => {
    vi.useFakeTimers();
    const { container } = show({ kind: "chart" });
    expect(container.querySelector(".fp-line em")).toBeNull();
    act(() => { vi.advanceTimersByTime(3500); });
    expect(container.querySelector(".fp-line em")).not.toBeNull();
    expect(screen.getByRole("status")).toBeTruthy();
  });
});
