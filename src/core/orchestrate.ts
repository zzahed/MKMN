import type { AgentRun, ChatEvent, ChatMessage, ChatStats } from "../shared/types";
import { withAnswer } from "./chat";
import { badCitations } from "./websearch";
import { MAX_FOLDER_ROUNDS, describeCall, folderResult, folderResultsMessage, parseFolderCalls, type FolderCall } from "./folderTools";
import { fileOfRef } from "./wikimedia";
import { MAX_MCP_ROUNDS, describeMcpCall, mcpResult, mcpResultsMessage, parseMcpCalls, type McpCall } from "./mcpTools";
import { MAX_AGENT_ROUNDS, WORKER_INSTRUCTIONS, parseImageQueries, parseSearches, parseSubagents, toolResultsMessage } from "./agents";

export interface OrchestrateOptions {
  id: string;
  messages: ChatMessage[];
  subagents: boolean;
  /** Runs one completion. `worker` marks a sub-agent call (own, shorter context). */
  stream: (id: string, messages: ChatMessage[], worker: boolean) => AsyncGenerator<ChatEvent>;
  signal?: AbortSignal;
  /** Runs one web search the model asked for. `text` goes back to the model, `display` is what the card shows. */
  search?: (query: string) => Promise<{ text: string; display: string; sources?: number }>;
  /** Looks up pictures for one query. `text` (the candidates) goes back to the model, `display` is what the card shows. */
  images?: (query: string) => Promise<{ text: string; display: string; files?: string[] }>;
  /** Runs one look into the project's folder (list, read, search). Throws a readable message when it fails. */
  folder?: (call: FolderCall) => Promise<string> | string;
  /** Runs one tool-server call the model asked for, after the user approved it. Throws a readable message (declined, failed). */
  mcp?: (call: McpCall) => Promise<string>;
  /** Wraps one sub-agent's whole stream in a run of the agent's own (the
   * work): while the stream works, its model calls journal into that run and its settle()
   * decides the agent's verdict; the events are unchanged. Absent (bench, a host without
   * the harness): the stream is used as it is, as before. */
  ownRun?: (index: number, mk: () => AsyncGenerator<ChatEvent>) => AsyncGenerator<ChatEvent>;
}

/**
 * One assistant turn, possibly with sub-agents. The model answers; if its answer holds <subagent> blocks each one runs
 * as its own completion, one after another (the NPU holds a single model), and the results go back to the model, which
 * then writes the final answer. Events of the model's own rounds pass through; sub-agent progress is sent as "agent".
 */
