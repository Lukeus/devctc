# devctx Setup Guide

## Quick Start

```bash
# Index a repo
bun run dx.ts index /path/to/your/repo

# Query across all indexed repos
bun run dx.ts query "authentication"

# Show what's indexed
bun run dx.ts status
```

## Claude Code Integration

Add to `~/.claude/settings.json`:

```json
{
  "mcpServers": {
    "devctx": {
      "command": "bun",
      "args": ["run", "C:/Users/lukeu/source/repos/dai/dx.ts", "serve"]
    }
  }
}
```

Then restart Claude Code. You can now say:
- *"Search our indexed repos for authentication middleware"* → uses `query_context` tool
- *"Index my backend repo"* → uses `index_repo` tool
- *"What repos do we have indexed?"* → uses `list_repos` tool

## GitHub Copilot Integration (VS Code)

Add to VS Code `settings.json`:

```json
{
  "mcp.servers": {
    "devctx": {
      "type": "stdio",
      "command": "bun",
      "args": ["run", "C:/Users/lukeu/source/repos/dai/dx.ts", "serve"]
    }
  }
}
```

## Conversational Q&A (`dx ask`)

`dx ask` is the ergonomic layer between `dx query` (keyword search) and `dx agent` (full task executor). Use it to ask natural-language questions about your codebase and get direct answers grounded in actual code.

```bash
# Ask anything about your codebase
bun run dx.ts ask "where does authentication token validation happen?"
bun run dx.ts ask "how does the watcher debounce logic work?"
bun run dx.ts ask "what would break if I changed the store schema?"

# Scope to a specific repo
bun run dx.ts ask "explain the payment flow" --cwd ~/projects/my-app

# Inject a specific file as context
bun run dx.ts ask "explain this file" --context src/agent.ts
bun run dx.ts ask "what does this depend on?" --context src/store.ts,src/indexer.ts

# Use a faster/cheaper model
bun run dx.ts ask "what test framework is this project using?" --model claude-haiku-4-5

# Use a different provider
bun run dx.ts ask "explain the auth flow" --provider github-copilot
```

