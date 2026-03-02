/**
 * file-context.ts — File neighborhood graph for get_file_context MCP tool.
 *
 * Given a file path, builds:
 *   - symbols defined in the file
 *   - dependencies  (files this file imports)
 *   - dependents    (files that import this file)
 *   - siblings      (files in the same directory)
 *
 * No AI vendor dependencies. Pure SQLite queries + path math.
 */
import { store } from "./store.ts";
import { extname, dirname, join, relative, resolve } from "path";
import { existsSync } from "fs";

// Extensions to try when resolving bare imports (e.g. "./store" → "./store.ts")
const RESOLVE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];

export interface FileSymbol {
  name: string;
  kind: string;
  line: number;
}

export interface DepFile {
  relative_path: string;
  ext: string;
  /** true = imported via relative path and found in the store */
  internal: boolean;
  import_path: string;
}

export interface FileContextResult {
  /** Matched file's relative path within its repo */
  relative_path: string;
  /** File's absolute path */
  full_path: string;
  ext: string;
  lines: number;
  repo_id: number;
  /** Symbols defined in this file (functions, classes, types) — not imports */
  symbols: FileSymbol[];
  /** Files this file imports that are also indexed */
  dependencies: DepFile[];
  /** Files (in the same repo) that import this file */
  dependents: DepFile[];
  /** Other files in the same directory */
  siblings: Array<{ relative_path: string; ext: string }>;
  /** Raw import paths that couldn't be resolved to indexed files */
  unresolved_imports: string[];
}

/**
 * Resolve a raw import path to a relative_path string that might exist in the store.
 * Returns null if the import is external (npm package / built-in).
 */
function resolveImportToRelative(
  importPath: string,
  importerRelDir: string,
  repoRoot: string
): string | null {
  // External packages: bare identifiers without ./ or ../
  if (!importPath.startsWith(".")) return null;

  // Resolve the import relative to the importer's directory
  const absDir = resolve(repoRoot, importerRelDir);
  const absTarget = resolve(absDir, importPath);

  // Try the path as-is, then with each extension
  const candidates = [absTarget, ...RESOLVE_EXTS.map(e => absTarget + e)];

  for (const c of candidates) {
    if (existsSync(c)) {
      return relative(repoRoot, c).replace(/\\/g, "/");
    }
  }

  // Fall back: strip extension from importPath and return relative path
  // (file may not be on disk if we're operating purely from the store)
  const storeRel = relative(repoRoot, absTarget).replace(/\\/g, "/");
  return storeRel;
}

/**
 * Generate candidate import name strings that other files might use to reference
 * the target file. Used to find dependents.
 *
 * e.g. target "src/store.ts" → ["./store", "../store", "store", "./store.ts", ...]
 * We can't enumerate every possible relative path, so we use the basename and
 * the relative-path-without-extension as fuzzy patterns.
 */
function dependentPatterns(relativePath: string): string[] {
  const withoutExt = relativePath.replace(/\.[^/.]+$/, "");
  const base = withoutExt.split("/").pop() ?? withoutExt;
  const patterns = new Set<string>([
    `./${base}`,
    `../${base}`,
    `./${relativePath}`,
    withoutExt,
    base,
  ]);
  // Also add with extension
  patterns.add(`./${relativePath}`);
  return [...patterns];
}

/**
 * Build the full file context for a given path query.
 *
 * @param pathQuery  Absolute or relative path to the file
 * @param repoRoot   Optional: known repo root (used for import resolution)
 */
