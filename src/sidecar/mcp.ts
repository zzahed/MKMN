// Tool servers (MCP) in the sidecar: starts the servers the person added, keeps one
// connection per server, lists their tools and makes the calls a chat asks for, each
// after the person approved it in the host's dialog.
//
// A stdio server is a child process with all three pipes: its stdout is read here as
// MCP messages and never reaches this process's stdout (which carries only the host
// protocol); its stderr is kept for error messages and never printed to stdout.
// Every spawn hides its window. The model only writes the JSON arguments of a call:
// no code it wrote runs anywhere.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { McpClient, httpTransport, streamTransport, type McpTransport } from "../core/mcp";
import { mcpApproval, type McpCall, type McpChat } from "../core/mcpTools";
import { enabledMcpServers, mcpServerProblem, type McpServer, type McpTestResult, type McpTool } from "../shared/mcp";
import { transform } from "./humainVault";
import type { SidecarDispatcher } from "./protocol";

/** The host's yes/no dialog: true only when the person approved. */
export type Confirm = (title: string, message: string, detail: string, okLabel: string) => Promise<boolean>;

/** One open connection: the transport and how to end what it started. */
export type Opened = { transport: McpTransport; stderr?: () => string };
export type Opener = (s: McpServer, token: string | null) => Promise<Opened>;

