// Tool servers (Model Context Protocol): what the person adds in Settings, and what a
// server says it offers. Read by the window, the sidecar and the tests, so plain types only.

export type McpTransportKind = "stdio" | "http";

/** One tool server the person added (Settings > Chats & answers > Tool servers). */
export interface McpServer {
  /** Stable id: names the server's tools ("id/tool") and its sealed token file. */
  id: string;
  name: string;
  transport: McpTransportKind;
  /** stdio: the program to start (npx, uvx, a path to an .exe). */
  command?: string;
  /** stdio: its arguments, one per item. */
  args?: string[];
  /** stdio: extra environment variables for the program. */
  env?: Record<string, string>;
  /** http: the server's address (Streamable HTTP). */
  url?: string;
  /** Off: the server is kept but never started and its tools are not offered. */
  enabled: boolean;
}

/** One tool a server offers, as it described itself. */
export interface McpTool {
  server: string;
  name: string;
  description: string;
  /** The JSON Schema of its arguments, as sent by the server. */
  inputSchema: unknown;
}

/** What "Test" in Settings shows for a server. */
export type McpTestResult = { ok: true; tools: McpTool[] } | { ok: false; error: string };

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A short id from a name: lower case letters, digits and dashes. */
export function mcpIdOf(name: string, taken: readonly string[] = []): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "server";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** Why a server entry cannot be used, or null when it is complete. */
export function mcpServerProblem(s: Partial<McpServer>): string | null {
  if (!s.id || !ID.test(s.id)) return "The id must be lower case letters, digits and dashes.";
  if (!s.name || !s.name.trim()) return "Give the server a name.";
  if (s.transport === "stdio") {
    if (!s.command || !s.command.trim()) return "Enter the program to start.";
    if (s.args && (!Array.isArray(s.args) || s.args.some((a) => typeof a !== "string"))) return "Arguments must be text.";
    if (s.env && (typeof s.env !== "object" || Object.values(s.env).some((v) => typeof v !== "string"))) return "Environment values must be text.";
    return null;
  }
  if (s.transport === "http") {
    let u: URL;
    try { u = new URL(String(s.url ?? "")); } catch { return "Enter the server's address (https://…)."; }
    if (u.protocol !== "https:" && u.protocol !== "http:") return "The address must start with https:// or http://.";
    if (u.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return "Use https:// for a server that is not on this computer.";
    return null;
  }
  return "Choose how the server is reached.";
}

/** The stored servers (a settings object keyed by id, in the order they were added), each checked to be an entry. */
export function storedMcpServers(stored: unknown): McpServer[] {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return [];
  return Object.entries(stored as Record<string, unknown>)
    .filter(([id, s]) => !!s && typeof s === "object" && (s as McpServer).id === id)
    .map(([, s]) => s as McpServer);
}

/** The servers in the settings that are switched on and complete. Anything malformed is skipped. */
export function enabledMcpServers(stored: unknown): McpServer[] {
  return storedMcpServers(stored).filter((s) => s.enabled === true && !mcpServerProblem(s));
}

/** The arguments box of the Settings form: one argument per line, empty lines skipped. */
export function argsFromText(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

/** The environment box of the Settings form: NAME=value per line. Throws on a line without a name. */
export function envFromText(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const i = line.indexOf("=");
    const name = i > 0 ? line.slice(0, i).trim() : "";
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`"${line.slice(0, 40)}" is not NAME=value.`);
    env[name] = line.slice(i + 1);
  }
  return env;
}
