# Tool servers (Model Context Protocol)

A chat can call tools offered by MCP servers the person adds in Settings. Every call is
approved by the person first. This closes the main gap found against Jan, which ships MCP
connectors.

## What the person does

1. Settings > Chats & answers > **Tool servers** > **Add a tool server**.
2. Choose *A program on this computer* (stdio: `npx`, `uvx`, a path to an `.exe`, with its
   arguments one per line and optional `NAME=value` environment lines) or *An address (HTTP)*
   (Streamable HTTP, with an optional bearer token).
3. The server is tested at once and its tools are listed. **Test** lists them again.
4. In a chat (local NPU model or HUMAIN Fuse), the model may call a tool. A dialog shows the
   server, the tool and the whole JSON arguments; nothing runs until the person approves.
   With "Tools run only on a slash command" on, a message must start with `/mcp`.

## Where the code lives

| Part | File | Role |
|---|---|---|
| Types and checks | `src/shared/mcp.ts` | server entry, validation, the Settings form's parsing |
| Client | `src/core/mcp.ts` | JSON-RPC 2.0, handshake, `tools/list` (paged), `tools/call`, stdio and Streamable HTTP transports. Starts no process. |
| Chat side | `src/core/mcpTools.ts` | the rules block (`MCP_INSTRUCTIONS`, registered in `INSTRUCTION_BLOCKS`), the `<mcp_call>` parser, the approval text, the results message |
| Turn loop | `src/core/orchestrate.ts` | runs the calls of an answer like folder and search calls; results go back as `<mcp_result>` |
| Sidecar | `src/sidecar/mcp.ts` | starts servers, one connection per server, the approval dialog, tokens sealed with DPAPI in `Config\Mcp\<id>.dpapi` |
| Settings UI | `src/renderer/McpSettings.tsx` | add, edit, switch, test, remove |

## Decisions

- **Plain-text calls, not native tool calling.** The model writes
  `<mcp_call tool="server/tool">{json}</mcp_call>`, the form MKMN already uses for folder and
  web-search calls. GenieX, Foundry Local and Fuse all serve it the same way, and no model needs
  a tool-calling chat template. At most 3 calls per answer and 6 rounds per turn; at most 20
  tools are listed in the request; a result is cut at 8,000 characters.
- **Approval on every call.** The host's yes/no dialog (`confirmRun`). The arguments go through
  `approvalBody("command", …)`: arguments too long to show whole are refused, never shown in
  part. A tool the server did not list is refused without asking. No host to ask means no call.
- **Adding a server is the consent to start it.** The command is typed by the person; the model
  only writes JSON arguments, so no code a model wrote runs anywhere and `isolation()` does not
  apply. The setting is `thisPcOnly`: an imported settings file cannot choose a program to start.
- **Repo rules.** Every spawn sets `windowsHide: true` (`tests/console-hygiene.test.ts`); on
  Windows anything but an `.exe` starts through `cmd.exe /d /s /c` so `npx.cmd` works. A child's
  stdout is a pipe read as MCP messages and never reaches the sidecar's stdout; its stderr is
  kept only for error messages. Servers stop on app shutdown, when switched off or removed.
- **Storage.** `mcpServers` is a settings object keyed by server id (default `{}`), because the
  schema's and the host's `object` type refuses lists.
- **Results are untrusted.** The rules say so, as for folder files and web pages.

## Which local models can call tools

Not measured yet on a Snapdragon X; the client and the approval path are covered by
`tests/mcp.test.ts`, the models are not. Expected from what each model was trained for:

| Model | Expected |
|---|---|
| Qwen3.5-4B, Qwen3-4B-Thinking-2507 | good: trained for tool use, follow a written call format |
| Ministral-3-8B-Reasoning, Granite-4.2-3B | good: trained for function calling |
| Qwen3-1.7B, LFM2.5-8B-A1B | weak: may skip the block or write bad JSON |
| HUMAIN Fuse | good |

No model is blocked: a bad block is reported back to the model as a failed call. A bench row
for tool calls is a follow-up.

## Not in this version

- The older HTTP+SSE transport and OAuth sign-in.
- Resources, prompts, sampling and elicitation (server requests are answered "not supported").
- An "allow for the rest of this chat" choice in the approval.