export async function getFileContext(
  pathQuery: string,
  repoRoot?: string
): Promise<FileContextResult | null> {
  const file = store.getFileByPath(pathQuery);
  if (!file) return null;

  // All symbols for the file
  const allSymbols = store.getFileSymbols(file.id);
  const ownSymbols = allSymbols.filter(s => s.kind !== "import" && s.kind !== "export");
  const importSymbols = allSymbols.filter(s => s.kind === "import");

  // Determine repo root — prefer provided, fall back to stored path minus relative_path
  const effectiveRoot = repoRoot ?? file.full_path.slice(
    0,
    file.full_path.length - file.relative_path.length - 1
  );

  // ── Dependencies (files this file imports) ───────────────────────────────
  const dependencies: DepFile[] = [];
  const unresolved: string[] = [];

  for (const imp of importSymbols) {
    const importPath = imp.name;
    if (!importPath.startsWith(".")) {
      // External — skip
      continue;
    }

    const importerRelDir = dirname(file.relative_path);
    const resolved = resolveImportToRelative(importPath, importerRelDir, effectiveRoot);

    if (resolved) {
      const depFile = store.getFileByPath(resolved) ??
        store.getFileByPath(join(effectiveRoot, resolved));

      if (depFile) {
        dependencies.push({
          relative_path: depFile.relative_path,
          ext: depFile.ext,
          internal: true,
          import_path: importPath,
        });
      } else {
        unresolved.push(importPath);
      }
    } else {
      unresolved.push(importPath);
    }
  }

  // ── Dependents (files that import this file) ─────────────────────────────
  const patterns = dependentPatterns(file.relative_path);
  const importingRows = store.getImportingFiles(file.repo_id, patterns);

  const dependents: DepFile[] = importingRows
    .filter(r => r.file_id !== file.id)
    .map(r => ({
      relative_path: r.relative_path,
      ext: extname(r.relative_path),
      internal: true,
      import_path: r.import_name,
    }));

  // ── Siblings ─────────────────────────────────────────────────────────────
  const dir = dirname(file.relative_path);
  const dirPrefix = dir === "." ? "" : dir;
  const siblings = store.getSiblingFiles(file.repo_id, dirPrefix, file.id);

  return {
    relative_path: file.relative_path,
    full_path: file.full_path,
    ext: file.ext,
    lines: file.lines,
    repo_id: file.repo_id,
    symbols: ownSymbols,
    dependencies,
    dependents,
    siblings,
    unresolved_imports: [...new Set(unresolved)],
  };
}

/** Format a FileContextResult as a human-readable string for CLI / MCP output. */
export function formatFileContext(ctx: FileContextResult): string {
  const lines: string[] = [
    `File: ${ctx.relative_path}  (${ctx.ext}, ${ctx.lines} lines)`,
    "",
  ];

  // Symbols
  if (ctx.symbols.length > 0) {
    const grouped: Record<string, FileSymbol[]> = {};
    for (const s of ctx.symbols) {
      (grouped[s.kind] ??= []).push(s);
    }
    lines.push(`Symbols (${ctx.symbols.length}):`);
    for (const [kind, syms] of Object.entries(grouped)) {
      lines.push(`  ${kind}: ${syms.map(s => s.name).join(", ")}`);
    }
    lines.push("");
  }

  // Dependencies
  if (ctx.dependencies.length > 0) {
    lines.push(`Dependencies — files this imports (${ctx.dependencies.length}):`);
    for (const d of ctx.dependencies) {
      lines.push(`  → ${d.relative_path}  (via "${d.import_path}")`);
    }
  }
  if (ctx.unresolved_imports.length > 0) {
    lines.push(`  (external/unresolved: ${ctx.unresolved_imports.join(", ")})`);
  }
  lines.push("");

  // Dependents
  if (ctx.dependents.length > 0) {
    lines.push(`Dependents — files that import this (${ctx.dependents.length}):`);
    for (const d of ctx.dependents) {
      lines.push(`  ← ${d.relative_path}`);
    }
    lines.push("");
  }

  // Siblings
  if (ctx.siblings.length > 0) {
    lines.push(`Siblings in ${ctx.relative_path.split("/").slice(0, -1).join("/") || "."} (${ctx.siblings.length}):`);
    for (const s of ctx.siblings) {
      lines.push(`  • ${s.relative_path}`);
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}
