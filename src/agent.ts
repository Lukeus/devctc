/**
 * agent.ts — ReAct coding agent loop
 *
 * Implements a Reason + Act loop using the Anthropic Messages API.
 * The agent iteratively calls tools until it reaches a conclusion
 * or hits the max_steps limit.
 *
 * No external SDK — uses Bun's native fetch directly.
 */
import { buildToolList, TOOL_EXECUTORS } from "./tools/index.ts";

// ---- Public types ----

export interface AgentOptions {
  task: string;
  cwd: string;
  maxSteps: number;
  allowWrite: boolean;
  model: string;
  /** "task" = full ReAct coding agent (default). "ask" = lightweight Q&A responder. */
  mode?: "task" | "ask";
  /** Extra file paths to inject as context at the start of an ask session. */
  contextFiles?: string[];
}

export interface AgentResult {
  transcript: string;
  conclusion: string;
  steps: number;
  success: boolean;
}

// ---- Anthropic API types (minimal) ----

interface TextBlock {
  type: "text";
  text: string;
}

interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
}

interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error: boolean;
}

type ContentBlock = TextBlock | ToolUseBlock;

interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | Array<ContentBlock | ToolResultBlock>;
}

interface AnthropicResponse {
  id: string;
  stop_reason: "end_turn" | "tool_use" | "max_tokens" | "stop_sequence";
  content: ContentBlock[];
  usage?: { input_tokens: number; output_tokens: number };
}

// ---- Helpers ----

