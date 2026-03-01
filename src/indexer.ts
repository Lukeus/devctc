/**
 * indexer.ts — File walker + regex-based symbol extractor
 * No AI vendor dependencies. No native bindings.
 * Skips node_modules, .git, dist, build, and .gitignore patterns.
 */
import { readdirSync, statSync, readFileSync, existsSync } from "fs";
import { join, relative, extname, basename } from "path";
import { store } from "./store.ts";

// Dotfile directories that should still be indexed (override the "skip dots" rule)
export const ALWAYS_INDEX_DIRS = new Set([
  ".specify",  // spec-kit spec/plan/tasks files live here
]);

// Directories always skipped (ISC-C6)
export const SKIP_DIRS = new Set([
  "node_modules", ".git", ".svn", "dist", "build", "out", ".next",
  ".nuxt", ".cache", "__pycache__", ".pytest_cache", "vendor",
  "coverage", ".nyc_output", ".turbo", ".vercel", ".netlify",
  "target", "bin", "obj", ".venv", "venv", "env",
]);

// Extensions worth indexing for symbols
export const SYMBOL_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".go", ".rs", ".java", ".cs", ".rb", ".php",
  ".swift", ".kt", ".scala",
]);

// All text extensions worth storing as files
export const TEXT_EXTENSIONS = new Set([
  ...SYMBOL_EXTENSIONS,
  ".json", ".yaml", ".yml", ".toml", ".xml", ".html", ".css",
  ".scss", ".sass", ".less", ".md", ".mdx", ".txt", ".env",
  ".sh", ".bash", ".zsh", ".ps1", ".sql", ".graphql", ".gql",
  ".prisma", ".proto", ".tf", ".hcl",
]);

interface Symbol {
  name: string;
  kind: string;
  line: number;
}

interface IndexResult {
  filesIndexed: number;
  symbolsExtracted: number;
  skipped: number;
}

