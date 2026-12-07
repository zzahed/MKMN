// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { Explore } from "../src/renderer/Explore";
import type { BrowseResult, BrowseRow } from "../src/shared/types";

/**
 * Exploring models from every source: filters by kind, fit, size, source and quant (each
 * chip counting what it would give), saving models to compare them side by side, Docker
 * models that need a version picked, and reading further down a long list.
 */

const row = (o: Partial<BrowseRow>): BrowseRow => ({
  source: "hf", repo: "org/model", ref: "org/model:Q4_0", url: "", engine: "llama_cpp", downloads: 1200, likes: 30, updated: "2026-11-01T00:00:00Z", description: null,
  paramsB: 4, architecture: "qwen3", isMoe: false, pipeline: "text-generation", tags: [], contextLength: 32768, quants: ["Q4_0"], quant: "Q4_0", hasQ4_0: true, estGB: 2.3, needsVersion: false,
  verdict: { level: "green", reasons: ["fits"], contextTokens: 8192, estNpuGB: 3, estTokPerSec: 20, installAllowed: true },
  ...o,
} as BrowseRow);

const ROWS: BrowseRow[] = [
  row({ repo: "org/small-q4", paramsB: 2 }),
  row({ repo: "org/big-moe", paramsB: 30, isMoe: true, quant: "Q8_0", estGB: 30, verdict: { level: "red", reasons: ["NPU memory limit is an estimate", "too big"], contextTokens: 0, estNpuGB: 0, estTokPerSec: null, installAllowed: false } as never }),
  row({ source: "docker", repo: "ai/gemma3", ref: "ai/gemma3", paramsB: null, needsVersion: true, quant: null, estGB: null, downloads: 0, likes: 0, updated: null, verdict: { level: "amber", reasons: [] } as never }),
  row({ source: "aihub", repo: "qualcomm/Qwen3-1.7B", engine: "qairt" as never, paramsB: 1.7, quant: "w4a16", description: "Native bundle" }),
];

