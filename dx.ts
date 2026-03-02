#!/usr/bin/env bun
/**
 * dx — Developer Context CLI
 * Usage:
 *   dx index <path>          Index a repo into the knowledge store
 *   dx query "<keywords>"    Search across all indexed repos
 *   dx status                Show indexed repos and store info
 *   dx serve                 Start MCP server (stdio) for Claude Code / Copilot
 */
import { resolve } from "path";
import { indexRepo } from "./src/indexer.ts";
import { store } from "./src/store.ts";
import { getFileContext, formatFileContext } from "./src/file-context.ts";

const args = process.argv.slice(2);
const command = args[0];

async function cmdIndex(rawPath: string | undefined) {
  if (!rawPath) {
    console.error("Usage: dx index <path>");
    process.exit(1);
  }
  const absPath = resolve(rawPath);
  console.log(`\n📂 Indexing: ${absPath}`);
  console.log("   (skipping node_modules, .git, dist, build...)\n");

  const start = Date.now();
  const result = await indexRepo(absPath);
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);

  console.log(`✅ Done in ${elapsed}s`);
  console.log(`   Files indexed:    ${result.filesIndexed}`);
  console.log(`   Symbols extracted: ${result.symbolsExtracted}`);
  console.log(`   Skipped:          ${result.skipped}`);
  console.log(`   Store:            ${store.getDbPath()}\n`);
}

async function cmdQuery(query: string | undefined) {
  if (!query) {
    console.error("Usage: dx query \"<keywords>\"");
    process.exit(1);
  }

  const results = store.search(query);

  if (results.length === 0) {
    console.log(`\nNo results for: "${query}"`);
    console.log("Tip: run 'dx index <path>' first\n");
    return;
  }

  console.log(`\n🔍 Results for "${query}" (${results.length} files):\n`);
  for (const r of results) {
    const matchList = [...new Set(r.matches)].slice(0, 4).join(", ");
    console.log(`  [${r.repo}] ${r.relative_path}`);
    console.log(`    Matches: ${matchList}`);
    console.log(`    Full path: ${r.file}`);
    console.log();
  }
}

async function cmdStatus() {
  const repos = store.listRepos();

  // Show provider config
  const { loadProviderConfig, configPath, defaultModel } = await import("./src/providers/index.ts");
  const cfg = loadProviderConfig();
  const model = cfg.model ?? defaultModel(cfg.provider);
  console.log(`\n🤖 AI Provider`);
  console.log(`   Provider: ${cfg.provider}`);
  console.log(`   Model:    ${model}`);
  if (cfg.provider === "azure-openai") {
    console.log(`   Endpoint: ${cfg.endpoint ?? process.env.AZURE_OPENAI_ENDPOINT ?? "(not set)"}`);
    console.log(`   Deploy:   ${cfg.deployment ?? process.env.AZURE_OPENAI_DEPLOYMENT ?? "(not set)"}`);
  }
  console.log(`   Config:   ${configPath()}`);

  if (repos.length === 0) {
    console.log("\n📭 No repositories indexed yet.");
    console.log("   Run: dx index <path-to-repo>\n");
    return;
  }

  console.log(`\n📚 devctx Knowledge Store`);
  console.log(`   DB: ${store.getDbPath()}\n`);
  console.log(`Indexed repositories (${repos.length}):\n`);

  for (const r of repos) {
    console.log(`  📁 ${r.name}`);
    console.log(`     Files:   ${r.file_count}`);
    console.log(`     Path:    ${r.path}`);
    console.log(`     Updated: ${new Date(r.indexed_at).toLocaleString()}`);
    console.log();
  }
}

async function cmdServe() {
  // Dynamically import server only when needed (avoids MCP SDK overhead in CLI mode)
  const { startMcpServer } = await import("./src/server.ts");
  await startMcpServer();
}

