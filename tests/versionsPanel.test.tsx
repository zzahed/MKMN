// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { VersionsPanel } from "../src/renderer/VersionsPanel";
import { VersionBook, type HistoryStorage } from "../src/core/versionBook";
import type { History } from "../src/core/versions";
import type { Artifact } from "../src/shared/types";

/**
 * The versions of a file, against the real version book: who changed what, the
 * differences between any two versions, and choosing, going back to, renaming and
 * deleting a version, each saying what it did.
 */

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

let book: VersionBook;
const ART: Artifact = { id: "a1", kind: "code", language: "python", title: "script.py", content: "", source: { type: "manual" } } as unknown as Artifact;

beforeEach(() => {
  const histories = new Map<string, History>();
  const store: HistoryStorage = { get: (id) => histories.get(id), put: (h) => void histories.set(h.id, h), drop: (id) => void histories.delete(id), list: () => [...histories.values()] };
  let arts: Artifact[] = [ART];
  book = new VersionBook(store, { list: () => arts, upsert: (a) => { arts = [...arts.filter((x) => x.id !== (a as Artifact).id), a as Artifact]; }, remove: (id) => { arts = arts.filter((x) => x.id !== id); } });
  book.save({ ...ART, content: "print(1)\n" }, 1_000);
  book.save({ ...ART, content: "print(1)\nprint(2)\n" }, 2_000);
  book.save({ ...ART, content: "print(3)\nprint(2)\n" }, 3_000);
  (window as unknown as { mkmn: unknown }).mkmn = {
    artifactVersions: async (id: string) => book.versions(id),
    artifactVersionText: async (id: string, v: string) => book.text(id, v),
    artifactVersionAction: async (id: string, a: never) => book.act(id, a),
  };
});

const mount = (artifactId = "a1") => {
  const onBack = vi.fn(), onApplied = vi.fn();
  const r = render(createElement(VersionsPanel, { artifactId, title: "script.py", language: "python", onBack, onApplied }));
  return { ...r, onBack, onApplied };
};
const items = (c: HTMLElement) => [...c.querySelectorAll(".ver-item")] as HTMLElement[];

describe("the versions of a file", () => {
  it("lists every version, marks the one in use and the base, and goes back to the file", async () => {
    const { container, onBack } = mount();
    await waitFor(() => expect(items(container)).toHaveLength(3));
    expect(screen.getByText("in use")).toBeTruthy();
    expect(screen.getByText("base")).toBeTruthy();
    expect(screen.getByText(/3 versions/)).toBeTruthy();
    fireEvent.click(screen.getByText("← Back to the file"));
    expect(onBack).toHaveBeenCalled();
  });

  it("says when a file has no versions", async () => {
    mount("unknown");
    await waitFor(() => expect(screen.getByText("This file has no versions yet.")).toBeTruthy());
  });

  it("shows what changed from the parent, the version in use or any other, and the whole text", async () => {
    const { container } = mount();
    await waitFor(() => expect(container.querySelector(".diff")).not.toBeNull());
    expect(container.querySelector(".diff-row.add")!.textContent).toContain("print(3)");
    expect(container.querySelector(".diff-row.del")!.textContent).toContain("print(1)");
    fireEvent.click(screen.getByText("Text"));
    await waitFor(() => expect(container.querySelector(".artifact-code")!.textContent).toContain("print(3)"));
    fireEvent.click(screen.getByText("Changes"));
    // the first version has nothing before it
    const first = items(container).find((el) => el.textContent!.includes("base"))!;
    fireEvent.click(first);
    await waitFor(() => expect(screen.getByText("This is the first version: there is nothing before it.")).toBeTruthy());
    // compared with the version in use
    fireEvent.change(container.querySelector("select")!, { target: { value: "main" } });
    await waitFor(() => expect(container.querySelector(".diff")).not.toBeNull());
  });

  it("uses an older version as main, then goes back to one, saying what each did", async () => {
    const { container, onApplied } = mount();
    await waitFor(() => expect(items(container)).toHaveLength(3));
    const first = items(container).find((el) => el.textContent!.includes("base"))!;
    fireEvent.click(first);
    fireEvent.click(within(first).getByText("Use as main"));
    await waitFor(() => expect(screen.getByText("This version is now the one in use.")).toBeTruthy());
    expect(onApplied).toHaveBeenCalledTimes(1);
    fireEvent.click(within(items(container).find((el) => el.getAttribute("aria-current") === "true")!).getByText("Go back to it"));
    await waitFor(() => expect(screen.getByText("Went back: a new version was added, nothing was deleted.")).toBeTruthy());
    expect(items(container)).toHaveLength(4);
  });

  it("renames a version on Enter and drops the change on Escape", async () => {
    const { container, onApplied } = mount();
    await waitFor(() => expect(items(container)).toHaveLength(3));
    const sel = items(container).find((el) => el.getAttribute("aria-current") === "true")!;
    fireEvent.click(within(sel).getByText("Rename"));
    const input = sel.querySelector("input")!;
    fireEvent.change(input, { target: { value: "Final" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.getByText("Final")).toBeTruthy());
    expect(onApplied).not.toHaveBeenCalled();
    fireEvent.click(within(items(container).find((el) => el.getAttribute("aria-current") === "true")!).getByText("Rename"));
    fireEvent.keyDown(container.querySelector(".ver-item input")!, { key: "Escape" });
    expect(container.querySelector(".ver-item input")).toBeNull();
  });

  it("deletes a version only once the person confirms, never the one in use", async () => {
    const { container } = mount();
    await waitFor(() => expect(items(container)).toHaveLength(3));
    const inUse = items(container).find((el) => el.getAttribute("aria-current") === "true")!;
    expect((within(inUse).getByText("Delete") as HTMLButtonElement).disabled).toBe(true);
    const first = items(container).find((el) => el.textContent!.includes("base"))!;
    fireEvent.click(first);
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(within(first).getByText("Delete"));
    expect(items(container)).toHaveLength(3);
    fireEvent.click(within(first).getByText("Delete"));
    await waitFor(() => expect(screen.getByText("Version deleted.")).toBeTruthy());
    expect(items(container)).toHaveLength(2);
  });
});
