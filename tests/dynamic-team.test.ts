import { describe, expect, it, vi } from "vitest";
import { abortChat, chatCount, dynamicTeam, registerChat, skipStep, unregisterChat, type ChatHost } from "../src/core/chatOrchestrator";
import { DYNAMIC_DATA } from "../src/core/dynamic-data";
import type { CatalogEntry, ChatMessage, HardwareProfile, Settings } from "../src/shared/types";

/**
 * The team behind a Dynamic model: which installed model of the pack answers a request,
 * keeping to the NPU, asking the router only for what the words do not settle, and
 * saying in the note how the choice was made.
 */

const HW = { ramGB: 32, npuDetected: true, npuBudgetGB: 16, isSnapdragon: true, chipFamily: "x2" } as unknown as HardwareProfile;
const pack = DYNAMIC_DATA.packs["9B"];
const asEntry = (m: (typeof pack.models)[number], id = m.ref): CatalogEntry => ({
  id, name: m.name, repo: m.repo, quant: m.quant ?? "Q4_0", engine: "llama_cpp", role: "chat", architecture: "x", sizeGB: 5, recommendedContext: 8192, sampling: {}, dynamicRef: m.ref,
} as unknown as CatalogEntry);

function host(installed: CatalogEntry[], settings: Partial<Settings> = {}, router?: ChatHost["router"]): ChatHost {
  return {
    settings: () => settings as Settings,
    installedEntries: async () => installed,
    chatHardware: async () => HW,
    lastLoaded: () => null,
    router,
  } as unknown as ChatHost;
}
const ask = (text: string): ChatMessage[] => [{ role: "user", content: text }];

describe("the team behind a Dynamic model", () => {
  it("has no team for an unknown pack, or when none of its models is installed", async () => {
    expect(await dynamicTeam(host([]), "dynamic:nope", ask("hi"))).toBeNull();
    expect(await dynamicTeam(host([]), "dynamic:9B", ask("hi"))).toBeNull();
  });

  it("picks an installed model of the pack and names the pack and the task in its note", async () => {
    const installed = pack.models.map((m) => asEntry(m));
    const team = await dynamicTeam(host(installed), "dynamic:9B", ask("Write a Python function that reverses a list."), false);
    expect(team).not.toBeNull();
    expect(installed.map((e) => e.id)).toContain(team!.pick.entry.id);
    expect(team!.note).toMatch(new RegExp(`^Dynamic ${pack.label} · .+ → ${team!.pick.entry.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    expect(team!.note).not.toMatch(/router/);
  });

  it("leaves out a model measured off the NPU while another model of the pack runs on it", async () => {
    const [a, b] = pack.models.map((m) => asEntry(m));
    const t = await dynamicTeam(host([a, b], { placements: { [`${a.repo}:${a.quant}`]: "cpu" } } as never), "dynamic:9B", ask("hello"), false);
    expect(t!.installed.map((e) => e.id)).toEqual([b.id]);
    // when it is the only one there, it is still used
    const only = await dynamicTeam(host([a], { placements: { [`${a.repo}:${a.quant}`]: "cpu" } } as never), "dynamic:9B", ask("hello"), false);
    expect(only!.installed.map((e) => e.id)).toEqual([a.id]);
  });

  it("asks the router about a request the words do not settle, and says so", async () => {
    const installed = pack.models.map((m) => asEntry(m));
    const sort = vi.fn(async () => ({ kind: "web_code" as const }));
    const t = await dynamicTeam(host(installed, {}, { sort } as never), "dynamic:9B", ask("hmm, about that thing from before"));
    expect(sort).toHaveBeenCalled();
    expect(t!.note).toMatch(/sorted by the router$/);
    // a router that has no answer leaves the words' choice
    const none = await dynamicTeam(host(installed, {}, { sort: async () => null } as never), "dynamic:9B", ask("hmm, about that thing from before"));
    expect(none!.note).not.toMatch(/router/);
  });

  it("reads the previous request and an attached image when sorting", async () => {
    const installed = pack.models.map((m) => asEntry(m));
    const msgs: ChatMessage[] = [
      { role: "user", content: "Write a function in TypeScript" },
      { role: "assistant", content: "ok" },
      { role: "user", content: [{ type: "text", text: "and this?" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] },
    ];
    expect(await dynamicTeam(host(installed), "dynamic:9B", msgs, false)).not.toBeNull();
  });
});

describe("the turns being answered", () => {
  it("counts registered turns, stops one, and forgets it", () => {
    const before = chatCount();
    const ac = new AbortController();
    registerChat("t-x", ac);
    expect(chatCount()).toBe(before + 1);
    skipStep("t-x");
    skipStep("t-x", true);
    abortChat("t-x");
    expect(ac.signal.aborted).toBe(true);
    abortChat("not-running");
    unregisterChat("t-x");
    expect(chatCount()).toBe(before);
  });
});
