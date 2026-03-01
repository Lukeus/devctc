/**
 * watcher.ts — File-change watcher for incremental reindexing
 * Uses Bun's built-in fs.watch (no extra deps).
 * Debounces rapid saves (500ms quiet period) into single reindex pass.
 */
import { watch } from "fs";
import { existsSync } from "fs";
import { relative, extname } from "path";
import { indexRepo, reindexFile, SKIP_DIRS, TEXT_EXTENSIONS } from "./indexer.ts";
import { store } from "./store.ts";

const DEBOUNCE_MS = 500;

interface WatchOptions {
  quiet: boolean;
}

function log(quiet: boolean, msg: string) {
  if (!quiet) console.log(msg);
}

/**
 * Returns true if any path segment matches SKIP_DIRS or starts with "."
 * (mirrors shouldSkip logic from indexer without gitignore patterns).
 */
function isIgnoredPath(relativePath: string): boolean {
  const parts = relativePath.replace(/\\/g, "/").split("/");
  for (const part of parts) {
    if (SKIP_DIRS.has(part)) return true;
    if (part.startsWith(".") && part !== ".env") return true;
  }
  return false;
}

export async function watchRepo(repoPath: string, opts: WatchOptions): Promise<void> {
  // Validate repo is indexed
  const repoId = store.getRepoId(repoPath);
  if (repoId === null) {
    console.log(`\n📂 Repo not yet indexed — running initial index of ${repoPath}...`);
    const result = await indexRepo(repoPath);
    console.log(`   Indexed ${result.filesIndexed} files, ${result.symbolsExtracted} symbols\n`);
  }

  log(opts.quiet, `\n👁️  Watching: ${repoPath}`);
  log(opts.quiet, "   (Press Ctrl+C to stop)\n");

  // Map of relativePath → debounce timer
  const pending = new Map<string, ReturnType<typeof setTimeout>>();

  const watcher = watch(repoPath, { recursive: true }, (event, filename) => {
    if (!filename) return;

    const relativePath = relative(repoPath, filename).replace(/\\/g, "/");

    // Skip ignored directories/files early
    if (isIgnoredPath(relativePath)) return;

    // Skip extensions we don't index
    const ext = extname(filename).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) return;

    // Debounce: reset timer on each event for this file
    const existing = pending.get(relativePath);
    if (existing) clearTimeout(existing);

    pending.set(
      relativePath,
      setTimeout(async () => {
        pending.delete(relativePath);

        const fullPath = `${repoPath}/${relativePath}`;

        if (!existsSync(fullPath)) {
          // File deleted — remove from store
          const rid = store.getRepoId(repoPath);
          if (rid !== null) {
            store.deleteFile(rid, relativePath);
            store.updateRepoFileCount(rid, store.countFiles(rid));
            log(opts.quiet, `   ✂️  Removed: ${relativePath}`);
          }
          return;
        }

        // File created or modified — reindex
        const indexed = await reindexFile(repoPath, fullPath);
        if (indexed) {
          log(opts.quiet, `   ✅ Indexed: ${relativePath}`);
        }
      }, DEBOUNCE_MS)
    );
  });

  // Keep process alive until SIGINT
  await new Promise<void>((resolve) => {
    process.on("SIGINT", () => {
      watcher.close();
      log(opts.quiet, "\n🛑 Watcher stopped.\n");
      resolve();
    });
  });
}