async function cmdAsk(question: string | undefined, flags: string[]) {
  if (!question) {
    console.error('Usage: dx ask "<question>" [--cwd <path>] [--context <file1,file2>] [--model <name>] [--provider <name>]');
    process.exit(1);
  }

  const { loadProviderConfig, defaultModel } = await import("./src/providers/index.ts");

  let cwd = process.cwd();
  let model = "";
  let provider = "";
  let contextFiles: string[] = [];

  for (let i = 0; i < flags.length; i++) {
    if (flags[i] === "--cwd" && flags[i + 1]) cwd = resolve(flags[++i]);
    else if (flags[i] === "--model" && flags[i + 1]) model = flags[++i];
    else if (flags[i] === "--provider" && flags[i + 1]) provider = flags[++i];
    else if (flags[i] === "--context" && flags[i + 1]) {
      contextFiles = flags[++i].split(",").map(f => resolve(f));
    }
  }

  const providerOverrides = provider ? { provider: provider as any } : undefined;
  const cfg = loadProviderConfig(providerOverrides);
  if (!model) model = cfg.model ?? defaultModel(cfg.provider);

  const { runAgent } = await import("./src/agent.ts");

  // Subtle indicator so the user knows it's working
  process.stderr.write("🤔 Thinking...\r");

  const result = await runAgent({
    task: question,
    cwd,
    maxSteps: 10,       // lighter budget — one question, not a full task
    allowWrite: false,  // always read-only
    model,
    mode: "ask",
    contextFiles,
  });

  // Clear the "Thinking..." indicator
  process.stderr.write("              \r");

  if (!result.success) {
    console.error(`\n❌ ${result.conclusion}\n`);
    process.exit(1);
  }

  // Print the answer cleanly — no transcript noise, no "Conclusion:" prefix
  console.log(`\n${result.conclusion}\n`);
}

async function cmdSpec(subArgs: string[]) {
  const sub = subArgs[0];
  const cwd = process.cwd();

  const {
    specInit, specFeature, specPlan, specTasks,
    specImplement, specRoadmap, specStatus,
  } = await import("./src/spec.ts");

  switch (sub) {
    case "init":
      await specInit(cwd);
      break;
    case "feature":
      await specFeature(cwd, subArgs[1]);
      break;
    case "plan":
      await specPlan(cwd, subArgs[1]);
      break;
    case "tasks":
      await specTasks(cwd, subArgs[1]);
      break;
    case "implement":
      await specImplement(cwd, subArgs[1]);
      break;
    case "roadmap":
      await specRoadmap(cwd, subArgs[1]);
      break;
    case "status":
    case undefined:
      await specStatus(cwd);
      break;
    default:
      console.error(`Unknown spec subcommand: ${sub}`);
      console.error("Run 'dx spec' for usage");
      process.exit(1);
  }
}

