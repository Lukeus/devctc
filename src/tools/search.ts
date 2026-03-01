/**
 * search.ts — repo_search tool
 * Wraps the devctx store.search() singleton.
 */
import { store } from "../store.ts";
import type { ToolContext, ToolOutput } from "./index.ts";

export const TOOL_DEF = {
  name: "repo_search",
  description:
    "Search the devctx knowledge store for files and symbols matching keywords across all indexed repositories. Use this to find relevant code before reading files.",
  input_schema: {
    type: "object" as const,
    properties: {
      query: {
        type: "string",
        description: "Keywords, function names, or natural language describing what to find",
      },
      repos: {
        type: "array",
        items: { type: "string" },
        description: "Filter to specific repo names (optional, searches all by default)",
      },
      limit: {
        type: "number",
        description: "Max results to return (default 10)",
      },
    },
    required: ["query"],
  },
};

export async function execute(
  input: { query: string; repos?: string[]; limit?: number },
  _ctx: ToolContext
): Promise<ToolOutput> {
  const results = store.search(input.query, input.repos).slice(0, input.limit ?? 10);

  if (results.length === 0) {
    return {
      output: `No results found for: "${input.query}"\n\nTip: Run 'dx index <path>' to index repositories first.`,
      isError: false,
    };
  }

  const lines = results.map((r, i) => {
    const matchList = [...new Set(r.matches)].slice(0, 5).join(", ");
    return `${i + 1}. [${r.repo}] ${r.relative_path} (${r.lines} lines)\n   Matches: ${matchList}\n   Path: ${r.file}`;
  });

  return {
    output: `Found ${results.length} result(s) for "${input.query}":\n\n${lines.join("\n\n")}`,
    isError: false,
  };
}
