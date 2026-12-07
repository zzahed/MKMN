// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { RouterPanel } from "../src/renderer/RouterPanel";
import type { RouterStatus } from "../src/shared/api";
import type { Settings } from "../src/shared/types";

/**
 * The router settings: installing the small model, turning it on, choosing it, finding
 * the fastest one that answers right, and trying it on a request, with what it asked.
 */

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const STATUS: RouterStatus = { model: "Qwen3 0.6B", sizeGB: 0.5, installed: true, enabled: true, running: true, asked: 3, lastMs: 420, lastError: null, server: null, placement: { compute: "gpu", reason: "The processor was too busy" } };

function mount(status: Partial<RouterStatus>, over: Record<string, unknown> = {}) {
  const api = {
    routerStatus: vi.fn(async () => ({ ...STATUS, ...status })),
    routerCandidates: vi.fn(async () => ({ chosen: "a", candidates: [{ id: "a", name: "A", sizeGB: 0.5 }, { id: "b", name: "B", sizeGB: 1 }] })),
    routerInstall: vi.fn(async () => ({ done: true, failures: [] })),
    routerBench: vi.fn(async () => ({ chosen: "b", rows: [{ id: "a", name: "A", ms: 0, right: 0, total: 5, error: "timed out" }, { id: "b", name: "B", ms: 210, right: 5, total: 5 }] })),
    routerTest: vi.fn(async () => ({ kind: "web_code", ms: 900, rules: { category: "chat", confidence: 0.4, reason: "" }, asked: [{ id: "q_code", yes: true }, { id: "q_unknown", yes: false }] })),
    ...over,
  };
  (window as unknown as { mkmn: unknown }).mkmn = api;
  const onSave = vi.fn();
  const settings = { dynamic: { router: true } } as unknown as Settings;
  render(createElement(RouterPanel, { settings, onSave }));
  return { api, onSave };
}

describe("the router panel", () => {
  it("offers to install the router when it is missing, and says why a download did not finish", async () => {
    const { api } = mount({ installed: false }, { routerInstall: vi.fn(async () => ({ done: false, failures: ["disk full"] })) });
    const btn = await screen.findByText("Install the router (0.5 GB)");
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByText("disk full")).toBeTruthy());
    expect(api.routerInstall).toHaveBeenCalled();
  });

  it("reports an install that threw", async () => {
    mount({ installed: false }, { routerInstall: vi.fn(async () => { throw new Error("offline"); }) });
    fireEvent.click(await screen.findByText(/Install the router/));
    await waitFor(() => expect(screen.getByText("offline")).toBeTruthy());
  });

  it("shows where it runs and why, and how much it has sorted", async () => {
    mount({});
    await screen.findByText("ready");
    expect(screen.getByText(/The processor was too busy\. It stays there/)).toBeTruthy();
    expect(screen.getByText("3 requests sorted · last one 0.4 s")).toBeTruthy();
  });

  it("turns the router off and chooses another model", async () => {
    const { onSave } = mount({ running: false });
    await screen.findByText("starts with the first request");
    fireEvent.click(screen.getByLabelText(/Use the router/));
    expect(onSave).toHaveBeenCalledWith({ dynamic: { router: false } });
    await waitFor(() => expect(screen.getByText("B · 1 GB")).toBeTruthy());
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "b" } });
    expect(onSave).toHaveBeenLastCalledWith({ dynamic: { router: true, routerModel: "b" } });
  });

  it("finds the fastest model that answers right, or says none did", async () => {
    mount({});
    const btn = await screen.findByText(/Find the fas/);
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByText(/✓ B: 210 ms per question, 5 of 5 right/)).toBeTruthy());
    expect(screen.getByText("A: failed (timed out)")).toBeTruthy();
    cleanup();
    mount({}, { routerBench: vi.fn(async () => ({ chosen: null, rows: [] })) });
    const again = await screen.findByText(/Find the fas/);
    await waitFor(() => expect((again as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(again);
    await waitFor(() => expect(screen.getByText(/None answered every question right/)).toBeTruthy());
  });

  it("tries a request and shows the kind, the questions asked and what the words alone said", async () => {
    mount({});
    await screen.findByText("ready");
    fireEvent.change(screen.getByLabelText("A request to try the router on"), { target: { value: "make me a snake game" } });
    fireEvent.click(screen.getByText("Try"));
    await waitFor(() => expect(document.querySelector(".router-result")).not.toBeNull());
    const text = document.querySelector(".router-result")!.textContent!;
    expect(text).toMatch(/^Router: Web pages and games, 2 questions in 0\.9 s \(0\.45 s each\)/);
    expect(text).toMatch(/The words alone said: .* \(40 %\)/);
    expect(text).toMatch(/Does it ask for computer code.* → yes/);
    expect(text).toMatch(/q_unknown → no/);
    // an empty request cannot be tried
    fireEvent.change(screen.getByLabelText("A request to try the router on"), { target: { value: "  " } });
    expect((screen.getByText("Try") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the error of a failed try, and the router's own last error", async () => {
    mount({ lastError: "the router did not answer" }, { routerTest: vi.fn(async () => { throw new Error("busy"); }) });
    await screen.findByText("the router did not answer");
    fireEvent.click(screen.getByText("Try"));
    await waitFor(() => expect(document.querySelector(".router-result")!.textContent).toBe("busy"));
  });
});
