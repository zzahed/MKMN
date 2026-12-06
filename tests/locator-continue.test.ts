import { describe, it, expect, vi, afterEach } from "vitest";
import type { CatalogEntry, ChatEvent } from "../src/shared/types";
import { collect, type ChatHost, type Served } from "../src/core/chatOrchestrator";
import { streamComplete } from "../src/core/chat";

/**
 * Recorded on Qwen3-8B (GenieX), "Did Aramco make a profit for Q3 2026?": the locator's
 * section numbers hit their 24-token limit, the reply was "continued" with the prompt that
 * asks to "close the file with its closing tag", and the model added "</think>\n\n</section>".
 * The geniex.log showed two requests for the one locate step, and the journal kept only the
 * second request's 55 prompt tokens, so the request looked as if it carried no outline.
 */

const ENTRY = { id: "qualcomm-qwen3-8b", name: "Qwen3 8B", repo: "qualcomm/Qwen3-8B", engine: "geniex", role: "chat", sampling: { temperature: 0.7, top_p: 0.9, max_tokens: 512 } } as unknown as CatalogEntry;
const SRV: Served = { endpoint: "http://127.0.0.1:9/v1", status: () => ({ nctx: 4096 }) } as Served;
const HOST = { servedName: () => "qualcomm/Qwen3-8B", send: () => {} } as unknown as ChatHost;

const sse = (chunks: object[]): Response => new Response(new ReadableStream({
  start(c) { for (const j of chunks) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(j)}\n\n`)); c.enqueue(new TextEncoder().encode("data: [DONE]\n\n")); c.close(); }
}), { status: 200 });
const reply = (content: string, finish: string, prompt: number, completion: number) => [
  { choices: [{ delta: { content }, finish_reason: null }] },
  { choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: prompt, completion_tokens: completion } },
];
const run = async (g: AsyncGenerator<ChatEvent>) => { const out: ChatEvent[] = []; for await (const e of g) out.push(e); return out; };

afterEach(() => vi.unstubAllGlobals());

describe("a helper call with a short answer limit", () => {
  it("is not continued when its answer reaches the limit", async () => {
    const bodies: { messages: { content: string }[] }[] = [];
    const replies = [reply("3, 8, 12, 15, 24, 23, 11", "length", 809, 24), reply("</think>\n\n</section>", "stop", 55, 6)];
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return sse(replies[bodies.length - 1]); }));
    const text = await collect(HOST, ENTRY, SRV, [{ role: "system", content: "You locate information." }, { role: "user", content: "Question: q\n\nSection numbers:" }], "t:locate", new AbortController().signal, "off", 24);
    expect(bodies).toHaveLength(1);
    expect(text).toBe("3, 8, 12, 15, 24, 23, 11");
  });
});

describe("a continued answer's usage", () => {
  it("counts the prompt tokens of every request it sent, not only the last", async () => {
    const replies = [reply("<artifact type=\"html\" title=\"a\">\n<p>one", "length", 809, 24), reply("</p>\n</artifact>", "stop", 55, 6)];
    let n = 0;
    const fetchFn = (async () => sse(replies[n++])) as unknown as typeof fetch;
    const evs = await run(streamComplete({ endpoint: "x", model: "m", messages: [{ role: "user", content: "make" }], sampling: { temperature: 0, top_p: 1, max_tokens: 24 }, nctx: 8192, fetchFn }, "i"));
    const done = evs.at(-1) as Extract<ChatEvent, { type: "done" }>;
    expect(n).toBe(2);
    expect(done.stats.tokens).toBe(30);
    expect(done.stats.promptTokens).toBe(864);
  });
});