async function cmdDb(subArgs: string[]) {
  const sub = subArgs[0];

  switch (sub) {
    case "index": {
      const cs = subArgs[1];
      if (!cs) {
        console.error('Usage: dx db index "<connection-string>" [--name <name>] [--views] [--verbose]');
        console.error('  Example: dx db index "Server=localhost;Database=mydb;User Id=sa;Password=pass;TrustServerCertificate=true;"');
        process.exit(1);
      }
      const name = subArgs.includes("--name") ? subArgs[subArgs.indexOf("--name") + 1] : undefined;
      const includeViews = subArgs.includes("--views");
      const verbose = subArgs.includes("--verbose");

      const { indexDatabase } = await import("./src/sql-indexer.ts");

      console.log(`\n🗄️  Crawling SQL Server database…`);
      if (verbose) console.log(`   (verbose mode)\n`);

      const start = Date.now();
      try {
        const result = await indexDatabase(cs, { name, includeViews, verbose, minFkConfidence: 0.45 });
        const elapsed = ((Date.now() - start) / 1000).toFixed(1);

        console.log(`\n✅ Done in ${elapsed}s`);
        console.log(`   Tables indexed:    ${result.tables}`);
        console.log(`   Columns indexed:   ${result.columns}`);
        console.log(`   Explicit FKs:      ${result.explicitFks}`);
        console.log(`   Inferred FKs:      ${result.inferredFks}`);
        console.log(`\n📊 Ontology summary:`);
        console.log(`   Entity tables:     ${result.ontology.entity}`);
        console.log(`   Junction tables:   ${result.ontology.junction}`);
        console.log(`   Lookup tables:     ${result.ontology.lookup}`);
        console.log(`   Fact tables:       ${result.ontology.fact}`);
        console.log(`   Audit/history:     ${result.ontology.audit}`);
        console.log(`   PII columns found: ${result.ontology.piiColumns}`);
        if (result.ontology.domains.length > 0) {
          console.log(`   Domains detected:  ${result.ontology.domains.join(", ")}`);
        }
        console.log(`   Store:             ${store.getDbPath()}\n`);
      } catch (e: any) {
        console.error(`\n❌ Error: ${e.message}\n`);
        process.exit(1);
      }
      break;
    }

    case "status": {
      const connections = store.listDbConnections();
      if (connections.length === 0) {
        console.log("\n📭 No databases indexed yet.");
        console.log('   Run: dx db index "<connection-string>"\n');
        return;
      }
      console.log(`\n🗄️  devctx SQL Knowledge Store`);
      console.log(`   DB: ${store.getDbPath()}\n`);
      console.log(`Indexed databases (${connections.length}):\n`);
      for (const c of connections) {
        console.log(`  🗃️  ${c.name}`);
        console.log(`      Server:   ${c.server}`);
        console.log(`      Database: ${c.database_name}`);
        console.log(`      Tables:   ${c.table_count}`);
        console.log(`      Updated:  ${new Date(c.indexed_at).toLocaleString()}`);

        const tables = store.getDbTables(c.id);
        const byType: Record<string, number> = {};
        for (const t of tables) byType[t.table_type] = (byType[t.table_type] ?? 0) + 1;
        const typeStr = Object.entries(byType).map(([k, v]) => `${v} ${k}`).join(", ");
        if (typeStr) console.log(`      Types:    ${typeStr}`);
        console.log();
      }
      break;
    }

    case "query": {
      const query = subArgs[1];
      if (!query) {
        console.error('Usage: dx db query "<keywords>"');
        process.exit(1);
      }
      const results = store.searchDbSchema(query);
      if (results.length === 0) {
        console.log(`\nNo DB schema results for: "${query}"\n`);
        return;
      }
      console.log(`\n🔍 DB schema results for "${query}" (${results.length}):\n`);
      for (const r of results) {
        const tags = r.matched_columns.length > 0
          ? `columns: ${[...new Set(r.matched_columns)].slice(0, 4).join(", ")}` : "";
        console.log(`  [${r.conn_name}] ${r.full_name} (${r.table_type}${r.domain ? `, domain: ${r.domain}` : ""})`);
        if (tags) console.log(`    ${tags}`);
        if (r.row_count > 0) console.log(`    rows: ${r.row_count.toLocaleString()}`);
        console.log();
      }
      break;
    }

    case "ontology": {
      const connections = store.listDbConnections();
      if (connections.length === 0) {
        console.log('\nNo databases indexed. Run: dx db index "<connection-string>"\n');
        return;
      }
      const targetName = subArgs[1];
      const conn = targetName
        ? connections.find(c => c.name === targetName || c.database_name === targetName)
        : connections[0];

      if (!conn) {
        console.error(`No connection found: ${targetName}`);
        process.exit(1);
      }

      const tables = store.getDbTables(conn.id);
      const rels = store.getDbRelationships(conn.id);

      console.log(`\n🧬 Ontology: ${conn.name} (${conn.database_name}@${conn.server})\n`);

      // Table type breakdown
      const byType: Record<string, string[]> = {};
      for (const t of tables) {
        if (!byType[t.table_type]) byType[t.table_type] = [];
        byType[t.table_type].push(t.full_name);
      }

      for (const [type, list] of Object.entries(byType).sort()) {
        const icon = { entity: "🏛️", junction: "🔗", lookup: "📋", fact: "📊", audit: "📜", unknown: "❓" }[type] ?? "•";
        console.log(`${icon}  ${type.toUpperCase()} (${list.length})`);
        for (const name of list.slice(0, 8)) console.log(`   • ${name}`);
        if (list.length > 8) console.log(`   … and ${list.length - 8} more`);
        console.log();
      }

      // Domains
      const domainMap: Record<string, string[]> = {};
      for (const t of tables) {
        const d = t.domain || "(ungrouped)";
        if (!domainMap[d]) domainMap[d] = [];
        domainMap[d].push(t.table_name);
      }
      if (Object.keys(domainMap).length > 1) {
        console.log("🗺️  DOMAINS");
        for (const [domain, tbls] of Object.entries(domainMap).sort()) {
          console.log(`   ${domain}: ${tbls.slice(0, 6).join(", ")}${tbls.length > 6 ? ` +${tbls.length - 6}` : ""}`);
        }
        console.log();
      }

      // PII columns
      const piiTables: Record<string, string[]> = {};
      for (const t of tables) {
        const cols = store.getDbColumns(t.id);
        for (const col of cols) {
          const tags: string[] = JSON.parse(col.semantics || "[]");
          const piiTags = tags.filter(tag => tag.startsWith("pii:"));
          if (piiTags.length > 0) {
            if (!piiTables[t.full_name]) piiTables[t.full_name] = [];
            piiTables[t.full_name].push(`${col.name} [${piiTags.join(",")}]`);
          }
        }
      }
      if (Object.keys(piiTables).length > 0) {
        console.log("🔒 PII COLUMNS DETECTED");
        for (const [tbl, cols] of Object.entries(piiTables)) {
          console.log(`   ${tbl}: ${cols.join(", ")}`);
        }
        console.log();
      }

      // Explicit vs inferred FKs
      const explicitFks = rels.filter(r => r.rel_type === "explicit_fk");
      const inferredFks = rels.filter(r => r.rel_type !== "explicit_fk");
      console.log(`🔗 RELATIONSHIPS`);
      console.log(`   Explicit FKs:  ${explicitFks.length}`);
      console.log(`   Inferred FKs:  ${inferredFks.length}`);
      if (inferredFks.length > 0) {
        const top5 = inferredFks.slice(0, 5);
        console.log(`   Top inferred:`);
        for (const r of top5) {
          console.log(`     ${r.fk_table}.${r.fk_column} → ${r.pk_table}.${r.pk_column} (${(r.confidence * 100).toFixed(0)}%)`);
        }
      }
      console.log();
      break;
    }

    case "schema": {
      const fullName = subArgs[1];
      if (!fullName) {
        console.error("Usage: dx db schema <schema.TableName>");
        process.exit(1);
      }
      const [schemaArg, tableArg] = fullName.includes(".") ? fullName.split(".") : ["dbo", fullName];
      const connections = store.listDbConnections();
      let found = false;
      for (const conn of connections) {
        const tables = store.getDbTables(conn.id);
        const table = tables.find(t =>
          t.table_name.toLowerCase() === tableArg.toLowerCase() &&
          t.schema_name.toLowerCase() === schemaArg.toLowerCase()
        );
        if (!table) continue;
        found = true;
        const cols = store.getDbColumns(table.id);
        const rels = store.getDbRelationships(conn.id).filter(r =>
          r.fk_table.toLowerCase() === table.table_name.toLowerCase() ||
          r.pk_table.toLowerCase() === table.table_name.toLowerCase()
        );

        console.log(`\n🗃️  ${table.full_name}`);
        console.log(`   Type:   ${table.table_type}${table.domain ? ` | Domain: ${table.domain}` : ""}`);
        console.log(`   Rows:   ${table.row_count.toLocaleString()}`);
        console.log(`   Source: ${conn.name} (${conn.database_name}@${conn.server})\n`);
        console.log("Columns:");
        for (const col of cols) {
          const tags: string[] = JSON.parse(col.semantics || "[]");
          const pkMarker = col.is_primary_key ? " 🔑" : "";
          const nullMarker = col.nullable ? "" : " NOT NULL";
          const tagStr = tags.length > 0 ? `  [${tags.join(", ")}]` : "";
          console.log(`  ${col.name}${pkMarker}  ${col.data_type}${nullMarker}${tagStr}`);
        }
        if (rels.length > 0) {
          console.log("\nRelationships:");
          for (const r of rels) {
            const conf = r.rel_type === "explicit_fk" ? "" : ` (${(r.confidence * 100).toFixed(0)}% conf)`;
            console.log(`  ${r.fk_schema}.${r.fk_table}.${r.fk_column} → ${r.pk_schema}.${r.pk_table}.${r.pk_column}${conf}`);
          }
        }
        console.log();
        break;
      }
      if (!found) {
        console.error(`Table not found: ${fullName}`);
        process.exit(1);
      }
      break;
    }

    default:
      console.log(`
dx db — SQL Server metadata crawler

Subcommands:
  dx db index "<conn-string>"  Crawl a SQL Server database and extract ontology
  dx db status                 List all indexed databases
  dx db query "<keywords>"     Search tables and columns by keyword
  dx db schema <schema.Table>  Show full schema for a specific table
  dx db ontology [<name>]      Show ontology summary (table types, domains, PII)

Index options:
  --name <name>                Friendly name for this connection
  --views                      Also index views
  --verbose                    Show progress during crawl

Connection string format (SQL Server):
  "Server=<host>;Database=<db>;User Id=<user>;Password=<pass>;TrustServerCertificate=true;"
`);
  }
}

