/**
 * web.ts — web_fetch tool
 * Fetches a URL and returns its text content (HTML stripped).
 * Uses Bun's built-in fetch — no extra dependencies.
 */
import type { ToolContext, ToolOutput } from "./index.ts";

export const TOOL_DEF = {
  name: "web_fetch",
  description:
    "Fetch a URL and return its text content. HTML tags are stripped. Use for reading documentation, API specs, or any public web page.",
  input_schema: {
    type: "object" as const,
    properties: {
      url: {
        type: "string",
        description: "The URL to fetch (must include http:// or https://)",
      },
    },
    required: ["url"],
  },
};

function stripHtml(html: string): string {
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\s{3,}/g, "\n\n")
    .trim();
}

export async function execute(
  input: { url: string },
  _ctx: ToolContext
): Promise<ToolOutput> {
  if (!/^https?:\/\//i.test(input.url)) {
    return {
      output: `ERROR: Invalid URL "${input.url}". Must start with http:// or https://`,
      isError: true,
    };
  }

  let resp: Response;
  try {
    resp = await fetch(input.url, {
      headers: { "User-Agent": "devctx-agent/0.1" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e: any) {
    return { output: `ERROR: Fetch failed: ${e.message}`, isError: true };
  }

  if (!resp.ok) {
    return {
      output: `ERROR: HTTP ${resp.status} ${resp.statusText} from ${input.url}`,
      isError: true,
    };
  }

  const contentType = resp.headers.get("content-type") ?? "";
  let text: string;
  try {
    text = await resp.text();
  } catch (e: any) {
    return { output: `ERROR: Could not read response body: ${e.message}`, isError: true };
  }

  const isHtml = contentType.includes("html");
  const processed = isHtml ? stripHtml(text) : text;

  // Cap output
  const capped =
    processed.length > 8_000
      ? processed.slice(0, 8_000) + "\n...[content truncated]"
      : processed;

  return { output: `[${input.url}]\n\n${capped}`, isError: false };
}
