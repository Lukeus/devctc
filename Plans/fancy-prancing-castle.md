# Coding Agent — Implementation Plan

## Context

The devctx project is a cross-repo knowledge indexing MCP server (~700 lines, TypeScript/Bun). It gives Claude Code and Copilot a way to search symbols and files across multiple indexed repos. The roadmap lists "Agent task dispatch" as a future phase. This plan builds it: a ReAct-loop coding agent that can autonomously run shell commands, read/write files, search the devctx knowledge store, and fetch URLs — exposed both as an MCP tool and a CLI command.

---

## New Files

```
src/
  agent.ts          — ReAct loop, runAgent(), types
  tools/
    index.ts        — barrel: ALL_TOOL_DEFS, TOOL_EXECUTORS, ToolContext, ToolOutput
    shell.ts        — shell_exec (Bun.spawn, timeout, blocklist, output cap)
    files.ts        — file_read, file_write, file_list (path traversal guard)
    search.ts       — repo_search wrapping store.search() singleton
    web.ts          — web_fetch wrapping Bun's native fetch
```

## Modified Files

| File | Change |
|---|---|
| `src/server.ts` | Add `agent_task` MCP tool registration |
| `dx.ts` | Add `agent` CLI command + update help text |
| `SETUP.md` | Add agent setup section (ANTHROPIC_API_KEY) |

---

## Agent Architecture

**ReAct loop** (Reason + Act):

```
MCP client calls agent_task(task, cwd, max_steps, allow_write, model)
  → runAgent() in src/agent.ts
      loop (up to max_steps):
        → POST to Anthropic /v1/messages with tools list
        if stop_reason == "end_turn"  → done, return transcript + conclusion
        if stop_reason == "tool_use"  → execute tool(s), push results, continue
      → return AgentResult { transcript, conclusion, steps, success }
```

**LLM calls** use Bun's native `fetch` directly to `api.anthropic.com/v1/messages` — no SDK dependency needed. Model defaults to `claude-opus-4-6`.

---

## MCP Tool: `agent_task`

Added to `src/server.ts` alongside the existing three tools:

```typescript
server.tool("agent_task", "Run an autonomous coding agent...", {
  task:        z.string(),
  cwd:         z.string().optional(),
  max_steps:   z.number().optional().default(20),
  allow_write: z.boolean().optional().default(false),
  model:       z.string().optional().default("claude-opus-4-6"),
}, async ({ task, cwd, max_steps, allow_write, model }) => { ... })
```

Returns a single text block: full step-by-step transcript + final conclusion.

---

## Agent Tools (given to the LLM)

| Tool | Description | Impl |
|---|---|---|
| `shell_exec` | Run bash/cmd command, capture stdout+stderr | `Bun.spawn`, 30s default timeout (120s max), output capped at 8000 chars |
| `file_read` | Read a file | `Bun.file().text()`, capped at 4000 lines |
| `file_list` | List a directory | `readdirSync` with stat info |
| `file_write` | Write/overwrite a file | `Bun.write()`, gated by `allowWrite` flag |
| `repo_search` | Search devctx indexed repos | Wraps `store.search()` singleton |
| `web_fetch` | Fetch a URL, return plain text | Bun `fetch`, strips `<script>`/`<style>`, caps at 8000 chars |

---

## Key Types (`src/agent.ts`)

```typescript
export interface AgentOptions { task: string; cwd: string; maxSteps: number; allowWrite: boolean; model: string }
export interface AgentResult  { transcript: string; conclusion: string; steps: number; success: boolean }

// src/tools/index.ts
export interface ToolContext  { cwd: string; allowWrite: boolean }
export interface ToolOutput   { output: string; isError: boolean }
```

---

## Safety Guardrails

**Shell:**
- Hard blocklist before spawn: `rm -rf /`, `format c:`, `mkfs`, `shutdown`, `reboot`, `curl|sh`, `wget|sh`
- 120s hard timeout cap; process killed on timeout
- Windows-aware: `["cmd", "/c", cmd]` on win32, `["bash", "-c", cmd]` on Unix

**Files:**
- All paths resolved via `path.resolve(cwd, inputPath)` and checked that they start with `cwd` — rejects traversal attempts
- `file_write` checks `ctx.allowWrite` before doing anything

**Agent loop:**
- `max_steps` hard break prevents infinite loops
- `max_tokens: 4096` per LLM call
- `ANTHROPIC_API_KEY` read from env, never logged

---

## CLI Command (`dx.ts`)

```
dx agent "<task>"          Run the coding agent
  --cwd <path>             Working directory (default: process.cwd())
  --write                  Allow file writes (default: read-only)
  --steps <n>              Max reasoning steps (default: 20)
```

Uses the same dynamic import pattern as `cmdServe`.

---

## Implementation Order

1. **Tool stubs** — Create `src/tools/` directory with all files returning placeholder strings. Verify imports compile.
2. **`shell_exec`** — `Bun.spawn` with timeout, blocklist, platform detection, output cap.
3. **File tools** — `file_read`, `file_list`, `file_write` with path traversal guard.
4. **`repo_search` + `web_fetch`** — wrap existing `store.search()` and Bun `fetch`.
5. **`src/agent.ts`** — Full ReAct loop with `callClaude()` using native fetch.
6. **`src/server.ts`** — Register `agent_task` tool, import `runAgent`.
7. **`dx.ts`** — Add `agent` CLI command and help text.
8. **`SETUP.md`** — Document `ANTHROPIC_API_KEY` requirement and usage.

---

## Verification

```bash
# Unit smoke test: shell tool
bun run -e "import {execute} from './src/tools/shell.ts'; console.log(await execute({command:'echo hello'},{cwd:process.cwd(),allowWrite:false}))"

# CLI end-to-end: read-only task
bun run dx.ts agent "what files are in this repo and which one has the most symbols?"

# CLI end-to-end: write task
bun run dx.ts agent "add a comment to the top of store.ts describing what it does" --write

# MCP: restart Claude Code, then use agent_task tool in a conversation
# Expected: full transcript + conclusion returned as text
```

**Env requirement:** `ANTHROPIC_API_KEY` must be set in the shell where `dx serve` (or `dx agent`) is run.
