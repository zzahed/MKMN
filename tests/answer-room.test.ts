import { describe, it, expect } from "vitest";
import { streamComplete } from "../src/core/chat";
import { Gateway } from "../src/core/harness/gateway";
import type { ChatEvent, ChatMessage } from "../src/shared/types";

/**
 * Recorded on Qwen3-8B (GenieX, 4,096-token window, effort High), the follow-up "in term of
 * dollar value" in the Aramco project: the request took 3,265 tokens, the model spent all 832
 * tokens left on thinking, and the turn ended "done" with an empty answer.
 */

const sse = (chunks: object[]) => new Response(new ReadableStream({ start(c) { for (const j of chunks) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(j)}\n\n`)); c.enqueue(new TextEncoder().encode("data: [DONE]\n\n")); c.close(); } }));
const delta = (content: string, finish?: string) => ({ choices: [{ delta: { content }, finish_reason: finish ?? null }] });
const run = async (g: AsyncGenerator<ChatEvent>) => { const out: ChatEvent[] = []; for await (const e of g) out.push(e); return out; };
const answerOf = (evs: ChatEvent[]) => evs.filter((e) => e.type === "answer").map((e) => (e as { text: string }).text).join("");

describe("an answer whose room went to thinking", () => {
  const asked: ChatMessage[] = [{ role: "system", content: "S" }, { role: "user", content: "in term of dollar value" }];
  const noThink = { messages: [{ role: "system" as const, content: "S" }, { role: "user" as const, content: "in term of dollar value /no_think" }], body: { enable_think: false } };

  it("is asked once more without thinking, so the person gets an answer", async () => {
    const bodies: { messages: ChatMessage[]; enable_think?: boolean }[] = [];
    const replies = [
      [delta(`<think>${"Let me check the cash flow statement. ".repeat(60)}`, "length")],
      [delta("Net income was $36.3 billion in Q3 2026.", "stop")],
    ];
    const fetchFn = (async (_u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return sse(replies[bodies.length - 1]); }) as unknown as typeof fetch;
    const evs = await run(streamComplete({ endpoint: "x", model: "m", messages: asked, body: { enable_think: true }, sampling: { temperature: 0, top_p: 1, max_tokens: 2048 }, nctx: 4096, fetchFn, answerOnly: noThink }, "i"));
    expect(bodies).toHaveLength(2);
    expect(bodies[1].enable_think).toBe(false);
    expect(bodies[1].messages.at(-1)!.content).toBe("in term of dollar value /no_think");
    expect(answerOf(evs)).toBe("Net income was $36.3 billion in Q3 2026.");
    expect(evs.some((e) => e.type === "notice" && /without thinking/.test((e as { text: string }).text))).toBe(true);
  });

  it("is not asked again when the model wrote some answer", async () => {
    let n = 0;
    const replies = [[delta("<think>short</think>Net income was", "length")], [delta(" $36.3 billion.", "stop")]];
    const fetchFn = (async () => sse(replies[n++])) as unknown as typeof fetch;
    const evs = await run(streamComplete({ endpoint: "x", model: "m", messages: asked, sampling: { temperature: 0, top_p: 1, max_tokens: 2048 }, nctx: 4096, fetchFn, answerOnly: noThink }, "i"));
    expect(answerOf(evs)).toContain("Net income was");
    expect(evs.some((e) => e.type === "notice" && /without thinking/.test((e as { text: string }).text))).toBe(false);
  });
});

describe("the gateway", () => {
  it("carries the request without thinking through to the windowed answer", async () => {
    const bodies: { enable_think?: boolean }[] = [];
    const replies = [[delta(`<think>${"hm ".repeat(200)}`, "length")], [delta("An answer.", "stop")]];
    const fetchFn = (async (_u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return sse(replies[bodies.length - 1]); }) as unknown as typeof fetch;
    const a = await new Gateway().ask({
      endpoint: "x", model: "m", messages: [{ role: "user", content: "q" }], body: { enable_think: true }, sampling: { temperature: 0, top_p: 1, max_tokens: 2048 },
      nctx: 4096, fetchFn, identity: false, answerOnly: { messages: [{ role: "user", content: "q /no_think" }], body: { enable_think: false } },
    });
    expect(bodies.map((b) => b.enable_think)).toEqual([true, false]);
    expect(a.text).toBe("An answer.");
  });
});
