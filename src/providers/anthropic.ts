/**
 * providers/anthropic.ts — Anthropic API provider.
 *
 * Wraps the original callClaude logic. No translation needed — the agent loop
 * already speaks Anthropic's native format.
 */
import type {
  AnthropicMessage,
  AnthropicToolDef,
  ChatProvider,
  ProviderConfig,
  ProviderResponse,
} from "./types.ts";

export class AnthropicProvider implements ChatProvider {
  private readonly apiKey: string;

  constructor(config: ProviderConfig) {
    const key = config.apiKey ?? process.env.ANTHROPIC_API_KEY;
    if (!key) {
      throw new Error(
        'Anthropic API key not found. Set ANTHROPIC_API_KEY or add "apiKey" to ~/.devctx/config.json'
      );
    }
    this.apiKey = key;
  }

  async complete(params: {
    model: string;
    system: string;
    messages: AnthropicMessage[];
    tools: AnthropicToolDef[];
  }): Promise<ProviderResponse> {
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.apiKey,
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

    // Anthropic response is already in the normalized shape.
    const raw = (await resp.json()) as {
      stop_reason: string;
      content: Array<{ type: string; [k: string]: unknown }>;
    };

    return {
      stop_reason: raw.stop_reason as ProviderResponse["stop_reason"],
      content: raw.content as ProviderResponse["content"],
    };
  }
}