export async function* orchestrate(o: OrchestrateOptions): AsyncGenerator<ChatEvent> {
  let messages = o.messages;
  let agentCount = 0;
  const total: ChatStats = { ttftSec: null, tokPerSec: null, tokens: 0, totalSec: 0 };
  const add = (s: ChatStats) => {
    total.tokens += s.tokens;
    total.totalSec = Math.round((total.totalSec + s.totalSec) * 100) / 100;
    if (total.ttftSec === null) total.ttftSec = s.ttftSec;
    if (total.answerSec == null) total.answerSec = s.answerSec;
    if (total.tokPerSec === null) total.tokPerSec = s.tokPerSec;
  };

  const offered = new Set<string>();   // picture files a search listed in this turn: the only ones an answer may show
  let redone = false;                  // an answer with an invented picture was already sent back once
  let searched = false;   // a search was run in this turn
  let sources = 0;        // how many numbered sources the successful searches gave
  for (let round = 0; ; round++) {
    let answer = "";
    for await (const ev of o.stream(o.id, messages, false)) {
      if (ev.type === "done") { add(ev.stats); continue; }
      // a terminal error (the request could not even be fitted): the turn ends here —
      // no empty answer is written, no further round runs, and no done of the orchestration's own
      if (ev.type === "error") { yield ev; return; }
      answer = withAnswer(answer, ev);
      yield ev;
    }
    const calls = o.subagents && round < MAX_AGENT_ROUNDS ? parseSubagents(answer) : [];
    const queries = o.search && round < MAX_AGENT_ROUNDS ? parseSearches(answer) : [];
    const looks = o.folder && round < MAX_FOLDER_ROUNDS ? parseFolderCalls(answer) : [];
    const toolCalls = o.mcp && round < MAX_MCP_ROUNDS ? parseMcpCalls(answer) : [];
    let pics = o.images && round < MAX_AGENT_ROUNDS ? parseImageQueries(answer) : [];
    let invented = "";
    if (o.images && !pics.length && !calls.length && !queries.length && !looks.length && !toolCalls.length && !redone && round < MAX_AGENT_ROUNDS) {
      // a picture placed without the list that named it: the file name is made up and the text describes a picture nobody saw
      const bad = [...answer.matchAll(/!\[([^\]]*)\]\((wikimedia:[^)]+)\)/gi)].map((m) => ({ alt: m[1], file: fileOfRef(m[2]) })).find((r) => r.file && !offered.has(r.file.toLowerCase()));
      if (bad) {
        redone = true;
        invented = bad.file!;
        pics = [(bad.alt || bad.file!.replace(/\.\w+$/, "")).replace(/\s+/g, " ").trim().slice(0, 100)];
        yield { id: o.id, type: "retract", keep: 0 };
      }
    }
    if (!calls.length && !queries.length && !looks.length && !toolCalls.length && !pics.length) {
      if (searched) {
        const bad = badCitations(answer, sources);
        if (bad.length) yield { id: o.id, type: "notice", text: sources ? `The answer cites ${bad.map((n) => `[${n}]`).join(", ")}, which is not among the ${sources} sources found. Treat those claims as unverified.` : "The answer cites web sources, but no web search succeeded. Treat those citations as made up." };
      }
      break;
    }

    const results: { name: string; task: string; output: string; error?: string }[] = [];
    const runOwn = o.ownRun ?? ((_index: number, mk: () => AsyncGenerator<ChatEvent>) => mk());
    for (const call of calls) {
      if (o.signal?.aborted) throw new Error("aborted");
      const agent: AgentRun = { ...call, index: agentCount++, status: "running", output: "" };
      yield { id: o.id, type: "agent", agent: { ...agent } };
      try {
        const worker: ChatMessage[] = [{ role: "system", content: WORKER_INSTRUCTIONS }, { role: "user", content: call.task }];
        for await (const ev of runOwn(agent.index, () => o.stream(`${o.id}:agent:${agent.index}`, worker, true))) {
          if (ev.type === "answer" || ev.type === "retract") { agent.output = withAnswer(agent.output, ev); yield { id: o.id, type: "agent", agent: { ...agent } }; }
          else if (ev.type === "done") add(ev.stats);
          // a worker's request that could not be fitted: the card says so (like any other failure) instead of a silently empty output
          else if (ev.type === "error") throw new Error(`${ev.error.title}: ${ev.error.fix}`);
        }
        agent.status = "done";
      } catch (e) {
        if (o.signal?.aborted) throw e;
        agent.status = "error";
        agent.error = (e as Error).message;
      }
      yield { id: o.id, type: "agent", agent: { ...agent } };
      results.push({ name: call.name, task: call.task, output: agent.output, error: agent.error });
    }
    const found: string[] = [];
    let failures = 0;
    for (const query of queries) {
      if (o.signal?.aborted) throw new Error("aborted");
      const card: AgentRun = { name: `Web: ${query}`, task: "Searching the web", index: agentCount++, status: "running", output: "", kind: "web" };
      yield { id: o.id, type: "agent", agent: { ...card } };
      try {
        const r = await o.search!(query);
        card.output = r.display;
        card.status = "done";
        found.push(r.text);
        sources = Math.max(sources, r.sources ?? 0);
      } catch (e) {
        if (o.signal?.aborted) throw e;
        card.status = "error";
        card.error = (e as Error).message;
        failures++;
        found.push(`<search_results query="${query.replace(/"/g, "'")}">\n[search failed: ${card.error}]\n</search_results>`);
      }
      yield { id: o.id, type: "agent", agent: { ...card } };
    }
    if (queries.length) searched = true;
    const seen: string[] = [];
    for (const look of looks) {
      if (o.signal?.aborted) throw new Error("aborted");
      const d = describeCall(look);
      const card: AgentRun = { ...d, index: agentCount++, status: "running", output: "" };
      yield { id: o.id, type: "agent", agent: { ...card } };
      try {
        const body = await o.folder!(look);
        card.output = body.length > 4000 ? `${body.slice(0, 4000)}\n[…]` : body;
        card.status = "done";
        seen.push(folderResult(look, body));
      } catch (e) {
        if (o.signal?.aborted) throw e;
        card.status = "error";
        card.error = (e as Error).message;
        seen.push(folderResult(look, card.error, true));
      }
      yield { id: o.id, type: "agent", agent: { ...card } };
    }
    const used: string[] = [];
    for (const tc of toolCalls) {
      if (o.signal?.aborted) throw new Error("aborted");
      const card: AgentRun = { ...describeMcpCall(tc), index: agentCount++, status: "running", output: "" };
      yield { id: o.id, type: "agent", agent: { ...card } };
      try {
        if (tc.invalid) throw new Error(tc.invalid);
        const body = await o.mcp!(tc);
        card.output = body.length > 4000 ? `${body.slice(0, 4000)}
[…]` : body;
        card.status = "done";
        used.push(mcpResult(tc, body));
      } catch (e) {
        if (o.signal?.aborted) throw e;
        card.status = "error";
        card.error = (e as Error).message;
        used.push(mcpResult(tc, card.error, true));
      }
      yield { id: o.id, type: "agent", agent: { ...card } };
    }
    const shown: string[] = [];
    for (const q of pics) {
      if (o.signal?.aborted) throw new Error("aborted");
      const card: AgentRun = { name: `Picture: ${q}`, task: "Looking for a picture on Wikimedia Commons", index: agentCount++, status: "running", output: "", kind: "web" };
      yield { id: o.id, type: "agent", agent: { ...card } };
      try {
        const r = await o.images!(q);
        card.output = r.display;
        card.status = "done";
        shown.push(r.text);
        for (const f of r.files ?? []) offered.add(f.toLowerCase());
      } catch (e) {
        if (o.signal?.aborted) throw e;
        card.status = "error";
        card.error = (e as Error).message;
        shown.push(`<image_results query="${q.replace(/"/g, "'")}">\n[the search failed: ${card.error}]\nAnswer without a picture.\n</image_results>`);
      }
      yield { id: o.id, type: "agent", agent: { ...card } };
    }
    yield { id: o.id, type: "answer", text: "\n\n" };
    const other = calls.length || queries.length ? toolResultsMessage(results, found, !!queries.length && failures === queries.length) : "";
    const pictures = shown.length ? `${invented ? `Your last answer used a picture file "${invented}" that is not on any list: it does not exist, so that answer was discarded. ` : ""}${shown.join("\n\n")}\n\nNow write your answer. Put the picture you choose (two at most) on a line of its own where it belongs, as ![caption](wikimedia:FILE NAME). Use only names listed above, or none.` : "";
    const content = [other, seen.length ? folderResultsMessage(seen, round + 1 >= MAX_FOLDER_ROUNDS) : "", used.length ? mcpResultsMessage(used, round + 1 >= MAX_MCP_ROUNDS) : "", pictures].filter(Boolean).join("\n\n");
    messages = [...messages, { role: "assistant", content: answer }, { role: "user", content }];
  }
  yield { id: o.id, type: "done", stats: total };
}
