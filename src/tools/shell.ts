/**
 * shell.ts — shell_exec tool
 * Runs a shell command in the agent's working directory.
 * Uses Bun.spawn with output capture, timeout, and a safety blocklist.
 */
import type { ToolContext, ToolOutput } from "./index.ts";

export const TOOL_DEF = {
  name: "shell_exec",
  description:
    "Execute a shell command in the agent's working directory and return stdout+stderr. Commands are killed after timeout. Use this to run tests, build projects, list files, or inspect the environment.",
  input_schema: {
    type: "object" as const,
    properties: {
      command: {
        type: "string",
        description: "The shell command to execute",
      },
      timeout_ms: {
        type: "number",
        description: "Timeout in milliseconds (default 30000, max 120000)",
      },
    },
    required: ["command"],
  },
};

// Patterns that are never allowed to run
const BLOCKED: RegExp[] = [
  /rm\s+-rf\s+\/(?!\s)/,            // rm -rf / (root wipe)
  /rm\s+(-\w+\s+)*[~$]?(HOME|~)/,  // rm -rf ~ or $HOME
  /rm\s+-rf\s+\./,                  // rm -rf . (cwd wipe)
  /format\s+[a-z]:/i,              // Windows format drive
  /del\s+\/[fsq]+\s+[a-z]:\\/i,   // Windows del /f /s /q C:\
  /\bmkfs\b/,                       // Linux format
  /\b(shutdown|reboot|halt|poweroff)\b/,
  /curl[^|]*\|\s*(ba)?sh/,          // curl | sh
  /wget[^|]*\|\s*(ba)?sh/,          // wget | sh
  /:\(\)\s*\{.*\|.*&.*\}/,          // fork bomb
];

function isBlocklisted(cmd: string): boolean {
  return BLOCKED.some((r) => r.test(cmd));
}

export async function execute(
  input: { command: string; timeout_ms?: number },
  ctx: ToolContext
): Promise<ToolOutput> {
  if (isBlocklisted(input.command)) {
    return { output: "ERROR: Command blocked by safety policy.", isError: true };
  }

  const timeout = Math.min(input.timeout_ms ?? 30_000, 120_000);

  // Windows uses cmd /c, Unix uses bash -c
  const shellArgv =
    process.platform === "win32"
      ? ["cmd", "/c", input.command]
      : ["bash", "-c", input.command];

  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(shellArgv, {
      cwd: ctx.cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, TERM: "dumb" },
    });
  } catch (e: any) {
    return { output: `ERROR: Failed to spawn process: ${e.message}`, isError: true };
  }

  const collectOutput = async () => {
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;
    return { stdout, stderr, code: proc.exitCode };
  };

  const timeoutPromise = new Promise<never>((_, reject) =>
    setTimeout(() => {
      proc.kill();
      reject(new Error(`Command timed out after ${timeout}ms`));
    }, timeout)
  );

  try {
    const { stdout, stderr, code } = await Promise.race([collectOutput(), timeoutPromise]);
    const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
    // Cap output to avoid blowing up the context window
    const capped = combined.length > 8_000 ? combined.slice(0, 8_000) + "\n...[output truncated]" : combined;
    return {
      output: `exit=${code ?? "?"}\n${capped || "(no output)"}`,
      isError: (code ?? 1) !== 0,
    };
  } catch (e: any) {
    return { output: `ERROR: ${e.message}`, isError: true };
  }
}
