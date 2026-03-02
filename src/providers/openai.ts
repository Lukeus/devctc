/**
 * providers/openai.ts — OpenAI-compatible provider.
 *
 * Handles two backends that share the OpenAI Chat Completions API format:
 *   - Azure OpenAI  (provider: "azure-openai")
 *   - GitHub Copilot (provider: "github-copilot")
 *
 * Translates Anthropic-format messages + tools → OpenAI wire format,
 * then maps the OpenAI response back to the normalized ProviderResponse.
 */
import type {
  AnthropicMessage,
  AnthropicToolDef,
  ChatProvider,
  ContentBlock,
  ProviderConfig,
  ProviderResponse,
  TextBlock,
  ToolUseBlock,
} from "./types.ts";

// ---- OpenAI wire types (minimal) ----

interface OAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: OAIToolCall[];
  tool_call_id?: string;
}

interface OAIToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface OAIResponse {
  choices: Array<{
    finish_reason: "stop" | "tool_calls" | "length" | string;
    message: {
      role: "assistant";
      content: string | null;
      tool_calls?: OAIToolCall[];
    };
  }>;
}

// ---- Translation helpers ----

/** Anthropic tool def → OpenAI tool def */
function translateToolDef(def: AnthropicToolDef) {
  return {
    type: "function" as const,
    function: {
      name: def.name,
      description: def.description,
      parameters: def.input_schema,
    },
  };
}

/**
 * Anthropic message array → OpenAI message array.
 *
 * Key differences:
 *  - Anthropic: tool results are a user turn with content blocks of type "tool_result"
 *  - OpenAI:    tool results are individual messages with role "tool" and tool_call_id
 *  - Anthropic: assistant uses tool_use blocks in content array
 *  - OpenAI:    assistant uses tool_calls top-level field
 */
function translateMessages(
  system: string,
  messages: AnthropicMessage[]
): OAIMessage[] {
  const out: OAIMessage[] = [{ role: "system", content: system }];

  for (const msg of messages) {
    if (typeof msg.content === "string") {
      out.push({ role: msg.role as "user" | "assistant", content: msg.content });
      continue;
    }

    if (msg.role === "assistant") {
      // Split: text goes into content, tool_use blocks become tool_calls
      let textContent: string | null = null;
      const toolCalls: OAIToolCall[] = [];

      for (const block of msg.content) {
        if (block.type === "text") {
          textContent = (textContent ?? "") + block.text;
        } else if (block.type === "tool_use") {
          toolCalls.push({
            id: block.id,
            type: "function",
            function: {
              name: block.name,
              arguments: JSON.stringify(block.input),
            },
          });
        }
      }

      const oaiMsg: OAIMessage = { role: "assistant", content: textContent };
      if (toolCalls.length > 0) oaiMsg.tool_calls = toolCalls;
      out.push(oaiMsg);
      continue;
    }

    if (msg.role === "user") {
      // Could be plain text or tool_result blocks
      const toolResults = (msg.content as Array<{ type: string; [k: string]: unknown }>).filter(
        (b) => b.type === "tool_result"
      );
      const textBlocks = (msg.content as Array<{ type: string; [k: string]: unknown }>).filter(
        (b) => b.type === "text"
      );

      if (toolResults.length > 0) {
        // Each tool result becomes its own "tool" role message
        for (const r of toolResults as Array<{
          type: string;
          tool_use_id: string;
          content: string;
          is_error: boolean;
        }>) {
          out.push({
            role: "tool",
            tool_call_id: r.tool_use_id,
            content: r.is_error ? `ERROR: ${r.content}` : r.content,
          });
        }
      }

      if (textBlocks.length > 0) {
        const combined = textBlocks.map((b: any) => b.text).join("\n");
        out.push({ role: "user", content: combined });
      }
    }
  }

  return out;
}