async function cmdContext(rawPath: string | undefined, _flags: string[]) {
  if (!rawPath) {
    console.error("Usage: dx context <file-path>");
    process.exit(1);
  }
  const absPath = resolve(rawPath);
  const ctx = await getFileContext(absPath) ?? await getFileContext(rawPath);
  if (!ctx) {
    console.error(`File not found in index: ${rawPath}`);
    console.error("Run: dx index <repo-path>  to index the repository first.");
    process.exit(1);
  }
  console.log(formatFileContext(ctx));
}

async function cmdWatch(rawPath: string | undefined, flags: string[]) {
  if (!rawPath) {
    console.error("Usage: dx watch <path> [--quiet]");
    process.exit(1);
  }
  const absPath = resolve(rawPath);
  const quiet = flags.includes("--quiet");

  const { watchRepo } = await import("./src/watcher.ts");
  await watchRepo(absPath, { quiet });
}

async function cmdAgent(task: string | undefined, flags: string[]) {
  if (!task) {
    console.error('Usage: dx agent "<task description>" [--cwd <path>] [--write] [--steps <n>] [--model <name>]');
    process.exit(1);
  }

  // Minimal flag parser — no external deps
  let cwd = process.cwd();
  let allowWrite = false;
  let maxSteps = 20;
  let model = "";
  let provider = "";

  for (let i = 0; i < flags.length; i++) {
    if (flags[i] === "--cwd" && flags[i + 1]) cwd = flags[++i];
    else if (flags[i] === "--write") allowWrite = true;
    else if (flags[i] === "--steps" && flags[i + 1]) maxSteps = Number(flags[++i]);
    else if (flags[i] === "--model" && flags[i + 1]) model = flags[++i];
    else if (flags[i] === "--provider" && flags[i + 1]) provider = flags[++i];
  }

  const { loadProviderConfig, defaultModel } = await import("./src/providers/index.ts");
  const providerOverrides = provider ? { provider: provider as any } : undefined;
  const cfg = loadProviderConfig(providerOverrides);
  if (!model) model = cfg.model ?? defaultModel(cfg.provider);

  const { runAgent } = await import("./src/agent.ts");

  console.log(`\n🤖 Agent task: ${task}`);
  console.log(`   Working dir: ${cwd}`);
  console.log(`   Write access: ${allowWrite ? "yes" : "no (read-only)"}`);
  console.log(`   Max steps: ${maxSteps}`);
  console.log(`   Provider: ${cfg.provider}`);
  console.log(`   Model: ${model}\n`);

  const result = await runAgent({ task, cwd, maxSteps, allowWrite, model, providerOverrides: providerOverrides });

  console.log(result.transcript);
  console.log("\n--- Conclusion ---");
  console.log(result.conclusion);
  console.log(`\nCompleted in ${result.steps} step(s). Success: ${result.success}`);

  process.exit(result.success ? 0 : 1);
}

