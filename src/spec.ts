/**
 * spec.ts — spec-kit integration for devctx
 * Wraps the `specify-cli` Python tool (github.com/github/spec-kit).
 * Delegates all generation to specify-cli; devctx handles indexing + MCP exposure.
 *
 * Install spec-kit:
 *   uv tool install specify-cli --from git+https://github.com/github/spec-kit.git
 */
import { existsSync, readdirSync } from "fs";
import { join, resolve } from "path";

const INSTALL_MSG = `
spec-kit is not installed. Install it with:

  uv tool install specify-cli --from git+https://github.com/github/spec-kit.git

You'll also need 'uv' if you don't have it:
  curl -LsSf https://astral.sh/uv/install.sh | sh
`.trim();

/** Check that specify-cli is on PATH. Returns false and prints instructions if not. */
export async function checkSpecify(): Promise<boolean> {
  const proc = Bun.spawn(["specify", "--version"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    console.error("\n❌ " + INSTALL_MSG + "\n");
    return false;
  }
  return true;
}

/**
 * Run a specify-cli command, streaming output to the terminal.
 * Returns the exit code.
 */
export async function runSpecify(specArgs: string[], cwd?: string): Promise<number> {
  const proc = Bun.spawn(["specify", ...specArgs], {
    cwd: cwd ?? process.cwd(),
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
  });
  return proc.exited;
}

/** Return all feature directories found in .specify/specs/ */
export function listSpecFeatures(repoRoot: string): string[] {
  const specsDir = join(repoRoot, ".specify", "specs");
  if (!existsSync(specsDir)) return [];
  return readdirSync(specsDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);
}

/** Read a specific spec file for a feature. Returns null if it doesn't exist. */
export function readSpecFile(
  repoRoot: string,
  feature: string,
  filename: "spec.md" | "plan.md" | "tasks.md" | "constitution.md"
): string | null {
  const base = filename === "constitution.md"
    ? join(repoRoot, ".specify", "memory", filename)
    : join(repoRoot, ".specify", "specs", feature, filename);

  if (!existsSync(base)) return null;
  return Bun.file(base).text() as unknown as string;
}

/** Synchronously read a spec file (for MCP tool handlers). */
export function readSpecFileSync(
  repoRoot: string,
  feature: string,
  filename: "spec.md" | "plan.md" | "tasks.md" | "constitution.md"
): string | null {
  const { readFileSync } = require("fs");
  const base = filename === "constitution.md"
    ? join(repoRoot, ".specify", "memory", filename)
    : join(repoRoot, ".specify", "specs", feature, filename);

  if (!existsSync(base)) return null;
  try {
    return readFileSync(base, "utf-8");
  } catch {
    return null;
  }
}

// ─── Subcommand handlers ───────────────────────────────────────────────────

export async function specInit(repoRoot: string): Promise<void> {
  if (!await checkSpecify()) { process.exit(1); }
  console.log(`\n📋 Initializing spec-kit in: ${repoRoot}\n`);
  const code = await runSpecify(["init", ".", "--ai", "claude", "--here"], repoRoot);
  if (code === 0) {
    console.log("\n✅ spec-kit initialized. Start with:\n   dx spec feature <feature-name>\n");
  }
}

export async function specFeature(repoRoot: string, name: string): Promise<void> {
  if (!await checkSpecify()) { process.exit(1); }
  if (!name) {
    console.error("Usage: dx spec feature <feature-name>");
    process.exit(1);
  }
  console.log(`\n📝 Creating spec for feature: ${name}\n`);
  console.log("   Claude Code will guide you through specifying requirements.\n");
  console.log("   When prompted, describe WHAT you want to build (not how).\n");
  // specify init creates the branch and scaffolding for a new feature
  await runSpecify(["init", name, "--here"], repoRoot);
}

export async function specPlan(repoRoot: string, name: string): Promise<void> {
  if (!await checkSpecify()) { process.exit(1); }
  if (!name) {
    console.error("Usage: dx spec plan <feature-name>");
    process.exit(1);
  }
  // The SPECIFY_FEATURE env var tells specify which feature to target
  process.env.SPECIFY_FEATURE = name;
  console.log(`\n📐 Planning feature: ${name}\n`);
  console.log("   This generates plan.md, data-model.md, and API contracts.\n");
  await runSpecify(["plan"], repoRoot);
}

export async function specTasks(repoRoot: string, name: string): Promise<void> {
  if (!await checkSpecify()) { process.exit(1); }
  if (!name) {
    console.error("Usage: dx spec tasks <feature-name>");
    process.exit(1);
  }
  process.env.SPECIFY_FEATURE = name;
  console.log(`\n✅ Generating tasks for: ${name}\n`);
  await runSpecify(["tasks"], repoRoot);
}

export async function specImplement(repoRoot: string, name: string): Promise<void> {
  if (!await checkSpecify()) { process.exit(1); }
  if (!name) {
    console.error("Usage: dx spec implement <feature-name>");
    process.exit(1);
  }
  process.env.SPECIFY_FEATURE = name;
  console.log(`\n🔨 Implementing: ${name}\n`);
  console.log("   Uses spec.md + plan.md + tasks.md to guide implementation.\n");
  await runSpecify(["implement"], repoRoot);
}

export async function specRoadmap(repoRoot: string, appName: string): Promise<void> {
  if (!await checkSpecify()) { process.exit(1); }
  if (!appName) {
    console.error("Usage: dx spec roadmap <app-name>");
    process.exit(1);
  }
  // Roadmap = constitution (principles) + high-level spec for the whole product
  console.log(`\n🗺️  Starting roadmap planning for: ${appName}\n`);
  console.log("   Step 1: Establishing project constitution (principles + constraints)");
  console.log("   Step 2: High-level product spec");
  console.log("   Step 3: Architectural plan\n");
  process.env.SPECIFY_FEATURE = `roadmap-${appName}`;
  await runSpecify(["init", `roadmap-${appName}`, "--here", "--no-git"], repoRoot);
}

export async function specStatus(repoRoot: string): Promise<void> {
  const features = listSpecFeatures(repoRoot);
  if (features.length === 0) {
    console.log("\n📭 No spec features found in .specify/specs/");
    console.log("   Run: dx spec init && dx spec feature <name>\n");
    return;
  }
  console.log(`\n📋 Spec features in ${repoRoot}:\n`);
  for (const f of features) {
    const hasSpec = existsSync(join(repoRoot, ".specify", "specs", f, "spec.md"));
    const hasPlan = existsSync(join(repoRoot, ".specify", "specs", f, "plan.md"));
    const hasTasks = existsSync(join(repoRoot, ".specify", "specs", f, "tasks.md"));
    const stages = [
      hasSpec ? "✅ spec" : "⬜ spec",
      hasPlan ? "✅ plan" : "⬜ plan",
      hasTasks ? "✅ tasks" : "⬜ tasks",
    ].join("  ");
    console.log(`  📁 ${f}`);
    console.log(`     ${stages}`);
    console.log();
  }
}
