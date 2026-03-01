/**
 * tools/index.ts — barrel file
 * Exports shared types and the tool registry used by the agent loop.
 */
import { TOOL_DEF as shellDef, execute as shellExec } from "./shell.ts";
import {
  FILE_READ_DEF,
  FILE_LIST_DEF,
  FILE_WRITE_DEF,
  fileRead,
  fileList,
  fileWrite,
} from "./files.ts";
import { TOOL_DEF as searchDef, execute as repoSearch } from "./search.ts";
import { TOOL_DEF as webDef, execute as webFetch } from "./web.ts";

// ---- Shared types ----

export interface ToolContext {
  cwd: string;
  allowWrite: boolean;
}

export interface ToolOutput {
  output: string;
  isError: boolean;
}

export type ToolExecutor = (input: any, ctx: ToolContext) => Promise<ToolOutput>;

// ---- Registry ----

/** All tool definitions sent to the Anthropic API */
export function buildToolList(allowWrite: boolean) {
  const defs = [shellDef, FILE_READ_DEF, FILE_LIST_DEF, searchDef, webDef];
  if (allowWrite) defs.push(FILE_WRITE_DEF);
  return defs;
}

/** Map of tool name → executor function */
export const TOOL_EXECUTORS: Record<string, ToolExecutor> = {
  shell_exec: shellExec,
  file_read: fileRead,
  file_list: fileList,
  file_write: fileWrite,
  repo_search: repoSearch,
  web_fetch: webFetch,
};
