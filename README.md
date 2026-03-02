# devctx

A lightweight developer context server that indexes your codebases into a local SQLite store, exposes them to AI tools via MCP, and includes an autonomous coding agent.

**No cloud. No embeddings. No AI vendor dependencies for indexing.** Pure Bun + SQLite.

---

## What it does

- **Indexes** source files and symbols (functions, classes, types) from any local repo
- **Searches** across all indexed repos by keyword, file path, or symbol name
- **Serves** results to Claude Code, GitHub Copilot, and other MCP-compatible tools
- **Watches** repos for file changes and reindexes automatically
- **Runs agents** — an autonomous ReAct coding agent that can read/write files and execute shell commands
- **Crawls SQL Server** — indexes table/column metadata with ontology extraction (PII detection, domain grouping, FK inference)

---

## Requirements

- [Bun](https://bun.sh) v1.0+

---

## Quick Start

```bash
# Clone and install
git clone <repo-url> devctx
cd devctx
bun install

# Index a repo
bun run dx.ts index /path/to/your/project

# Search it
bun run dx.ts query "authentication middleware"

# See what's indexed
bun run dx.ts status
```

---

## Commands

| Command | Description |
|---------|-------------|
| `dx index <path>` | Index a repository into the knowledge store |
| `dx query "<terms>"` | Search across all indexed repos |
| `dx status` | Show indexed repos and store location |
| `dx serve` | Start MCP server (stdio) for AI tool integration |
| `dx watch <path>` | Watch a repo and reindex on file changes |
| `dx ask "<question>"` | Ask a question about your codebase (Q&A) |
| `dx spec <subcommand>` | Spec-driven development with spec-kit |
| `dx db <subcommand>` | SQL Server metadata crawler + ontology extractor |
| `dx agent "<task>"` | Run the autonomous coding agent |

```bash
# SQL Server commands
bun run dx.ts db index "Server=host;Database=mydb;User Id=sa;Password=secret;TrustServerCertificate=True"
bun run dx.ts db index "..." --name "MyDB" --views    # custom label + include views
bun run dx.ts db status                               # list all indexed databases
bun run dx.ts db query "customer email"               # search schema by keyword
bun run dx.ts db ontology MyDB                        # full ontology report
bun run dx.ts db schema MyDB dbo.Orders               # columns + relationships for one table

# Watch options
bun run dx.ts watch ./my-app --quiet   # suppress per-file output

# Agent options
bun run dx.ts agent "summarize the auth flow" \
  --cwd /path/to/project \
  --write \              # allow file writes (default: read-only)
  --steps 30 \           # max reasoning steps (default: 20)
  --model claude-opus-4-6 \
  --provider anthropic   # or: azure-openai, github-copilot
```

---

## AI Provider Configuration

`dx ask` and `dx agent` use an AI provider for inference. Three backends are supported: **Anthropic** (default), **Azure OpenAI**, and **GitHub Copilot**.

### Config file

Create `~/.devctx/config.json`:

```json
// Anthropic (default — requires ANTHROPIC_API_KEY)
{ "provider": "anthropic" }

// Azure OpenAI
{
  "provider": "azure-openai",
  "endpoint": "my-resource",
  "deployment": "gpt-4o",
  "apiKey": "..."
}

// GitHub Copilot (uses your existing gh CLI auth)
{ "provider": "github-copilot", "model": "gpt-4o" }
```

### Environment variables

| Variable | Purpose |
|----------|---------|
| `ANTHROPIC_API_KEY` | Anthropic key (used when `provider: "anthropic"`) |
| `AZURE_OPENAI_KEY` | Azure key |
| `AZURE_OPENAI_ENDPOINT` | Azure resource name or full URL |
| `AZURE_OPENAI_DEPLOYMENT` | Azure deployment name |
| `AZURE_OPENAI_API_VERSION` | API version (default: `2024-02-15-preview`) |
| `GITHUB_TOKEN` / `GH_TOKEN` | Copilot token (or `gh auth login` works automatically) |
| `DEVCTX_PROVIDER` | Override provider without editing config |
| `DEVCTX_MODEL` | Override model without editing config |

### CLI override

```bash
bun run dx.ts agent "..." --provider github-copilot --model gpt-4o
bun run dx.ts ask "..."  --provider azure-openai
```

---

## Claude Code Integration

Add to `~/.claude/settings.json`:

```json
{
  "mcpServers": {
    "devctx": {
      "command": "bun",
      "args": ["run", "/path/to/devctx/dx.ts", "serve"]
    }
  }
}
```

Restart Claude Code. You can now say:
- *"Search our indexed repos for UserService"* → `query_context`
- *"Index my backend repo at ~/projects/api"* → `index_repo`
- *"What repos do we have indexed?"* → `list_repos`
- *"Crawl our production database schema"* → `index_database`
- *"Find tables related to payments"* → `query_database_schema`
- *"Show me the Orders table schema"* → `get_table_schema`
- *"What databases have we indexed?"* → `list_databases`

### SQL Server setup

```bash
bun add tedious   # pure-JS SQL Server driver (required for dx db)
```

---

## Knowledge Store

Indexed data lives at `~/.devctx/knowledge.db` (SQLite, WAL mode). The store persists across sessions — index once, query forever until you re-index.

---

## Roadmap

| Phase | Feature | Status |
|-------|---------|--------|
| 1 | MCP server + SQLite keyword index + CLI | ✅ Done |
| 2 | File-change watchers, auto-reindex | ✅ Done |
| 3 | spec-kit integration (spec/plan/tasks/implement) | ✅ Done |
| 4 | SQL Server crawler + ontology extractor | ✅ Done |
| 5 | Semantic search (Ollama embeddings) | 🔜 Future |
| 6 | Cross-repo dependency graph | 🔜 Future |
| 6 | Agent task dispatch (`dx agent`) | ✅ Done |
| 7 | Shared agent memory / scratchpad | 🔜 Future |

---

For full setup details, agent configuration, and GitHub Copilot integration see **[SETUP.md](./SETUP.md)**.