function extractText(blocks: ContentBlock[]): string {
  return blocks
    .filter((b): b is TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

function extractToolCalls(blocks: ContentBlock[]): ToolUseBlock[] {
  return blocks.filter((b): b is ToolUseBlock => b.type === "tool_use");
}

async function callClaude(params: {
  model: string;
  system: string;
  messages: AnthropicMessage[];
  tools: ReturnType<typeof buildToolList>;
  apiKey: string;
}): Promise<AnthropicResponse> {
  const resp = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": params.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: params.model,
      system: params.system,
      messages: params.messages,
      tools: params.tools,
      max_tokens: 4096,
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Anthropic API error ${resp.status}: ${errText}`);
  }

  return resp.json() as Promise<AnthropicResponse>;
}

function buildSystemPrompt(opts: AgentOptions): string {
  if (opts.mode === "ask") {
    return `You are a codebase Q&A assistant integrated with devctx, a cross-repo knowledge system.

Working directory: ${opts.cwd}
Access: Read-only. You may NOT modify any files.

Available tools:
- repo_search: Search devctx indexed repositories for files and symbols by keyword. Use this first.
- file_read: Read a file's contents.
- file_list: List a directory's contents.
- web_fetch: Fetch a URL if the question requires external information.

Your job is to answer the user's question directly and clearly.

Guidelines:
1. Use repo_search first to find relevant files — search for keywords from the question.
2. Read the most relevant files to ground your answer in actual code.
3. Answer in plain, direct prose. No step-by-step task framing.
4. If the answer is in a specific file, cite it: "In \`src/auth.ts\` line 42..."
5. If you cannot find enough information, say so clearly rather than guessing.
6. Keep your answer concise. Don't summarize what you did — just answer the question.`;
  }

  return `You are a coding agent integrated with devctx, a cross-repo knowledge system.

Working directory: ${opts.cwd}
Write access: ${opts.allowWrite ? "ENABLED" : "DISABLED — you may only read files, not modify them"}

Available tools:
- shell_exec: Run shell commands. Use for running tests, builds, listings, or any CLI operations.
- file_read: Read a file's contents.
- file_list: List a directory's contents.
${opts.allowWrite ? "- file_write: Write or overwrite a file." : ""}
- repo_search: Search devctx indexed repositories for files and symbols by keyword.
- web_fetch: Fetch a URL and return its text content.

Guidelines:
1. Start by understanding the task. Use repo_search to find relevant files.
2. Read files before editing them.
3. After making code changes, run tests (e.g. "bun test", "npm test") if a test suite exists.
4. Diagnose and retry if a command fails.
5. Stop and clearly explain if you cannot complete the task.
6. Give a concise final answer summarizing what you did and the outcome.`;
}

// ---- Main export ----

export async function runAgent(opts: AgentOptions): Promise<AgentResult> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error(
      "ANTHROPIC_API_KEY environment variable is not set. " +
        "Export it before running: export ANTHROPIC_API_KEY=sk-ant-..."
    );
  }

  // Ask mode is always read-only; task mode honours opts.allowWrite
  const allowWrite = opts.mode === "ask" ? false : opts.allowWrite;
  const tools = buildToolList(allowWrite);
  const systemPrompt = buildSystemPrompt(opts);

  // Build initial user message — for ask mode, inject context file contents if provided
  let initialContent = opts.task;
  if (opts.mode === "ask" && opts.contextFiles && opts.contextFiles.length > 0) {
    const { readFileSync, existsSync } = await import("fs");
    const fileBlocks = opts.contextFiles
      .filter(f => existsSync(f))
      .map(f => {
        try {
          const content = readFileSync(f, "utf-8");
          return `\n\n--- Context: ${f} ---\n${content.slice(0, 8000)}`;
        } catch { return ""; }
      })
      .filter(Boolean);
    if (fileBlocks.length > 0) {
      initialContent = opts.task + fileBlocks.join("");
    }
  }

  const messages: AnthropicMessage[] = [{ role: "user", content: initialContent }];
  const transcriptLines: string[] = [
    opts.mode === "ask" ? `# Question\n${opts.task}\n` : `# Agent Task\n${opts.task}\n`,
  ];

  let steps = 0;
  let conclusion = "";
  let normalEnd = false;

  while (steps < opts.maxSteps) {
    steps++;
    transcriptLines.push(`\n## Step ${steps}`);

    let response: AnthropicResponse;
    try {
      response = await callClaude({ model: opts.model, system: systemPrompt, messages, tools, apiKey });
    } catch (e: any) {
      const msg = `ERROR calling Anthropic API: ${e.message}`;
      transcriptLines.push(msg);
      conclusion = msg;
      return {
        transcript: transcriptLines.join("\n"),
        conclusion,
        steps,
        success: false,
      };
    }

    const assistantText = extractText(response.content);
    const toolCalls = extractToolCalls(response.content);

    if (assistantText) {
      transcriptLines.push(`**Agent:** ${assistantText}`);
    }

    if (response.stop_reason === "end_turn") {
      conclusion = assistantText || "(no conclusion text)";
      normalEnd = true;
      break;
    }

    if (response.stop_reason === "tool_use" && toolCalls.length > 0) {
      // Push the full assistant response (text + tool_use blocks) into history
      messages.push({ role: "assistant", content: response.content });

      const toolResults: ToolResultBlock[] = [];

      for (const call of toolCalls) {
        const inputSummary = JSON.stringify(call.input).slice(0, 120);
        transcriptLines.push(`\n**Tool:** \`${call.name}\`(${inputSummary})`);

        const executor = TOOL_EXECUTORS[call.name];
        let toolOut: string;
        let isError: boolean;

        if (!executor) {
          toolOut = `Unknown tool: ${call.name}`;
          isError = true;
        } else {
          const result = await executor(call.input, {
            cwd: opts.cwd,
            allowWrite: opts.allowWrite,
          });
          toolOut = result.output;
          isError = result.isError;
        }

        // Show a preview in the transcript (not the full output, which may be huge)
        const preview = toolOut.slice(0, 300) + (toolOut.length > 300 ? "\n...(truncated in transcript)" : "");
        transcriptLines.push(`**Result:** ${isError ? "[ERROR] " : ""}${preview}`);

        toolResults.push({
          type: "tool_result",
          tool_use_id: call.id,
          content: toolOut,
          is_error: isError,
        });
      }

      // Push all tool results as a user turn
      messages.push({ role: "user", content: toolResults });
      continue;
    }

    // Unexpected stop_reason (max_tokens, etc.)
    transcriptLines.push(`\nWARN: Unexpected stop_reason="${response.stop_reason}"`);
    conclusion = assistantText || `(stopped: ${response.stop_reason})`;
    break;
  }

  if (steps >= opts.maxSteps && !conclusion) {
    conclusion = `Agent reached max_steps (${opts.maxSteps}) without completing the task.`;
    transcriptLines.push(`\n${conclusion}`);
  }

  return {
    transcript: transcriptLines.join("\n"),
    conclusion,
    steps,
    success: normalEnd,
  };
}