**How it works:**
- Uses a read-only agent (max 10 steps) with a Q&A-tuned system prompt
- Searches the indexed knowledge store first, then reads relevant source files
- Returns a direct answer — no task framing, no transcript noise
- Uses the same provider configuration as `dx agent` (see [Coding Agent → Setup](#coding-agent) above)

**When to use what:**

| Command | Best for |
|---------|----------|
| `dx query` | Finding files by keyword, no AI needed |
| `dx ask` | Understanding code, explaining behaviour, quick questions |
| `dx agent` | Multi-step tasks: refactoring, writing tests, making changes |

## Spec-Driven Development (spec-kit)

devctx integrates with [spec-kit](https://github.com/github/spec-kit) to bring spec-driven development workflows into the CLI. spec-kit generates structured markdown specs, plans, and task breakdowns in `.specify/` — devctx indexes them so AI tools can query your specs alongside your code.

### Prerequisites

```bash
# Install uv (if not already installed)
curl -LsSf https://astral.sh/uv/install.sh | sh

# Install specify-cli
uv tool install specify-cli --from git+https://github.com/github/spec-kit.git
```

### Use Case 1 — Feature Implementation

Spec out a feature, plan it, break it into tasks, then implement:

```bash
# One-time project setup
bun run dx.ts spec init

# 1. Create a feature spec (opens Claude Code to guide requirements)
bun run dx.ts spec feature add-oauth-login

# 2. Generate technical plan (plan.md, data-model.md, API contracts)
bun run dx.ts spec plan add-oauth-login

# 3. Break the plan into ordered tasks (tasks.md)
bun run dx.ts spec tasks add-oauth-login

# 4. Execute the implementation
bun run dx.ts spec implement add-oauth-login

# Check progress at any time
bun run dx.ts spec status
```

spec-kit generates these files under `.specify/specs/add-oauth-login/`:
- `spec.md` — user stories and acceptance criteria
- `plan.md` — technical implementation strategy
- `data-model.md` — database schema
- `tasks.md` — ordered task list with dependency markers
- `contracts/api-spec.json` — API contract

### Use Case 2 — Roadmap Planning

Plan a full product roadmap before writing any code:

```bash
bun run dx.ts spec roadmap my-saas-app
```

This generates a `.specify/` structure with product-level constitution (principles + constraints) and a high-level architectural plan — useful for mapping out phases before diving into individual features.

### Querying Specs

Once you've run `dx index`, all spec and plan files are searchable:

```bash
bun run dx.ts index .                           # indexes .specify/** automatically
bun run dx.ts query "authentication roadmap"    # finds spec/plan files
bun run dx.ts query "data model user table"     # finds data-model.md content
```

### MCP Tools for Claude Code

When running `dx serve`, four spec tools are available to Claude Code:

| Tool | Description |
|------|-------------|
| `spec_list_features` | List all features with spec/plan/tasks status |
| `spec_get_spec` | Read requirements spec for a feature |
| `spec_get_plan` | Read technical plan for a feature |
| `spec_get_tasks` | Read task breakdown for a feature |

Claude Code can call these tools to understand the planned architecture before implementing — creating a tight loop between spec and code.

## File-Change Watcher

`dx watch` monitors a repo directory for file changes and automatically reindexes modified files. Use it to keep the knowledge store current while you code.

```bash
# Start watching a repo (verbose — prints each file as it's indexed)
bun run dx.ts watch /path/to/your/repo

# Quiet mode — only prints startup message, suppresses per-file output
bun run dx.ts watch /path/to/your/repo --quiet
```

**Behavior:**
- If the repo hasn't been indexed yet, `dx watch` runs a full initial index first
- Saves are debounced: rapid successive saves (within 500ms) are batched into a single reindex pass
- File **deletions** are detected and removed from the store automatically
- Ignores `node_modules`, `.git`, `dist`, `build`, and other standard skip directories
- Only tracks extensions that devctx understands (`.ts`, `.js`, `.py`, `.go`, `.json`, `.md`, etc.)
- Press `Ctrl+C` to stop

**Typical workflow:**

```bash
# Terminal 1: serve MCP + keep index current
bun run dx.ts watch ~/projects/my-app --quiet &
bun run dx.ts serve

# Terminal 2: code normally — index stays fresh
```

## Coding Agent

The coding agent is a ReAct-loop that can autonomously execute shell commands, read/write files, search the devctx knowledge store, and fetch URLs.

### Setup

Configure an AI provider. Three backends are supported:

**Option A — Anthropic (default)**
```bash
export ANTHROPIC_API_KEY=sk-ant-...
```

**Option B — GitHub Copilot** (uses your existing `gh` CLI auth — no extra key needed)
```bash
# Make sure you're logged in:
gh auth login

# Tell devctx to use Copilot:
echo '{ "provider": "github-copilot" }' > ~/.devctx/config.json
```

**Option C — Azure OpenAI**
```bash
cat > ~/.devctx/config.json <<EOF
{
  "provider": "azure-openai",
  "endpoint": "my-resource",
  "deployment": "gpt-4o",
  "apiKey": "YOUR_AZURE_KEY"
}
EOF
```

Or via environment variables:
```bash
export AZURE_OPENAI_KEY=...
export AZURE_OPENAI_ENDPOINT=my-resource
export AZURE_OPENAI_DEPLOYMENT=gpt-4o
export DEVCTX_PROVIDER=azure-openai
```

`dx status` will show the active provider and model.

### CLI usage

```bash
# Read-only task (safe default)
bun run dx.ts agent "what files are in this repo and which one has the most symbols?"

# Task with file write access
bun run dx.ts agent "add a JSDoc comment to the top of store.ts" --write

# Options
bun run dx.ts agent "<task>" \
  --cwd /path/to/project \    # working directory (default: current dir)
  --write \                   # allow file writes
  --steps 30 \                # max reasoning steps (default 20)
  --model claude-opus-4-6 \   # model name (default: claude-opus-4-6 for Anthropic, gpt-4o for others)
  --provider github-copilot   # override provider from config (anthropic|azure-openai|github-copilot)
```

### MCP tool

When running as an MCP server (`dx serve`), the `agent_task` tool is available to Claude Code:

- `task` — what to do (required)
- `cwd` — working directory (optional)
- `max_steps` — step limit (default 20)
- `allow_write` — enable file writes (default false)
- `model` — model name (default: `claude-opus-4-6` for Anthropic, `gpt-4o` for Azure/Copilot)

### Agent tools

| Tool | Description |
|---|---|
| `shell_exec` | Run shell commands (bash/cmd), captures stdout+stderr |
| `file_read` | Read a file (up to 4000 lines) |
| `file_list` | List a directory |
| `file_write` | Write a file (only with `allow_write: true`) |
| `repo_search` | Search devctx indexed repos for files/symbols |
| `web_fetch` | Fetch a URL and return its text content |

### Safety

- Shell commands are killed after 120s; default timeout is 30s
- Destructive patterns are blocked (`rm -rf /`, `format c:`, etc.)
- File operations are sandboxed to the working directory
- File writes require explicit `--write` flag

## Phase Roadmap

| Phase | Feature | Status |
|-------|---------|--------|
| 1 | MCP server + SQLite keyword index + CLI | ✅ Done |
| 2 | File-change watchers, auto-reindex | ✅ Done |
| 3 | spec-kit integration (spec/plan/tasks/implement) | ✅ Done |
| 4 | Semantic search (Ollama embeddings) | 🔜 Future |
| 5 | Cross-repo dependency graph | 🔜 Future |
| 5 | Agent task dispatch (`dx agent`) | ✅ Done |
| 6 | Shared agent memory / scratchpad | 🔜 Future |