/** OpenAI response → normalized ProviderResponse (Anthropic-shaped) */
function translateResponse(raw: OAIResponse): ProviderResponse {
  const choice = raw.choices[0];
  const msg = choice.message;
  const content: ContentBlock[] = [];

  if (msg.content) {
    content.push({ type: "text", text: msg.content } as TextBlock);
  }

  for (const tc of msg.tool_calls ?? []) {
    let input: Record<string, unknown> = {};
    try {
      input = JSON.parse(tc.function.arguments);
    } catch {
      input = { _raw: tc.function.arguments };
    }
    content.push({
      type: "tool_use",
      id: tc.id,
      name: tc.function.name,
      input,
    } as ToolUseBlock);
  }

  let stop_reason: ProviderResponse["stop_reason"];
  switch (choice.finish_reason) {
    case "tool_calls":
      stop_reason = "tool_use";
      break;
    case "length":
      stop_reason = "max_tokens";
      break;
    default:
      stop_reason = "end_turn";
  }

  return { stop_reason, content };
}

// ---- Provider class ----

export class OpenAICompatibleProvider implements ChatProvider {
  private readonly config: ProviderConfig;
  private cachedToken?: string;

  constructor(config: ProviderConfig) {
    this.config = config;
  }

  private async getToken(): Promise<string> {
    if (this.config.provider === "azure-openai") {
      const key = this.config.apiKey ?? process.env.AZURE_OPENAI_KEY;
      if (!key) {
        throw new Error(
          'Azure OpenAI key not found. Set AZURE_OPENAI_KEY or add "apiKey" to ~/.devctx/config.json'
        );
      }
      return key;
    }

    // GitHub Copilot: use GITHUB_TOKEN env var, or run `gh auth token`
    const envToken = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
    if (envToken) return envToken;

    if (this.cachedToken) return this.cachedToken;

    // Try gh CLI
    const proc = Bun.spawn(["gh", "auth", "token"], { stdout: "pipe", stderr: "pipe" });
    const raw = await new Response(proc.stdout).text();
    const token = raw.trim();
    if (!token) {
      throw new Error(
        "GitHub Copilot token not found. Run `gh auth login` or set GITHUB_TOKEN."
      );
    }
    this.cachedToken = token;
    return token;
  }

  private buildUrl(model: string): string {
    if (this.config.provider === "azure-openai") {
      const endpoint =
        this.config.endpoint ?? process.env.AZURE_OPENAI_ENDPOINT;
      const deployment =
        this.config.deployment ?? process.env.AZURE_OPENAI_DEPLOYMENT ?? model;
      const apiVersion =
        this.config.apiVersion ??
        process.env.AZURE_OPENAI_API_VERSION ??
        "2024-02-15-preview";

      if (!endpoint) {
        throw new Error(
          'Azure OpenAI endpoint not found. Set AZURE_OPENAI_ENDPOINT or add "endpoint" to ~/.devctx/config.json'
        );
      }

      // endpoint may be a full URL or just a resource name
      const base = endpoint.startsWith("https://")
        ? endpoint.replace(/\/$/, "")
        : `https://${endpoint}.openai.azure.com`;

      return `${base}/openai/deployments/${deployment}/chat/completions?api-version=${apiVersion}`;
    }

    // GitHub Copilot
    return "https://api.githubcopilot.com/chat/completions";
  }

  async complete(params: {
    model: string;
    system: string;
    messages: AnthropicMessage[];
    tools: AnthropicToolDef[];
  }): Promise<ProviderResponse> {
    const token = await this.getToken();
    const url = this.buildUrl(params.model);

    const body: Record<string, unknown> = {
      model: params.model,
      messages: translateMessages(params.system, params.messages),
      max_tokens: 4096,
    };

    if (params.tools.length > 0) {
      body.tools = params.tools.map(translateToolDef);
      body.tool_choice = "auto";
    }

    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...(this.config.provider === "github-copilot"
          ? {
              "Copilot-Integration-Id": "vscode-chat",
              "Editor-Version": "devctx/0.1.0",
            }
          : {}),
      },
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      // Sanitize: don't include the token in the error
      throw new Error(
        `${this.config.provider === "azure-openai" ? "Azure OpenAI" : "GitHub Copilot"} API error ${resp.status}: ${errText}`
      );
    }

    const raw = (await resp.json()) as OAIResponse;
    return translateResponse(raw);
  }
}
