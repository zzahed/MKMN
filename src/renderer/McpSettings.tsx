import { useEffect, useState } from "react";
import { argsFromText, envFromText, mcpIdOf, mcpServerProblem, storedMcpServers, type McpServer, type McpTestResult, type McpTransportKind } from "../shared/mcp";
import { readSetting } from "../shared/settingsSchema";
import type { Settings } from "../shared/types";
import { api } from "./api";

type Save = (patch: Partial<Settings>) => Promise<unknown>;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The stored form: one entry per id, in the order of the list. */
const byId = (list: McpServer[]): Record<string, McpServer> => Object.fromEntries(list.map((s) => [s.id, s]));

type Draft = { id: string | null; name: string; transport: McpTransportKind; command: string; args: string; env: string; url: string };
const EMPTY: Draft = { id: null, name: "", transport: "stdio", command: "", args: "", env: "", url: "" };

function draftOf(s: McpServer): Draft {
  return {
    id: s.id, name: s.name, transport: s.transport, command: s.command ?? "", args: (s.args ?? []).join("\n"),
    env: Object.entries(s.env ?? {}).map(([k, v]) => `${k}=${v}`).join("\n"), url: s.url ?? "",
  };
}

function TokenEditor({ id }: { id: string }) {
  const [saved, setSaved] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => api().mcpTokenSaved(id)).then((v) => { if (active) setSaved(v); }).catch(() => undefined);
    return () => { active = false; };
  }, [id]);
  async function update(token: string | null) {
    setBusy(true);
    setError("");
    try {
      await api().mcpSaveToken(id, token);
      setDraft("");
      setSaved(token !== null);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  return <div className="small">
    <label>Token <input type="password" disabled={busy} autoComplete="off" spellCheck={false} value={draft}
      placeholder={saved ? "Token saved" : "Optional bearer token"} onChange={(e) => setDraft(e.target.value)} /></label>{" "}
    <button type="button" disabled={busy || !draft.trim()} onClick={() => void update(draft)}>Save token</button>{" "}
    {saved && <button type="button" disabled={busy} onClick={() => void update(null)}>Remove token</button>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

function TestResult({ r }: { r: McpTestResult }) {
  if (!r.ok) return <p role="alert" className="small">Could not connect: {r.error}</p>;
  if (!r.tools.length) return <p className="small muted">Connected. The server offers no tools.</p>;
  return <div className="small">
    <div className="muted">Connected. {r.tools.length} {r.tools.length === 1 ? "tool" : "tools"}:</div>
    <ul className="mcp-tools">
      {r.tools.map((t) => <li key={t.name}><code>{t.name}</code>{t.description ? ` — ${t.description}` : ""}</li>)}
    </ul>
  </div>;
}

/** Settings > Chats & answers > Tool servers: add, edit, switch, test and remove MCP servers. */
export function McpSettings({ settings, save, dot }: { settings: Settings; save: Save; dot?: React.ReactNode }) {
  const list = storedMcpServers(readSetting(settings, "mcpServers"));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [tests, setTests] = useState<Record<string, McpTestResult | "busy">>({});

  async function test(s: McpServer) {
    setTests((t) => ({ ...t, [s.id]: "busy" }));
    const r = await api().mcpTest(s).catch((e): McpTestResult => ({ ok: false, error: messageOf(e) }));
    setTests((t) => ({ ...t, [s.id]: r }));
  }

  async function commit() {
    if (!draft) return;
    setError("");
    let server: McpServer;
    try {
      const id = draft.id ?? mcpIdOf(draft.name, list.map((s) => s.id));
      const was = list.find((s) => s.id === id);
      server = draft.transport === "stdio"
        ? { id, name: draft.name.trim(), transport: "stdio", command: draft.command.trim(), args: argsFromText(draft.args), env: envFromText(draft.env), enabled: was?.enabled ?? true }
        : { id, name: draft.name.trim(), transport: "http", url: draft.url.trim(), enabled: was?.enabled ?? true };
    } catch (e) {
      setError(messageOf(e));
      return;
    }
    const bad = mcpServerProblem(server);
    if (bad) { setError(bad); return; }
    await save({ mcpServers: byId(list.some((s) => s.id === server.id) ? list.map((s) => (s.id === server.id ? server : s)) : [...list, server]) });
    setDraft(null);
    void test(server);
  }

  const remove = (id: string) => save({ mcpServers: byId(list.filter((s) => s.id !== id)) });
  const toggle = (id: string, enabled: boolean) => save({ mcpServers: byId(list.map((s) => (s.id === id ? { ...s, enabled } : s))) });

  return <section id="sec-chats-mcp" tabIndex={-1}>
    <h2>Tool servers {dot}</h2>
    <p className="muted small">Add programs or services that offer tools over the Model Context Protocol (MCP). A chat can then call their tools; every call shows its arguments and asks for your approval first. Start a message with /mcp when tools run only on a slash command.</p>
    {list.length === 0 && !draft && <p className="muted small">No tool servers yet.</p>}
    {list.map((s) => {
      const t = tests[s.id];
      return <div key={s.id} className="mcp-server">
        <label className="check"><input type="checkbox" checked={s.enabled} onChange={(e) => void toggle(s.id, e.target.checked)} /> <strong>{s.name}</strong>
          <span className="muted small"> {s.transport === "stdio" ? [s.command, ...(s.args ?? [])].join(" ") : s.url}</span></label>
        <div className="row">
          <button type="button" disabled={t === "busy"} onClick={() => void test(s)}>{t === "busy" ? "Connecting…" : "Test"}</button>
          <button type="button" onClick={() => { setError(""); setDraft(draftOf(s)); }}>Edit</button>
          <button type="button" onClick={() => void remove(s.id)}>Remove</button>
        </div>
        {s.transport === "http" && <TokenEditor id={s.id} />}
        {t && t !== "busy" && <TestResult r={t} />}
      </div>;
    })}
    {draft ? <div className="mcp-form">
      <label>Name <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Files" /></label>
      <label>Reached by <select value={draft.transport} onChange={(e) => setDraft({ ...draft, transport: e.target.value as McpTransportKind })}>
        <option value="stdio">A program on this computer</option>
        <option value="http">An address (HTTP)</option>
      </select></label>
      {draft.transport === "stdio" ? <>
        <label>Program <input value={draft.command} spellCheck={false} onChange={(e) => setDraft({ ...draft, command: e.target.value })} placeholder="npx" /></label>
        <label>Arguments, one per line <textarea rows={3} spellCheck={false} value={draft.args} onChange={(e) => setDraft({ ...draft, args: e.target.value })} placeholder={"-y\n@modelcontextprotocol/server-filesystem\nC:\\Users\\me\\Documents"} /></label>
        <label>Environment, NAME=value per line <textarea rows={2} spellCheck={false} value={draft.env} onChange={(e) => setDraft({ ...draft, env: e.target.value })} /></label>
      </> : <label>Address <input value={draft.url} spellCheck={false} onChange={(e) => setDraft({ ...draft, url: e.target.value })} placeholder="https://example.com/mcp" /></label>}
      {error && <p role="alert" className="small">{error}</p>}
      <div className="row">
        <button type="button" onClick={() => void commit()}>{draft.id ? "Save" : "Add server"}</button>
        <button type="button" onClick={() => { setDraft(null); setError(""); }}>Cancel</button>
      </div>
    </div> : <button type="button" onClick={() => { setError(""); setDraft(EMPTY); }}>Add a tool server</button>}
  </section>;
}