function printHelp() {
  console.log(`
devctx — Developer Context Server v0.1.0

Commands:
  dx index <path>          Index a repository into the knowledge store
  dx query "<keywords>"    Search across all indexed repos
  dx status                Show indexed repos and store location
  dx serve                 Start MCP server (stdio) for AI tool integration
  dx watch <path>          Watch a repo for changes and reindex automatically
  dx ask "<question>"      Ask a question about your codebase (conversational Q&A)
  dx spec <subcommand>     Spec-driven development workflows (spec-kit)
  dx db <subcommand>       SQL Server metadata crawler + ontology extractor
  dx context <file>        Show symbols, imports, dependents, and siblings for a file
  dx agent "<task>"        Run the autonomous coding agent

Ask options:
  --cwd <path>             Working directory to scope search (default: current dir)
  --context <files>        Comma-separated file paths to inject as context
  --model <name>           Model name (default: from config or provider default)
  --provider <name>        AI provider: anthropic | azure-openai | github-copilot

Spec subcommands:
  dx spec init                   Initialize spec-kit in current directory
  dx spec feature <name>         Start a new feature spec (creates branch + spec.md)
  dx spec plan <name>            Generate technical plan for a feature
  dx spec tasks <name>           Break feature plan into ordered tasks
  dx spec implement <name>       Execute implementation from tasks.md
  dx spec roadmap <app-name>     Plan a full product roadmap
  dx spec status                 Show all features and their spec/plan/tasks progress

Watch options:
  --quiet                  Suppress per-file update messages

Agent options:
  --cwd <path>             Working directory (default: current dir)
  --write                  Allow file writes (default: read-only)
  --steps <n>              Max reasoning steps (default: 20)
  --model <name>           Model name (default: from config or provider default)
  --provider <name>        AI provider: anthropic | azure-openai | github-copilot

Examples:
  dx index ./my-app
  dx index /c/projects/backend-api
  dx query "authentication middleware"
  dx query "UserService"
  dx status
  dx serve
  dx watch ./my-app
  dx watch ./my-app --quiet
  dx ask "where does authentication token validation happen?"
  dx ask "how does the watcher debounce logic work?"
  dx ask "what would break if I changed the store schema?" --cwd ./my-app
  dx ask "explain this file" --context src/agent.ts
  dx spec init
  dx spec feature add-oauth-login
  dx spec plan add-oauth-login
  dx spec tasks add-oauth-login
  dx spec implement add-oauth-login
  dx spec roadmap my-saas-app
  dx agent "what files are in this repo and which has the most symbols?"
  dx agent "refactor the search method to support fuzzy matching" --write

Provider configuration (~/.devctx/config.json):
  Anthropic (default):
    { "provider": "anthropic" }
    Env: ANTHROPIC_API_KEY

  Azure OpenAI:
    { "provider": "azure-openai", "endpoint": "my-resource", "deployment": "gpt-4o", "apiKey": "..." }
    Env: AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_DEPLOYMENT, AZURE_OPENAI_KEY, AZURE_OPENAI_API_VERSION

  GitHub Copilot (requires: gh auth login):
    { "provider": "github-copilot", "model": "gpt-4o" }
    Env: GITHUB_TOKEN (or uses 'gh auth token' automatically)

Claude Code integration (add to ~/.claude/settings.json):
  {
    "mcpServers": {
      "devctx": {
        "command": "bun",
        "args": ["run", "${import.meta.path}","serve"]
      }
    }
  }
`);
}

// Main dispatch
switch (command) {
  case "index":
    await cmdIndex(args[1]);
    break;
  case "query":
    await cmdQuery(args[1]);
    break;
  case "status":
    await cmdStatus();
    break;
  case "serve":
    await cmdServe();
    break;
  case "ask":
    await cmdAsk(args[1], args.slice(2));
    break;
  case "spec":
    await cmdSpec(args.slice(1));
    break;
  case "watch":
    await cmdWatch(args[1], args.slice(2));
    break;
  case "agent":
    await cmdAgent(args[1], args.slice(2));
    break;
  case "db":
    await cmdDb(args.slice(1));
    break;
  case "context":
    await cmdContext(args[1], args.slice(2));
    break;
  case "help":
  case "--help":
  case "-h":
  case undefined:
    printHelp();
    break;
  default:
    console.error(`Unknown command: ${command}`);
    console.error("Run 'dx help' for usage");
    process.exit(1);
}
