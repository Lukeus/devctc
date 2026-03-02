/**
 * providers/types.ts — Shared types for the AI provider abstraction layer.
 *
 * The agent loop always works in "Anthropic-native" format internally
 * (tool_use / tool_result content blocks, stop_reason strings). Each provider
 * implementation is responsible for translating to/from its own wire format.
 */

// ---- Config ----

export type ProviderName = "anthropic" | "azure-openai" | "github-copilot";

export interface ProviderConfig {
  /** Which backend to use. Default: "anthropic". */
  provider: ProviderName;
  /** API key — Anthropic key, Azure key, or unused for Copilot (uses gh token). */
  apiKey?: string;
  /** Model name. For Azure this is informational; deployment drives the model used. */
  model?: string;
  // Azure-specific
  /** Azure OpenAI resource name, e.g. "my-resource" → my-resource.openai.azure.com */
  endpoint?: string;
  /** Azure deployment name (e.g. "gpt-4o"). Separate from model name. */
  deployment?: string;
  /** Azure API version. Default: "2024-02-15-preview" */
  apiVersion?: string;
}

// ---- Anthropic-format types (used internally throughout agent.ts) ----

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error: boolean;
}

export type ContentBlock = TextBlock | ToolUseBlock;

export interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | Array<ContentBlock | ToolResultBlock>;
}

/** Normalized response — always Anthropic-shaped regardless of provider. */
export interface ProviderResponse {
  stop_reason: "end_turn" | "tool_use" | "max_tokens";
  content: ContentBlock[];
}

// ---- Provider interface ----

export interface ChatProvider {
  /**
   * Make one chat completion turn.
   *
   * Inputs are always in Anthropic format. The provider translates internally
   * and returns a normalized ProviderResponse.
   */
  complete(params: {
    model: string;
    system: string;
    messages: AnthropicMessage[];
    tools: AnthropicToolDef[];
  }): Promise<ProviderResponse>;
}

/** Anthropic-format tool definition as sent by buildToolList(). */
export interface AnthropicToolDef {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}