/** A Windows command line piece, quoted for cmd.exe when it needs it. */
export function cmdQuote(a: string): string {
  return a === "" || /[\s"&|<>^()%!,;=]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a;
}

/** How a stdio server is started: an .exe directly; on Windows anything else (npx.cmd, uvx, a .bat) through cmd.exe. */
export function launchOf(s: McpServer, platform = process.platform): { cmd: string; args: string[]; verbatim: boolean } {
  const command = String(s.command).trim();
  const args = s.args ?? [];
  if (platform !== "win32" || /\.exe$/i.test(command)) return { cmd: command, args, verbatim: false };
  const line = [command, ...args].map(cmdQuote).join(" ");
  return { cmd: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

/** Ends a child and, on Windows, everything it started (npx leaves node running otherwise). */
function killTree(pid: number | undefined, kill: () => void): void {
  if (!pid) return;
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => undefined);
  else kill();
}

/** Starts a stdio server or reaches an HTTP one. */
export const openServer: Opener = async (s, token) => {
  if (s.transport === "http") {
    return { transport: httpTransport(String(s.url), { headers: token ? { Authorization: `Bearer ${token}` } : {} }) };
  }
  const l = launchOf(s);
  const child = spawn(l.cmd, l.args, {
    windowsHide: true,
    windowsVerbatimArguments: l.verbatim,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...(s.env ?? {}) },
  });
  let err = "";
  child.stderr?.setEncoding("utf8").on("data", (d: string) => { err = (err + d).slice(-4000); });
  child.stdin?.on("error", () => undefined);
  const exited = new Promise<string>((resolve) => {
    child.on("error", (e: NodeJS.ErrnoException) => resolve(e.code === "ENOENT" ? `${s.command} was not found. Is it installed and on the PATH?` : e.message));
    child.on("exit", (code) => resolve(`The program ended (exit code ${code ?? "none"}).${err.trim() ? ` ${err.trim().split("\n").slice(-3).join(" ")}` : ""}`));
  });
  const transport = streamTransport({
    stdin: child.stdin!,
    stdout: child.stdout!,
    onExit: (cb) => { void exited.then(cb); },
    kill: () => killTree(child.pid, () => child.kill()),
  });
  return { transport, stderr: () => err };
};

type Conn = { key: string; client: McpClient; tools: McpTool[] };

export class McpManager {
  private readonly conns = new Map<string, Conn>();
  private readonly opening = new Map<string, Promise<Conn>>();

  constructor(private readonly deps: { version: string; token: (id: string) => Promise<string | null>; open?: Opener; timeoutMs?: number }) {}

  private async connect(s: McpServer): Promise<Conn> {
    const key = JSON.stringify([s.transport, s.command, s.args, s.env, s.url]);
    const have = this.conns.get(s.id);
    if (have && have.key === key && !have.client.closed) return have;
    if (have) { have.client.close(); this.conns.delete(s.id); }
    const busy = this.opening.get(s.id);
    if (busy) return busy;
    const p = (async () => {
      const opened = await (this.deps.open ?? openServer)(s, s.transport === "http" ? await this.deps.token(s.id).catch(() => null) : null);
      const client = new McpClient(s.id, opened.transport, this.deps.timeoutMs);
      try {
        await client.initialize(this.deps.version);
        const tools = await client.listTools();
        const conn = { key, client, tools };
        this.conns.set(s.id, conn);
        return conn;
      } catch (e) {
        client.close();
        const more = opened.stderr?.().trim();
        throw new Error(`${(e as Error).message}${more && !(e as Error).message.includes(more.slice(-80)) ? ` (${more.split("\n").slice(-2).join(" ")})` : ""}`, { cause: e });
      }
    })();
    this.opening.set(s.id, p);
    try { return await p; } finally { this.opening.delete(s.id); }
  }

  /** "Test" in Settings: connects again from scratch and lists the tools. */
  async test(s: McpServer): Promise<McpTestResult> {
    const bad = mcpServerProblem(s);
    if (bad) return { ok: false, error: bad };
    this.close(s.id);
    try { return { ok: true, tools: (await this.connect(s)).tools }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  }

  /** The tools a chat may call, from every enabled server that answers. A server that fails is left out (and logged). */
  async chat(list: unknown, confirm: Confirm): Promise<McpChat | null> {
    const servers = enabledMcpServers(list);
    // servers that were removed or switched off are stopped
    for (const id of [...this.conns.keys()]) if (!servers.some((s) => s.id === id)) this.close(id);
    if (!servers.length) return null;
    const byId = new Map(servers.map((s) => [s.id, s]));
    const tools: McpTool[] = [];
    for (const s of servers) {
      try { tools.push(...(await this.connect(s)).tools); } catch (e) { console.error(`[mcp] ${s.id}: ${(e as Error).message}`); }
    }
    if (!tools.length) return null;
    return {
      tools,
      call: async (c: McpCall) => {
        const s = byId.get(c.server);
        if (!s || !tools.some((t) => t.server === c.server && t.name === c.tool)) throw new Error(`There is no tool ${c.server}/${c.tool}.`);
        const shown = mcpApproval(c, s.name);
        if (!shown.ok) throw new Error(shown.reason);
        const ok = await confirm("MKMN — approve tool call", `Let the chat call "${c.tool}" on ${s.name}?`,
          `A tool server can read or change data and reach the network, depending on what it does. Only approve a call you expect.\n\n${shown.text}`, "Call tool");
        if (!ok) throw new Error("The user declined this call.");
        return (await this.connect(s)).client.callTool(c.tool, c.args);
      },
    };
  }

  close(id: string): void {
    this.conns.get(id)?.client.close();
    this.conns.delete(id);
  }

  closeAll(): void {
    for (const id of [...this.conns.keys()]) this.close(id);
  }
}

/** Where an HTTP server's token is kept, sealed for this Windows user (never in settings.json). */
export function mcpTokens(configDir: string) {
  const file = (id: string) => {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) throw new Error("Unknown tool server.");
    return path.join(configDir, "Mcp", `${id}.dpapi`);
  };
  return {
    exists: (id: string) => fs.stat(file(id)).then((s) => s.isFile(), () => false),
    async read(id: string): Promise<string | null> {
      const sealed = await fs.readFile(file(id), "utf8").catch(() => null);
      return sealed ? transform(sealed, false, "tool server") : null;
    },
    async save(id: string, value: string | null): Promise<void> {
      const f = file(id);
      if (value === null) { await fs.rm(f, { force: true }); return; }
      const token = String(value).trim();
      if (!/^[!-~]{1,4096}$/.test(token)) throw new Error("Enter a valid token.");
      const sealed = await transform(token, true, "tool server");
      await fs.mkdir(path.dirname(f), { recursive: true });
      const temp = `${f}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temp, sealed, { flag: "wx" });
        await fs.rename(temp, f);
      } finally {
        await fs.rm(temp, { force: true });
      }
    },
  };
}

/** The sidecar methods of the Settings page's Tool servers section. */
export function registerMcp(dispatcher: SidecarDispatcher, configDir: string, version: string): McpManager {
  const tokens = mcpTokens(configDir);
  const manager = new McpManager({ version, token: (id) => tokens.read(id) });
  dispatcher.register("mcpTest", (s: McpServer) => manager.test(s));
  dispatcher.register("mcpTokenSaved", (id: string) => tokens.exists(String(id)));
  dispatcher.register("mcpSaveToken", async (id: string, token: string | null) => {
    await tokens.save(String(id), token);
    manager.close(String(id)); // the next use connects with the new token
  });
  return manager;
}
