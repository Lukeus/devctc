/**
 * files.ts — file_read, file_list, file_write tools
 * All paths are sandboxed to ctx.cwd via path traversal guard.
 */
import { readdirSync, statSync, existsSync } from "fs";
import { resolve, join, relative } from "path";
import type { ToolContext, ToolOutput } from "./index.ts";

// ---- Shared path guard ----

function safePath(cwd: string, inputPath: string): { resolved: string; error?: string } {
  const resolved = resolve(cwd, inputPath);
  // Normalize to forward slashes for comparison on Windows
  const normalCwd = cwd.replace(/\\/g, "/");
  const normalResolved = resolved.replace(/\\/g, "/");
  if (normalResolved !== normalCwd && !normalResolved.startsWith(normalCwd + "/")) {
    return {
      resolved,
      error: `ERROR: Path "${inputPath}" escapes the working directory. Only paths within ${cwd} are allowed.`,
    };
  }
  return { resolved };
}

// ---- file_read ----

export const FILE_READ_DEF = {
  name: "file_read",
  description: "Read the contents of a file. Path is relative to the working directory. Returns up to 4000 lines.",
  input_schema: {
    type: "object" as const,
    properties: {
      path: { type: "string", description: "File path (relative to working directory)" },
      offset: { type: "number", description: "Start at this line number (1-indexed, default 1)" },
      limit: { type: "number", description: "Max lines to return (default 4000)" },
    },
    required: ["path"],
  },
};

export async function fileRead(
  input: { path: string; offset?: number; limit?: number },
  ctx: ToolContext
): Promise<ToolOutput> {
  const { resolved, error } = safePath(ctx.cwd, input.path);
  if (error) return { output: error, isError: true };

  if (!existsSync(resolved)) {
    return { output: `ERROR: File not found: ${input.path}`, isError: true };
  }

  let text: string;
  try {
    text = await Bun.file(resolved).text();
  } catch (e: any) {
    return { output: `ERROR: Could not read file: ${e.message}`, isError: true };
  }

  const lines = text.split("\n");
  const offset = Math.max(1, input.offset ?? 1);
  const limit = Math.min(input.limit ?? 4_000, 4_000);
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  const truncated = lines.length > offset - 1 + limit;

  const numbered = slice.map((line, i) => `${offset + i}: ${line}`).join("\n");
  const footer = truncated
    ? `\n...[file has ${lines.length} lines total; showing ${offset}–${offset + slice.length - 1}]`
    : "";

  return { output: numbered + footer, isError: false };
}

// ---- file_list ----

export const FILE_LIST_DEF = {
  name: "file_list",
  description: "List files and directories at the given path (relative to working directory).",
  input_schema: {
    type: "object" as const,
    properties: {
      path: { type: "string", description: "Directory path (relative to working directory, default '.')" },
    },
    required: [],
  },
};

export async function fileList(
  input: { path?: string },
  ctx: ToolContext
): Promise<ToolOutput> {
  const dirPath = input.path ?? ".";
  const { resolved, error } = safePath(ctx.cwd, dirPath);
  if (error) return { output: error, isError: true };

  if (!existsSync(resolved)) {
    return { output: `ERROR: Directory not found: ${dirPath}`, isError: true };
  }

  let entries: string[];
  try {
    entries = readdirSync(resolved);
  } catch (e: any) {
    return { output: `ERROR: Could not list directory: ${e.message}`, isError: true };
  }

  const lines = entries.map((name) => {
    try {
      const fullPath = join(resolved, name);
      const stat = statSync(fullPath);
      const type = stat.isDirectory() ? "dir " : "file";
      const size = stat.isDirectory() ? "" : ` (${stat.size} bytes)`;
      return `${type}  ${name}${size}`;
    } catch {
      return `???   ${name}`;
    }
  });

  return {
    output: `Contents of ${relative(ctx.cwd, resolved) || "."}:\n${lines.join("\n")}`,
    isError: false,
  };
}

// ---- file_write ----

export const FILE_WRITE_DEF = {
  name: "file_write",
  description:
    "Write or overwrite a file with the given content. Only available when write access is enabled. Path is relative to working directory.",
  input_schema: {
    type: "object" as const,
    properties: {
      path: { type: "string", description: "File path (relative to working directory)" },
      content: { type: "string", description: "Content to write to the file" },
    },
    required: ["path", "content"],
  },
};

export async function fileWrite(
  input: { path: string; content: string },
  ctx: ToolContext
): Promise<ToolOutput> {
  if (!ctx.allowWrite) {
    return {
      output: "ERROR: Write access is disabled. The agent was started in read-only mode.",
      isError: true,
    };
  }

  const { resolved, error } = safePath(ctx.cwd, input.path);
  if (error) return { output: error, isError: true };

  try {
    await Bun.write(resolved, input.content);
  } catch (e: any) {
    return { output: `ERROR: Could not write file: ${e.message}`, isError: true };
  }

  return {
    output: `Written ${input.content.length} bytes to ${input.path}`,
    isError: false,
  };
}
