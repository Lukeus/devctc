/**
 * providers/index.ts — Config loader and provider factory.
 *
 * Config resolution order (later wins):
 *   1. ~/.devctx/config.json  (or DEVCTX_CONFIG path)
 *   2. Environment variables
 *
 * Config file location: ~/.devctx/config.json
 * Example:
 *   { "provider": "azure-openai", "endpoint": "my-resource", "deployment": "gpt-4o", "apiKey": "..." }
 *   { "provider": "github-copilot", "model": "gpt-4o" }
 *   { "provider": "anthropic" }  ← default
 */
import { homedir } from "os";
import { join } from "path";
import { existsSync, readFileSync } from "fs";
import type { ChatProvider, ProviderConfig } from "./types.ts";
import { AnthropicProvider } from "./anthropic.ts";
import { OpenAICompatibleProvider } from "./openai.ts";

export type { ProviderConfig, ChatProvider } from "./types.ts";

const DEFAULT_CONFIG: ProviderConfig = { provider: "anthropic" };

/** Path to the devctx config file. */
export function configPath(): string {
  return process.env.DEVCTX_CONFIG ?? join(homedir(), ".devctx", "config.json");
}

/**
 * Load provider configuration.
 *
 * Merges config file + environment variable overrides.
 * An explicit `overrides` object (e.g. from CLI flags) wins over everything.
 */
export function loadProviderConfig(overrides?: Partial<ProviderConfig>): ProviderConfig {
  // 1. Start with defaults
  let cfg: ProviderConfig = { ...DEFAULT_CONFIG };

  // 2. Merge config file
  const cfgFile = configPath();
  if (existsSync(cfgFile)) {
    try {
      const raw = JSON.parse(readFileSync(cfgFile, "utf-8")) as Partial<ProviderConfig>;
      cfg = { ...cfg, ...raw };
    } catch {
      // Malformed config — ignore, use defaults
    }
  }

  // 3. Env var overrides
  if (process.env.DEVCTX_PROVIDER) {
    cfg.provider = process.env.DEVCTX_PROVIDER as ProviderConfig["provider"];
  }
  if (process.env.DEVCTX_MODEL) cfg.model = process.env.DEVCTX_MODEL;
  if (process.env.ANTHROPIC_API_KEY && cfg.provider === "anthropic") {
    cfg.apiKey = cfg.apiKey ?? process.env.ANTHROPIC_API_KEY;
  }
  if (process.env.AZURE_OPENAI_KEY && cfg.provider === "azure-openai") {
    cfg.apiKey = cfg.apiKey ?? process.env.AZURE_OPENAI_KEY;
  }
  if (process.env.AZURE_OPENAI_ENDPOINT) {
    cfg.endpoint = cfg.endpoint ?? process.env.AZURE_OPENAI_ENDPOINT;
  }
  if (process.env.AZURE_OPENAI_DEPLOYMENT) {
    cfg.deployment = cfg.deployment ?? process.env.AZURE_OPENAI_DEPLOYMENT;
  }
  if (process.env.AZURE_OPENAI_API_VERSION) {
    cfg.apiVersion = cfg.apiVersion ?? process.env.AZURE_OPENAI_API_VERSION;
  }

  // 4. CLI flag overrides (highest priority)
  if (overrides) cfg = { ...cfg, ...overrides };

  return cfg;
}

/** Create a ChatProvider instance from config. */
export function createProvider(config: ProviderConfig): ChatProvider {
  switch (config.provider) {
    case "azure-openai":
    case "github-copilot":
      return new OpenAICompatibleProvider(config);
    case "anthropic":
    default:
      return new AnthropicProvider(config);
  }
}

/** Default model names per provider. */
export function defaultModel(provider: ProviderConfig["provider"]): string {
  switch (provider) {
    case "azure-openai":
    case "github-copilot":
      return "gpt-4o";
    case "anthropic":
    default:
      return "claude-opus-4-6";
  }
}
