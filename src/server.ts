/**
 * server.ts — MCP server (stdio transport)
 * Tools: index_repo, query_context, list_repos
 * Compatible with Claude Code and GitHub Copilot (MCP clients)
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { resolve } from "path";
import { indexRepo } from "./indexer.ts";
import { store } from "./store.ts";
import { runAgent } from "./agent.ts";
import { listSpecFeatures, readSpecFileSync } from "./spec.ts";
import { indexDatabase } from "./sql-indexer.ts";
import { getFileContext, formatFileContext } from "./file-context.ts";

export async function startMcpServer() {
  const server = new McpServer({
    name: "devctx",
    version: "0.1.0",
  });

  // Tool: index_repo
  server.tool(
    "index_repo",
    "Index a code repository into the knowledge store. Call this once per repo, or to refresh.",
    {
      path: z.string().describe("Absolute or relative path to the repository root"),
    },
    async ({ path }) => {
      const absPath = resolve(path);
      const result = await indexRepo(absPath);
      return {
        content: [
          {
            type: "text",
            text: [
              `✅ Indexed: ${absPath}`,
              `   Files: ${result.filesIndexed}`,
              `   Symbols: ${result.symbolsExtracted}`,
              `   Skipped (binary/unknown): ${result.skipped}`,
              `   Store: ${store.getDbPath()}`,
            ].join("\n"),
          },
        ],
      };
    }
  );

  // Tool: query_context
  server.tool(
    "query_context",
    "Search the cross-repo knowledge store for files and symbols matching a query. Returns ranked results with file paths.",
    {
      query: z.string().describe("Keywords, function names, or natural language describing what you're looking for"),
      repos: z.array(z.string()).optional().describe("Filter to specific repo names (optional)"),
      limit: z.number().optional().default(10).describe("Max results to return (default 10)"),
    },
    async ({ query, repos, limit }) => {
      const results = store.search(query, repos).slice(0, limit ?? 10);

      if (results.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: `No results found for: "${query}"\n\nTip: Run index_repo on your codebases first.`,
            },
          ],
        };
      }

      const output = results.map((r, i) => {
        const matchList = [...new Set(r.matches)].slice(0, 5).join(", ");
        return `${i + 1}. [${r.repo}] ${r.relative_path} (${r.lines} lines)\n   Matches: ${matchList}\n   Path: ${r.file}`;
      }).join("\n\n");

      return {
        content: [
          {
            type: "text",
            text: `Found ${results.length} result(s) for "${query}":\n\n${output}`,
          },
        ],
      };
    }
  );

  // Tool: list_repos
  server.tool(
    "list_repos",
    "List all repositories currently indexed in the knowledge store.",
    {},
    async () => {
      const repos = store.listRepos();

      if (repos.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "No repositories indexed yet.\n\nRun: dx index <path-to-repo>",
            },
          ],
        };
      }

      const output = repos.map(r =>
        `• ${r.name} — ${r.file_count} files\n  Path: ${r.path}\n  Indexed: ${new Date(r.indexed_at).toLocaleString()}`
      ).join("\n\n");

      return {
        content: [
          {
            type: "text",
            text: `Indexed repositories (${repos.length}):\n\n${output}\n\nStore: ${store.getDbPath()}`,
          },
        ],
      };
    }
  );

  // Tool: agent_task
  server.tool(
    "agent_task",
    "Run an autonomous coding agent that can execute shell commands, read/write files, search the devctx knowledge store, and fetch URLs to complete a multi-step coding task. Returns a transcript of actions taken and a final conclusion.",
    {
      task: z.string().describe("Natural language description of what the agent should accomplish"),
      cwd: z.string().optional().describe("Working directory for the agent (defaults to current directory)"),
      max_steps: z.number().optional().describe("Maximum reasoning steps before halting (default 20)"),
      allow_write: z.boolean().optional().describe("Whether the agent may write/edit files (default false — read-only)"),
      model: z.string().optional().describe("Anthropic model to use (default claude-opus-4-6)"),
    },
    async ({ task, cwd, max_steps, allow_write, model }) => {
      try {
        const result = await runAgent({
          task,
          cwd: cwd ? resolve(cwd) : process.cwd(),
          maxSteps: max_steps ?? 20,
          allowWrite: allow_write ?? false,
          model: model ?? "claude-opus-4-6",
        });

        const statusLine = result.success
          ? `✅ Completed in ${result.steps} step(s)`
          : `⚠️ Stopped after ${result.steps} step(s)`;

        return {
          content: [
            {
              type: "text",
              text: `${statusLine}\n\n${result.transcript}\n\n---\n\n**Conclusion:** ${result.conclusion}`,
            },
          ],
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `ERROR: ${e.message}` }],
        };
      }
    }
  );

  // Tool: spec_list_features
  server.tool(
    "spec_list_features",
    "List all spec-kit features found in a repo's .specify/specs/ directory. Shows which stages (spec, plan, tasks) are complete for each feature.",
    {
      path: z.string().describe("Absolute or relative path to the repository root"),
    },
    async ({ path }) => {
      const repoRoot = resolve(path);
      const features = listSpecFeatures(repoRoot);

      if (features.length === 0) {
        return {
          content: [{
            type: "text",
            text: `No spec features found in ${repoRoot}/.specify/specs/\n\nRun: dx spec init && dx spec feature <name>`,
          }],
        };
      }

      const { existsSync } = await import("fs");
      const { join } = await import("path");
      const lines = features.map(f => {
        const s = existsSync(join(repoRoot, ".specify", "specs", f, "spec.md"));
        const p = existsSync(join(repoRoot, ".specify", "specs", f, "plan.md"));
        const t = existsSync(join(repoRoot, ".specify", "specs", f, "tasks.md"));
        return `• ${f}  [${s ? "✅" : "⬜"} spec | ${p ? "✅" : "⬜"} plan | ${t ? "✅" : "⬜"} tasks]`;
      });

      return {
        content: [{
          type: "text",
          text: `Spec features in ${repoRoot} (${features.length}):\n\n${lines.join("\n")}`,
        }],
      };
    }
  );

  // Tool: spec_get_spec
  server.tool(
    "spec_get_spec",
    "Read the spec.md requirements document for a given spec-kit feature. Returns user stories and acceptance criteria.",
    {
      path: z.string().describe("Absolute or relative path to the repository root"),
      feature: z.string().describe("Feature name (directory name under .specify/specs/)"),
    },
    async ({ path, feature }) => {
      const repoRoot = resolve(path);
      const content = readSpecFileSync(repoRoot, feature, "spec.md");
      if (!content) {
        return {
          content: [{
            type: "text",
            text: `No spec.md found for feature "${feature}" in ${repoRoot}\n\nRun: dx spec feature ${feature}`,
          }],
        };
      }
      return { content: [{ type: "text", text: content }] };
    }
  );

  // Tool: spec_get_plan
  server.tool(
    "spec_get_plan",
    "Read the plan.md technical implementation plan for a given spec-kit feature. Returns architecture, data model references, and implementation strategy.",
    {
      path: z.string().describe("Absolute or relative path to the repository root"),
      feature: z.string().describe("Feature name (directory name under .specify/specs/)"),
    },
    async ({ path, feature }) => {
      const repoRoot = resolve(path);
      const content = readSpecFileSync(repoRoot, feature, "plan.md");
      if (!content) {
        return {
          content: [{
            type: "text",
            text: `No plan.md found for feature "${feature}" in ${repoRoot}\n\nRun: dx spec plan ${feature}`,
          }],
        };
      }
      return { content: [{ type: "text", text: content }] };
    }
  );

  // Tool: spec_get_tasks
  server.tool(
    "spec_get_tasks",
    "Read the tasks.md ordered task breakdown for a given spec-kit feature. Returns dependency-ordered tasks with parallel execution markers.",
    {
      path: z.string().describe("Absolute or relative path to the repository root"),
      feature: z.string().describe("Feature name (directory name under .specify/specs/)"),
    },
    async ({ path, feature }) => {
      const repoRoot = resolve(path);
      const content = readSpecFileSync(repoRoot, feature, "tasks.md");
      if (!content) {
        return {
          content: [{
            type: "text",
            text: `No tasks.md found for feature "${feature}" in ${repoRoot}\n\nRun: dx spec tasks ${feature}`,
          }],
        };
      }
      return { content: [{ type: "text", text: content }] };
    }
  );

  // Tool: index_database
  server.tool(
    "index_database",
    "Crawl a SQL Server database and index its schema (tables, columns, relationships) into the knowledge store. Runs ontology extraction to auto-classify table types, detect domains, tag PII columns, and infer implicit foreign keys.",
    {
      connection_string: z.string().describe("SQL Server connection string, e.g. Server=host;Database=mydb;User Id=sa;Password=secret;TrustServerCertificate=True"),
      name: z.string().optional().describe("Human-readable label for this connection (default: database name from connection string)"),
      include_views: z.boolean().optional().describe("Whether to include views in the schema crawl (default false)"),
    },
    async ({ connection_string, name, include_views }) => {
      try {
        const result = await indexDatabase(connection_string, {
          name,
          includeViews: include_views ?? false,
        });
        const ont = result.ontology;
        return {
          content: [
            {
              type: "text",
              text: [
                `✅ Indexed: ${result.connectionName}`,
                `   Tables: ${result.tablesIndexed}`,
                `   Columns: ${result.columnsIndexed}`,
                `   Explicit FKs: ${result.explicitFks}`,
                `   Inferred FKs: ${result.inferredFks}`,
                "",
                "Ontology summary:",
                `   Table types: ${Object.entries(ont.tableCounts).map(([k, v]) => `${k}=${v}`).join(", ")}`,
                `   Domains: ${ont.domains.map(d => d.name).join(", ") || "(none detected)"}`,
                `   PII columns: ${ont.piiColumnCount}`,
                `   Audit columns: ${ont.auditColumnCount}`,
              ].join("\n"),
            },
          ],
        };
      } catch (e: any) {
        return {
          content: [{ type: "text", text: `ERROR: ${e.message}` }],
        };
      }
    }
  );

  // Tool: list_databases
  server.tool(
    "list_databases",
    "List all SQL Server databases currently indexed in the knowledge store.",
    {},
    async () => {
      const connections = store.listDbConnections();
      if (connections.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "No databases indexed yet.\n\nRun: dx db index \"<connection-string>\"",
            },
          ],
        };
      }
      const output = connections.map(c =>
        `• ${c.name} — ${c.table_count} tables\n  Server: ${c.server}  Database: ${c.database}\n  Indexed: ${new Date(c.indexed_at).toLocaleString()}`
      ).join("\n\n");
      return {
        content: [
          {
            type: "text",
            text: `Indexed databases (${connections.length}):\n\n${output}`,
          },
        ],
      };
    }
  );

  // Tool: query_database_schema
  server.tool(
    "query_database_schema",
    "Search the indexed SQL Server schema for tables and columns matching a query. Returns ranked results with table types, domains, and semantic tags.",
    {
      query: z.string().describe("Keywords or natural language describing what you're looking for (e.g. 'customer email', 'order status', 'price')"),
      connection: z.string().optional().describe("Filter results to a specific database name (optional)"),
      limit: z.number().optional().default(20).describe("Max results to return (default 20)"),
    },
    async ({ query, connection, limit }) => {
      // Resolve connection name to ID if provided
      let connId: number | undefined;
      if (connection) {
        const conns = store.listDbConnections();
        const match = conns.find(c => c.name.toLowerCase() === connection.toLowerCase() || c.database.toLowerCase() === connection.toLowerCase());
        if (!match) {
          return {
            content: [{ type: "text", text: `No indexed database found with name "${connection}". Run list_databases to see available databases.` }],
          };
        }
        connId = match.id;
      }

      const results = store.searchDbSchema(query, connId).slice(0, limit ?? 20);
      if (results.length === 0) {
        return {
          content: [{ type: "text", text: `No schema matches found for: "${query}"` }],
        };
      }

      const output = results.map((r, i) => {
        const semantic = r.semantics?.length ? `  Tags: ${r.semantics.join(", ")}` : "";
        const col = r.column_name ? `\n   Column: ${r.column_name} (${r.data_type ?? "?"})${semantic}` : "";
        return `${i + 1}. [${r.connection_name}] ${r.schema_name}.${r.table_name} (${r.table_type ?? "unknown"})${col}`;
      }).join("\n\n");

      return {
        content: [
          {
            type: "text",
            text: `Found ${results.length} result(s) for "${query}":\n\n${output}`,
          },
        ],
      };
    }
  );

  // Tool: get_table_schema
  server.tool(
    "get_table_schema",
    "Get the full schema for a specific table: all columns with data types, nullability, semantic tags, PK/FK information, and relationships.",
    {
      connection: z.string().describe("Database name (as shown in list_databases)"),
      table: z.string().describe("Table name, optionally schema-qualified (e.g. 'Orders' or 'dbo.Orders')"),
    },
    async ({ connection, table }) => {
      const conns = store.listDbConnections();
      const conn = conns.find(c => c.name.toLowerCase() === connection.toLowerCase() || c.database.toLowerCase() === connection.toLowerCase());
      if (!conn) {
        return {
          content: [{ type: "text", text: `No indexed database found with name "${connection}". Run list_databases to see available databases.` }],
        };
      }

      // Parse optional schema qualifier
      const [schemaFilter, tableFilter] = table.includes(".")
        ? table.split(".", 2) as [string, string]
        : [undefined, table];

      const allTables = store.getDbTables(conn.id);
      const match = allTables.find(t =>
        t.table_name.toLowerCase() === tableFilter.toLowerCase() &&
        (schemaFilter === undefined || t.schema_name.toLowerCase() === schemaFilter.toLowerCase())
      );

      if (!match) {
        return {
          content: [{ type: "text", text: `Table "${table}" not found in database "${connection}".` }],
        };
      }

      const columns = store.getDbColumns(match.id);
      const relationships = store.getDbRelationships(conn.id);
      const outRels = relationships.filter(r => r.from_schema === match.schema_name && r.from_table === match.table_name);
      const inRels = relationships.filter(r => r.to_schema === match.schema_name && r.to_table === match.table_name);

      const colLines = columns.map(c => {
        const pk = c.is_primary_key ? " [PK]" : "";
        const nullable = c.is_nullable ? "" : " NOT NULL";
        const tags = c.semantics?.length ? ` ← ${c.semantics.join(", ")}` : "";
        return `  ${c.column_name.padEnd(30)} ${(c.data_type ?? "?").padEnd(20)}${nullable}${pk}${tags}`;
      });

      const relLines: string[] = [];
      for (const r of outRels) {
        const conf = r.confidence < 1.0 ? ` (inferred, confidence=${r.confidence.toFixed(2)})` : "";
        relLines.push(`  → ${r.to_schema}.${r.to_table}.${r.to_column} via ${r.from_column}${conf}`);
      }
      for (const r of inRels) {
        const conf = r.confidence < 1.0 ? ` (inferred, confidence=${r.confidence.toFixed(2)})` : "";
        relLines.push(`  ← ${r.from_schema}.${r.from_table}.${r.from_column} references ${r.to_column}${conf}`);
      }

      const lines = [
        `Table: ${match.schema_name}.${match.table_name}`,
        `Type: ${match.table_type ?? "unknown"} | Domain: ${match.domain ?? "(unclassified)"} | Rows: ${match.row_count?.toLocaleString() ?? "?"}`,
        "",
        `Columns (${columns.length}):`,
        ...colLines,
      ];
      if (relLines.length > 0) {
        lines.push("", `Relationships (${relLines.length}):`, ...relLines);
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
      };
    }
  );

  // Tool: get_file_context
  server.tool(
    "get_file_context",
    "Given a file path, returns its symbols (functions/classes/types), the files it imports (dependencies), the files that import it (dependents), and sibling files in the same directory. Ideal for understanding how a file fits into the broader codebase.",
    {
      path: z.string().describe("Absolute or relative path to the file"),
      repo_root: z.string().optional().describe("Repo root path (used for import resolution). Auto-detected if omitted."),
    },
    async ({ path: filePath, repo_root }) => {
      const ctx = await getFileContext(resolve(filePath), repo_root ? resolve(repo_root) : undefined);

      if (!ctx) {
        // Try relative path as-is before giving up
        const ctx2 = await getFileContext(filePath, repo_root);
        if (!ctx2) {
          return {
            content: [{
              type: "text",
              text: `File not found in index: "${filePath}"\n\nRun: dx index <repo-path> to index the repository first.`,
            }],
          };
        }
        return { content: [{ type: "text", text: formatFileContext(ctx2) }] };
      }

      return { content: [{ type: "text", text: formatFileContext(ctx) }] };
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