function loadGitignorePatterns(repoPath: string): RegExp[] {
  const gitignorePath = join(repoPath, ".gitignore");
  if (!existsSync(gitignorePath)) return [];

  return readFileSync(gitignorePath, "utf-8")
    .split("\n")
    .map(line => line.trim())
    .filter(line => line && !line.startsWith("#") && !line.startsWith("!"))
    .map(pattern => {
      // Strip trailing slash (directory-only marker — treat same as file)
      const stripped = pattern.replace(/\/$/, "");
      // Convert gitignore glob to regex.
      // /**/ between segments = zero-or-more directory levels.
      // Use NUL placeholder so * replacement doesn't corrupt ** expansions.
      const escaped = stripped
        .replace(/\./g, "\\.")
        .replace(/\/\*\*\//g, "/\x00")  // /**/ → placeholder (absorbs trailing slash)
        .replace(/\*\*/g, "\x01")        // standalone ** → placeholder
        .replace(/\*/g, "[^/]*")         // * → single-segment wildcard
        .replace(/\?/g, "[^/]")
        .replace(/\x00/g, "(?:.*/)?")   // restore /**/: optional deep path prefix
        .replace(/\x01/g, ".*");         // restore standalone **: deep wildcard
      return new RegExp("^" + escaped);  // anchor to prevent substring matches
    });
}

function shouldSkip(name: string, gitignorePatterns: RegExp[]): boolean {
  if (SKIP_DIRS.has(name)) return true;
  if (name.startsWith(".") && name !== ".env" && !ALWAYS_INDEX_DIRS.has(name)) return true;
  return gitignorePatterns.some(p => p.test(name));
}

function extractSymbols(content: string, ext: string): Symbol[] {
  const symbols: Symbol[] = [];
  const seen = new Set<string>();
  const lines = content.split("\n");

  if ([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].includes(ext)) {
    // TypeScript / JavaScript patterns
    const patterns: Array<{ regex: RegExp; kind: string; group: number }> = [
      // export function foo / async function foo
      { regex: /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/, kind: "function", group: 1 },
      // export const foo = () => / export const foo = function
      { regex: /^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s+)?\(/, kind: "function", group: 1 },
      // export const foo = async () =>
      { regex: /^(?:export\s+)?const\s+(\w+)\s*=\s*async\s+\(/, kind: "function", group: 1 },
      // class Foo
      { regex: /^(?:export\s+)?(?:abstract\s+)?class\s+(\w+)/, kind: "class", group: 1 },
      // interface Foo
      { regex: /^(?:export\s+)?interface\s+(\w+)/, kind: "interface", group: 1 },
      // type Foo =
      { regex: /^(?:export\s+)?type\s+(\w+)\s*=/, kind: "type", group: 1 },
      // import { foo } from / import foo from
      { regex: /^import\s+(?:\{[^}]+\}|\w+|\*\s+as\s+\w+)\s+from\s+['"]([^'"]+)['"]/, kind: "import", group: 1 },
      // export { foo } / export default
      { regex: /^export\s+(?:default\s+)?(?:class|function|const|let|var)\s+(\w+)/, kind: "export", group: 1 },
    ];

    for (let lineNum = 0; lineNum < lines.length; lineNum++) {
      const line = lines[lineNum];
      for (const { regex, kind, group } of patterns) {
        const match = line.match(regex);
        if (match?.[group] && match[group].length > 1) {
          const name = match[group];
          const key = `${kind}:${name}`;
          if (!seen.has(key)) {
            seen.add(key);
            symbols.push({ name, kind, line: lineNum + 1 });
          }
        }
      }
    }
  } else if (ext === ".py") {
    for (let i = 0; i < lines.length; i++) {
      const fnMatch = lines[i].match(/^(?:async\s+)?def\s+(\w+)/);
      if (fnMatch) symbols.push({ name: fnMatch[1], kind: "function", line: i + 1 });
      const classMatch = lines[i].match(/^class\s+(\w+)/);
      if (classMatch) symbols.push({ name: classMatch[1], kind: "class", line: i + 1 });
      const importMatch = lines[i].match(/^(?:from\s+(\S+)\s+)?import\s+(\S+)/);
      if (importMatch) {
        const name = importMatch[1] || importMatch[2];
        symbols.push({ name, kind: "import", line: i + 1 });
      }
    }
  } else if (ext === ".go") {
    for (let i = 0; i < lines.length; i++) {
      const fnMatch = lines[i].match(/^func\s+(?:\(\w+\s+\*?\w+\)\s+)?(\w+)/);
      if (fnMatch) symbols.push({ name: fnMatch[1], kind: "function", line: i + 1 });
      const typeMatch = lines[i].match(/^type\s+(\w+)\s+(?:struct|interface)/);
      if (typeMatch) symbols.push({ name: typeMatch[1], kind: "class", line: i + 1 });
    }
  } else if (ext === ".rs") {
    for (let i = 0; i < lines.length; i++) {
      const fnMatch = lines[i].match(/^(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/);
      if (fnMatch) symbols.push({ name: fnMatch[1], kind: "function", line: i + 1 });
      const structMatch = lines[i].match(/^(?:pub\s+)?struct\s+(\w+)/);
      if (structMatch) symbols.push({ name: structMatch[1], kind: "class", line: i + 1 });
    }
  }

  return symbols.slice(0, 200); // cap per file
}

function walkDir(
  dirPath: string,
  repoId: number,
  repoRoot: string,
  gitignorePatterns: RegExp[],
  result: IndexResult
) {
  let entries: string[];
  try {
    entries = readdirSync(dirPath);
  } catch {
    return;
  }

  for (const entry of entries) {
    if (shouldSkip(entry, gitignorePatterns)) continue;

    const fullPath = join(dirPath, entry);
    let stat;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }

    if (stat.isDirectory()) {
      walkDir(fullPath, repoId, repoRoot, gitignorePatterns, result);
    } else if (stat.isFile()) {
      const ext = extname(entry).toLowerCase();
      if (!TEXT_EXTENSIONS.has(ext)) {
        result.skipped++;
        continue;
      }

      const relativePath = relative(repoRoot, fullPath).replace(/\\/g, "/");

      let content = "";
      let lines = 0;
      try {
        content = readFileSync(fullPath, "utf-8");
        lines = content.split("\n").length;
      } catch {
        // Binary or unreadable — still index the path
      }

      const fileId = store.insertFile(repoId, fullPath, relativePath, ext, stat.size, lines);
      result.filesIndexed++;

      if (SYMBOL_EXTENSIONS.has(ext) && content) {
        const symbols = extractSymbols(content, ext);
        if (symbols.length > 0) {
          store.insertSymbols(fileId, repoId, symbols);
          result.symbolsExtracted += symbols.length;
        }
      }
    }
  }
}

export async function indexRepo(repoPath: string): Promise<IndexResult> {
  const name = basename(repoPath);
  const repoId = store.upsertRepo(repoPath, name);
  const gitignorePatterns = loadGitignorePatterns(repoPath);
  const result: IndexResult = { filesIndexed: 0, symbolsExtracted: 0, skipped: 0 };

  walkDir(repoPath, repoId, repoPath, gitignorePatterns, result);
  store.updateRepoFileCount(repoId, result.filesIndexed);

  return result;
}

/**
 * Reindex a single file within an already-indexed repo.
 * Returns true if the file was indexed, false if skipped or repo unknown.
 */
export async function reindexFile(repoRoot: string, fullPath: string): Promise<boolean> {
  const repoId = store.getRepoId(repoRoot);
  if (repoId === null) return false;

  const ext = extname(fullPath).toLowerCase();
  if (!TEXT_EXTENSIONS.has(ext)) return false;

  const relativePath = relative(repoRoot, fullPath).replace(/\\/g, "/");

  let content = "";
  let lines = 0;
  let size = 0;
  try {
    const stat = statSync(fullPath);
    size = stat.size;
    content = readFileSync(fullPath, "utf-8");
    lines = content.split("\n").length;
  } catch {
    return false;
  }

  const fileId = store.insertFile(repoId, fullPath, relativePath, ext, size, lines);

  if (SYMBOL_EXTENSIONS.has(ext) && content) {
    const symbols = extractSymbols(content, ext);
    if (symbols.length > 0) store.insertSymbols(fileId, repoId, symbols);
  }

  store.updateRepoFileCount(repoId, store.countFiles(repoId));
  return true;
}