let browse: ReturnType<typeof vi.fn>;
beforeEach(() => {
  localStorage.clear();
  browse = vi.fn(async (q: { limit: number }) => ({ rows: ROWS, scanned: q.limit, notes: ["Docker Hub: offline", "ModelScope: blocked"] }) as BrowseResult);
  (window as unknown as { mkmn: unknown }).mkmn = {
    browse,
    dockerVariants: vi.fn(async () => [{ tag: "4B-Q4_0", ref: "ai/gemma3:4B-Q4_0", quant: "Q4_0", paramsB: 4, sizeGB: 2.4, updated: null, verdict: { level: "green", reasons: ["fits"] } }, { tag: "27B", ref: "ai/gemma3:27B", quant: null, paramsB: 27, sizeGB: null, updated: null, verdict: { level: "red", reasons: [] } }]),
  };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const mount = (query = "") => { const onOpen = vi.fn(); render(createElement(Explore, { query, onOpen, busy: false })); return { onOpen }; };
const chip = (label: string) => [...document.querySelectorAll("button.filter-chip")].find((b) => b.querySelector("span")?.textContent === label) as HTMLButtonElement;
const shown = () => [...document.querySelectorAll(".browse-row strong")].map((e) => e.textContent);

describe("exploring models", () => {
  it("lists what every source found, with what each source could not give", async () => {
    mount();
    await waitFor(() => expect(shown()).toHaveLength(4));
    expect(screen.getByText("4 shown")).toBeTruthy();
    expect(screen.getByText("2 sources unavailable")).toBeTruthy();
    expect(screen.getAllByText("Native NPU").length).toBeGreaterThan(0);
    expect(screen.getByText(/several sizes/)).toBeTruthy();
    expect(screen.getAllByText(/1,200 downloads/).length).toBe(3);
  });

  it("filters by fit and by size, counts what is hidden, and resets", async () => {
    mount();
    await waitFor(() => expect(shown()).toHaveLength(4));
    fireEvent.click(chip("Unlikely or unknown"));
    expect(shown()).not.toContain("org/big-moe");
    expect(screen.getByText(/1 hidden by filters/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Largest model size in billions of parameters"), { target: { value: "3" } });
    expect(shown()).toEqual(["org/small-q4", "qualcomm/Qwen3-1.7B"]);
    expect(screen.getByText("0B – 3B")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Smallest model size in billions of parameters"), { target: { value: "2" } });
    expect(shown()).toEqual(["org/small-q4"]);
    fireEvent.click(screen.getByText("Reset filters"));
    expect(shown()).toHaveLength(4);
  });

  it("requires a kind of model on one click and excludes it on the next", async () => {
    mount();
    await waitFor(() => expect(shown()).toHaveLength(4));
    const moe = chip("MoE");
    fireEvent.click(moe);
    expect(shown()).toEqual(["org/big-moe"]);
    fireEvent.click(moe);
    expect(screen.getByText("No MoE")).toBeTruthy();
    expect(shown()).not.toContain("org/big-moe");
    fireEvent.click(chip("No MoE"));
    expect(shown()).toHaveLength(4);
  });

  it("asks again when the sources, quantization or order change", async () => {
    mount();
    await waitFor(() => expect(browse).toHaveBeenCalled());
    fireEvent.click(chip("Docker Hub"));
    await waitFor(() => expect(browse.mock.calls.at(-1)![0].sources).toEqual(["aihub", "hf"]));
    expect(screen.getByText(/Sources and quantization · changed/)).toBeTruthy();
    fireEvent.click(chip("Q4_0"));
    await waitFor(() => expect(browse.mock.calls.at(-1)![0].quants).toEqual(["other4", "other"]));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "trending" } });
    await waitFor(() => expect(browse.mock.calls.at(-1)![0].sort).toBe("trending"));
  });

  it("opens a model to check it, and picks a Docker version first", async () => {
    const { onOpen } = mount();
    await waitFor(() => expect(shown()).toHaveLength(4));
    const docker = document.querySelectorAll(".browse-row")[2] as HTMLElement;
    fireEvent.click(within(docker).getByText("Versions"));
    await waitFor(() => expect(within(docker).getByText("4B-Q4_0")).toBeTruthy());
    expect(within(docker).getByText(/size \?/)).toBeTruthy();
    fireEvent.click(within(docker).getAllByText("Check and install")[0]);
    expect(onOpen).toHaveBeenCalledWith("ai/gemma3:4B-Q4_0");
    fireEvent.click(within(docker).getByText("Hide versions"));
    fireEvent.click(within(document.querySelectorAll(".browse-row")[0] as HTMLElement).getByText("Check and install"));
    expect(onOpen).toHaveBeenLastCalledWith("org/model:Q4_0");
  });

  it("says when the versions of a Docker model cannot be read", async () => {
    (window as unknown as { mkmn: { dockerVariants: unknown } }).mkmn.dockerVariants = vi.fn(async () => { throw new Error("rate limited"); });
    mount();
    await waitFor(() => expect(shown()).toHaveLength(4));
    fireEvent.click(screen.getByText("Versions"));
    await waitFor(() => expect(screen.getByText("rate limited")).toBeTruthy());
  });

  it("shows the error of a search that failed", async () => {
    browse.mockRejectedValueOnce(new Error("no network"));
    mount("qwen");
    await waitFor(() => expect(screen.getByText("no network")).toBeTruthy());
  });

  it("reads further down Hugging Face on request, and by itself when a filter leaves too little", async () => {
    mount();
    await waitFor(() => expect(shown()).toHaveLength(4));
    fireEvent.click(screen.getByText("Look further on Hugging Face (100 looked at)"));
    await waitFor(() => expect(browse.mock.calls.at(-1)![0].limit).toBe(200));
    fireEvent.click(chip("Thinking"));
    await waitFor(() => expect(browse.mock.calls.at(-1)![0].limit).toBeGreaterThanOrEqual(400));
  });
});

describe("saved models", () => {
  it("keeps saved models, compares them side by side and clears them on confirmation", async () => {
    const { onOpen } = mount();
    await waitFor(() => expect(shown()).toHaveLength(4));
    const stars = () => [...document.querySelectorAll("button.star")] as HTMLButtonElement[];
    fireEvent.click(stars()[0]);
    fireEvent.click(stars()[1]);
    expect(JSON.parse(localStorage.getItem("open-npu.savedModels")!)).toHaveProperty(["hf:org/small-q4"]);
    fireEvent.click(screen.getByText("★ Saved (2)"));
    expect(shown()).toEqual(["org/small-q4", "org/big-moe"]);
    fireEvent.click(screen.getByText("Compare 2 side by side"));
    expect(screen.getByText("Fits my NPU", { selector: "th" })).toBeTruthy();
    expect(screen.getByText("30B (MoE)")).toBeTruthy();
    expect(screen.getByText("~20 tok/s")).toBeTruthy();
    fireEvent.click(screen.getAllByText("Check and install")[0]);
    expect(onOpen).toHaveBeenCalledWith("org/model:Q4_0");
    fireEvent.click(screen.getAllByText("Remove")[1]);
    expect(screen.getByText("★ Saved (1)")).toBeTruthy();
    // with one saved model left there is nothing to compare: the list is back
    expect(screen.queryByText("Back to the list")).toBeNull();
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(screen.getByText("Clear saved"));
    expect(screen.getByText("★ Saved (1)")).toBeTruthy();
    fireEvent.click(screen.getByText("Clear saved"));
    expect(screen.getByText("★ Saved (0)")).toBeTruthy();
    expect(screen.getByText(/Nothing saved yet/)).toBeTruthy();
    fireEvent.click(screen.getByText("All models"));
    await waitFor(() => expect(shown()).toHaveLength(4));
  });

  it("searches the saved models by the words typed, and reads a broken saved list as empty", async () => {
    localStorage.setItem("open-npu.savedModels", JSON.stringify({ "hf:org/small-q4": ROWS[0], "hf:org/big-moe": ROWS[1] }));
    mount("small");
    fireEvent.click(screen.getByText("★ Saved (2)"));
    expect(shown()).toEqual(["org/small-q4"]);
    cleanup();
    localStorage.setItem("open-npu.savedModels", "{broken");
    mount();
    expect(screen.getByText("★ Saved (0)")).toBeTruthy();
  });
});
