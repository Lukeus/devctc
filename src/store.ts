/**
 * store.ts — SQLite knowledge store
 * Persists at ~/.devctx/knowledge.db
 * No AI vendor dependencies.
 */
import { Database } from "bun:sqlite";
import { mkdirSync, existsSync } from "fs";
import { homedir } from "os";
import { join } from "path";

const DEVCTX_DIR = join(homedir(), ".devctx");
const DB_PATH = join(DEVCTX_DIR, "knowledge.db");

export interface RepoRecord {
  id: number;
  path: string;
  name: string;
  indexed_at: string;
  file_count: number;
}

export interface FileRecord {
  id: number;
  repo_id: number;
  path: string;
  relative_path: string;
  extension: string;
  size: number;
  lines: number;
  indexed_at: string;
}

export interface SymbolRecord {
  id: number;
  file_id: number;
  repo_id: number;
  name: string;
  kind: string; // function | class | import | export | variable
  line: number;
}

export interface SearchResult {
  repo: string;
  file: string;
  relative_path: string;
  extension: string;
  lines: number;
  matches: string[];
  score: number;
}

// ── DB crawler types ────────────────────────────────────────────────────────

export interface DbConnectionRecord {
  id: number;
  name: string;
  server: string;
  database_name: string;
  connection_string_masked: string;
  indexed_at: string;
  table_count: number;
}

export interface DbTableRecord {
  id: number;
  conn_id: number;
  schema_name: string;
  table_name: string;
  full_name: string;
  row_count: number;
  column_count: number;
  table_type: string;
  domain: string;
  indexed_at: string;
}

export interface DbColumnRecord {
  id: number;
  table_id: number;
  conn_id: number;
  name: string;
  data_type: string;
  max_length: number;
  precision: number;
  scale: number;
  nullable: number;
  is_identity: number;
  is_primary_key: number;
  ordinal: number;
  default_value: string | null;
  semantics: string; // JSON string[]
}

export interface DbRelationshipRecord {
  id: number;
  conn_id: number;
  fk_schema: string;
  fk_table: string;
  fk_column: string;
  pk_schema: string;
  pk_table: string;
  pk_column: string;
  constraint_name: string | null;
  rel_type: string;
  confidence: number;
  inclusion_ratio: number;
}

export interface DbSearchResult {
  conn_name: string;
  schema_name: string;
  table_name: string;
  full_name: string;
  table_type: string;
  domain: string;
  matched_columns: string[];
  row_count: number;
  score: number;
}

class Store {
  private db: Database;

  constructor() {
    if (!existsSync(DEVCTX_DIR)) {
      mkdirSync(DEVCTX_DIR, { recursive: true });
    }
    this.db = new Database(DB_PATH);
    this.db.exec("PRAGMA journal_mode=WAL");
    this.migrate();
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS repos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        indexed_at TEXT NOT NULL,
        file_count INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        extension TEXT NOT NULL,
        size INTEGER DEFAULT 0,
        lines INTEGER DEFAULT 0,
        indexed_at TEXT NOT NULL,
        UNIQUE(repo_id, relative_path)
      );

      CREATE TABLE IF NOT EXISTS symbols (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        repo_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        line INTEGER DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_symbols_name ON symbols(name);
      CREATE INDEX IF NOT EXISTS idx_files_extension ON files(extension);
      CREATE INDEX IF NOT EXISTS idx_files_repo ON files(repo_id);

      -- ── DB crawler tables ──────────────────────────────────────────────

      CREATE TABLE IF NOT EXISTS db_connections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        server TEXT NOT NULL,
        database_name TEXT NOT NULL,
        connection_string_masked TEXT NOT NULL,
        indexed_at TEXT NOT NULL,
        table_count INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS db_tables (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conn_id INTEGER NOT NULL REFERENCES db_connections(id) ON DELETE CASCADE,
        schema_name TEXT NOT NULL,
        table_name TEXT NOT NULL,
        full_name TEXT NOT NULL,
        row_count INTEGER DEFAULT 0,
        column_count INTEGER DEFAULT 0,
        table_type TEXT DEFAULT 'unknown',
        domain TEXT DEFAULT '',
        indexed_at TEXT NOT NULL,
        UNIQUE(conn_id, schema_name, table_name)
      );

      CREATE TABLE IF NOT EXISTS db_columns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        table_id INTEGER NOT NULL REFERENCES db_tables(id) ON DELETE CASCADE,
        conn_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        data_type TEXT NOT NULL,
        max_length INTEGER DEFAULT -1,
        precision INTEGER DEFAULT 0,
        scale INTEGER DEFAULT 0,
        nullable INTEGER DEFAULT 1,
        is_identity INTEGER DEFAULT 0,
        is_primary_key INTEGER DEFAULT 0,
        ordinal INTEGER DEFAULT 0,
        default_value TEXT,
        semantics TEXT DEFAULT '[]'
      );

      CREATE TABLE IF NOT EXISTS db_relationships (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conn_id INTEGER NOT NULL,
        fk_schema TEXT NOT NULL,
        fk_table TEXT NOT NULL,
        fk_column TEXT NOT NULL,
        pk_schema TEXT NOT NULL,
        pk_table TEXT NOT NULL,
        pk_column TEXT NOT NULL,
        constraint_name TEXT,
        rel_type TEXT NOT NULL,
        confidence REAL DEFAULT 1.0,
        inclusion_ratio REAL DEFAULT 1.0
      );

      CREATE INDEX IF NOT EXISTS idx_db_tables_conn ON db_tables(conn_id);
      CREATE INDEX IF NOT EXISTS idx_db_columns_table ON db_columns(table_id);
      CREATE INDEX IF NOT EXISTS idx_db_columns_name ON db_columns(name);
      CREATE INDEX IF NOT EXISTS idx_db_rels_conn ON db_relationships(conn_id);
    `);
  }

  upsertRepo(repoPath: string, name: string): number {
    const now = new Date().toISOString();
    const existing = this.db.query<{ id: number }, [string]>(
      "SELECT id FROM repos WHERE path = ?"
    ).get(repoPath);

    if (existing) {
      this.db.run("UPDATE repos SET indexed_at = ?, name = ? WHERE id = ?", [
        now, name, existing.id
      ]);
      // Delete old files (will cascade to symbols)
      this.db.run("DELETE FROM files WHERE repo_id = ?", [existing.id]);
      return existing.id;
    }

    this.db.run(
      "INSERT INTO repos (path, name, indexed_at, file_count) VALUES (?, ?, ?, 0)",
      [repoPath, name, now]
    );
    return this.db.query<{ id: number }, []>("SELECT last_insert_rowid() as id").get()!.id;
  }

  insertFile(repoId: number, filePath: string, relativePath: string, ext: string, size: number, lines: number): number {
    const now = new Date().toISOString();
    this.db.run(
      `INSERT OR REPLACE INTO files (repo_id, path, relative_path, extension, size, lines, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [repoId, filePath, relativePath, ext, size, lines, now]
    );
    return this.db.query<{ id: number }, []>("SELECT last_insert_rowid() as id").get()!.id;
  }

  insertSymbols(fileId: number, repoId: number, symbols: Array<{ name: string; kind: string; line: number }>) {
    const insert = this.db.prepare(
      "INSERT INTO symbols (file_id, repo_id, name, kind, line) VALUES (?, ?, ?, ?, ?)"
    );
    const insertMany = this.db.transaction((syms: typeof symbols) => {
      for (const s of syms) {
        insert.run(fileId, repoId, s.name, s.kind, s.line);
      }
    });
    insertMany(symbols);
  }

  updateRepoFileCount(repoId: number, count: number) {
    this.db.run("UPDATE repos SET file_count = ? WHERE id = ?", [count, repoId]);
  }

  getRepoId(repoPath: string): number | null {
    const row = this.db.query<{ id: number }, [string]>(
      "SELECT id FROM repos WHERE path = ?"
    ).get(repoPath);
    return row?.id ?? null;
  }

  deleteFile(repoId: number, relativePath: string) {
    // ON DELETE CASCADE removes symbols automatically
    this.db.run(
      "DELETE FROM files WHERE repo_id = ? AND relative_path = ?",
      [repoId, relativePath]
    );
  }

  countFiles(repoId: number): number {
    const row = this.db.query<{ n: number }, [number]>(
      "SELECT COUNT(*) as n FROM files WHERE repo_id = ?"
    ).get(repoId);
    return row?.n ?? 0;
  }

  listRepos(): RepoRecord[] {
    return this.db.query<RepoRecord, []>(
      "SELECT * FROM repos ORDER BY indexed_at DESC"
    ).all();
  }

  search(query: string, repoNames?: string[]): SearchResult[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return [];

    // Get matching files by path or symbols
    const results = new Map<number, SearchResult>();

    for (const term of terms) {
      const pattern = `%${term}%`;

      // Search by file path
      const fileMatches = this.db.query<{
        file_id: number; repo_name: string; file_path: string;
        relative_path: string; extension: string; lines: number;
      }, [string, string]>(`
        SELECT f.id as file_id, r.name as repo_name, f.path as file_path,
               f.relative_path, f.extension, f.lines
        FROM files f
        JOIN repos r ON r.id = f.repo_id
        WHERE (f.relative_path LIKE ? OR f.extension LIKE ?)
        ${repoNames?.length ? `AND r.name IN (${repoNames.map(() => "?").join(",")})` : ""}
        LIMIT 20
      `).all(pattern, pattern, ...(repoNames || []));

      for (const row of fileMatches) {
        if (!results.has(row.file_id)) {
          results.set(row.file_id, {
            repo: row.repo_name,
            file: row.file_path,
            relative_path: row.relative_path,
            extension: row.extension,
            lines: row.lines,
            matches: [],
            score: 0,
          });
        }
        const r = results.get(row.file_id)!;
        r.score += 1;
        r.matches.push(`path: ${term}`);
      }

      // Search by symbol name
      const symbolMatches = this.db.query<{
        file_id: number; repo_name: string; file_path: string;
        relative_path: string; extension: string; lines: number;
        sym_name: string; sym_kind: string;
      }, [string]>(`
        SELECT f.id as file_id, r.name as repo_name, f.path as file_path,
               f.relative_path, f.extension, f.lines,
               s.name as sym_name, s.kind as sym_kind
        FROM symbols s
        JOIN files f ON f.id = s.file_id
        JOIN repos r ON r.id = f.repo_id
        WHERE s.name LIKE ?
        ${repoNames?.length ? `AND r.name IN (${repoNames.map(() => "?").join(",")})` : ""}
        LIMIT 30
      `).all(pattern, ...(repoNames || []));

      for (const row of symbolMatches) {
        if (!results.has(row.file_id)) {
          results.set(row.file_id, {
            repo: row.repo_name,
            file: row.file_path,
            relative_path: row.relative_path,
            extension: row.extension,
            lines: row.lines,
            matches: [],
            score: 0,
          });
        }
        const r = results.get(row.file_id)!;
        r.score += 2; // symbols weighted higher than path matches
        r.matches.push(`${row.sym_kind}: ${row.sym_name}`);
      }
    }

    return [...results.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 20);
  }

  getDbPath(): string {
    return DB_PATH;
  }

  // ── DB crawler methods ────────────────────────────────────────────────────

  upsertDbConnection(name: string, server: string, database: string, masked: string): number {
    const now = new Date().toISOString();
    const existing = this.db.query<{ id: number }, [string, string]>(
      "SELECT id FROM db_connections WHERE server = ? AND database_name = ?"
    ).get(server, database);

    if (existing) {
      this.db.run(
        "UPDATE db_connections SET name = ?, connection_string_masked = ?, indexed_at = ? WHERE id = ?",
        [name, masked, now, existing.id]
      );
      // Wipe existing metadata to re-crawl fresh
      this.db.run("DELETE FROM db_tables WHERE conn_id = ?", [existing.id]);
      return existing.id;
    }

    this.db.run(
      "INSERT INTO db_connections (name, server, database_name, connection_string_masked, indexed_at) VALUES (?,?,?,?,?)",
      [name, server, database, masked, now]
    );
    return this.db.query<{ id: number }, []>("SELECT last_insert_rowid() as id").get()!.id;
  }

  insertDbTable(
    connId: number, schema: string, table: string,
    rowCount: number, colCount: number
  ): number {
    const now = new Date().toISOString();
    const full = `${schema}.${table}`;
    this.db.run(
      `INSERT OR REPLACE INTO db_tables
         (conn_id, schema_name, table_name, full_name, row_count, column_count, indexed_at)
       VALUES (?,?,?,?,?,?,?)`,
      [connId, schema, table, full, rowCount, colCount, now]
    );
    return this.db.query<{ id: number }, []>("SELECT last_insert_rowid() as id").get()!.id;
  }

  updateDbTableOntology(tableId: number, tableType: string, domain: string) {
    this.db.run(
      "UPDATE db_tables SET table_type = ?, domain = ? WHERE id = ?",
      [tableType, domain, tableId]
    );
  }

  updateDbConnectionTableCount(connId: number, count: number) {
    this.db.run("UPDATE db_connections SET table_count = ? WHERE id = ?", [count, connId]);
  }

  insertDbColumn(tableId: number, connId: number, col: {
    name: string; dataType: string; maxLength: number; precision: number;
    scale: number; nullable: boolean; isIdentity: boolean; isPrimaryKey: boolean;
    ordinal: number; defaultValue: string | null;
  }): number {
    this.db.run(
      `INSERT INTO db_columns
         (table_id, conn_id, name, data_type, max_length, precision, scale,
          nullable, is_identity, is_primary_key, ordinal, default_value)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        tableId, connId, col.name, col.dataType, col.maxLength,
        col.precision, col.scale,
        col.nullable ? 1 : 0, col.isIdentity ? 1 : 0, col.isPrimaryKey ? 1 : 0,
        col.ordinal, col.defaultValue,
      ]
    );
    return this.db.query<{ id: number }, []>("SELECT last_insert_rowid() as id").get()!.id;
  }

  updateDbColumnSemantics(colId: number, semantics: string[]) {
    this.db.run(
      "UPDATE db_columns SET semantics = ? WHERE id = ?",
      [JSON.stringify(semantics), colId]
    );
  }

  insertDbRelationship(connId: number, rel: {
    fkSchema: string; fkTable: string; fkColumn: string;
    pkSchema: string; pkTable: string; pkColumn: string;
    constraintName: string | null; relType: string;
    confidence: number; inclusionRatio: number;
  }) {
    this.db.run(
      `INSERT INTO db_relationships
         (conn_id, fk_schema, fk_table, fk_column, pk_schema, pk_table, pk_column,
          constraint_name, rel_type, confidence, inclusion_ratio)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [
        connId, rel.fkSchema, rel.fkTable, rel.fkColumn,
        rel.pkSchema, rel.pkTable, rel.pkColumn,
        rel.constraintName, rel.relType, rel.confidence, rel.inclusionRatio,
      ]
    );
  }

  listDbConnections(): DbConnectionRecord[] {
    return this.db.query<DbConnectionRecord, []>(
      "SELECT * FROM db_connections ORDER BY indexed_at DESC"
    ).all();
  }

  getDbTables(connId: number): DbTableRecord[] {
    return this.db.query<DbTableRecord, [number]>(
      "SELECT * FROM db_tables WHERE conn_id = ? ORDER BY schema_name, table_name"
    ).all(connId);
  }

  getDbColumns(tableId: number): DbColumnRecord[] {
    return this.db.query<DbColumnRecord, [number]>(
      "SELECT * FROM db_columns WHERE table_id = ? ORDER BY ordinal"
    ).all(tableId);
  }

  getDbRelationships(connId: number): DbRelationshipRecord[] {
    return this.db.query<DbRelationshipRecord, [number]>(
      "SELECT * FROM db_relationships WHERE conn_id = ? ORDER BY confidence DESC"
    ).all(connId);
  }

  searchDbSchema(query: string, connId?: number): DbSearchResult[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return [];

    const results = new Map<number, DbSearchResult>();
    const connFilter = connId !== undefined ? "AND t.conn_id = ?" : "";
    const connArgs: number[] = connId !== undefined ? [connId] : [];

    for (const term of terms) {
      const pattern = `%${term}%`;

      // Match on table name or full_name
      const tableMatches = this.db.query<{
        table_id: number; conn_name: string; schema_name: string;
        table_name: string; full_name: string; table_type: string;
        domain: string; row_count: number;
      }, string[]>(`
        SELECT t.id as table_id, c.name as conn_name, t.schema_name, t.table_name,
               t.full_name, t.table_type, t.domain, t.row_count
        FROM db_tables t
        JOIN db_connections c ON c.id = t.conn_id
        WHERE (t.table_name LIKE ? OR t.full_name LIKE ?) ${connFilter}
        LIMIT 30
      `).all(pattern, pattern, ...connArgs);

      for (const row of tableMatches) {
        if (!results.has(row.table_id)) {
          results.set(row.table_id, {
            conn_name: row.conn_name, schema_name: row.schema_name,
            table_name: row.table_name, full_name: row.full_name,
            table_type: row.table_type, domain: row.domain,
            row_count: row.row_count, matched_columns: [], score: 0,
          });
        }
        results.get(row.table_id)!.score += 2;
      }

      // Match on column name
      const colMatches = this.db.query<{
        table_id: number; conn_name: string; schema_name: string;
        table_name: string; full_name: string; table_type: string;
        domain: string; row_count: number; col_name: string;
      }, string[]>(`
        SELECT t.id as table_id, c.name as conn_name, t.schema_name, t.table_name,
               t.full_name, t.table_type, t.domain, t.row_count, col.name as col_name
        FROM db_columns col
        JOIN db_tables t ON t.id = col.table_id
        JOIN db_connections c ON c.id = t.conn_id
        WHERE col.name LIKE ? ${connFilter}
        LIMIT 50
      `).all(pattern, ...connArgs);

      for (const row of colMatches) {
        if (!results.has(row.table_id)) {
          results.set(row.table_id, {
            conn_name: row.conn_name, schema_name: row.schema_name,
            table_name: row.table_name, full_name: row.full_name,
            table_type: row.table_type, domain: row.domain,
            row_count: row.row_count, matched_columns: [], score: 0,
          });
        }
        const r = results.get(row.table_id)!;
        r.score += 1;
        r.matched_columns.push(row.col_name);
      }
    }

    return [...results.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 20);
  }

  // ── File context (get_file_context) ─────────────────────────────────────

  /** Find a file record by absolute path or relative path. */
  getFileByPath(pathQuery: string): { id: number; repo_id: number; relative_path: string; full_path: string; ext: string; lines: number } | null {
    const row = this.db.query(`
      SELECT id, repo_id, relative_path, path AS full_path, extension AS ext, lines
      FROM files WHERE path = ? OR relative_path = ? LIMIT 1
    `).get(pathQuery, pathQuery) as any;
    return row ?? null;
  }

  /** Get all symbols for a file, ordered by line. */
  getFileSymbols(fileId: number): Array<{ name: string; kind: string; line: number }> {
    return this.db.query(`
      SELECT name, kind, line FROM symbols WHERE file_id = ? ORDER BY line
    `).all(fileId) as any[];
  }

  /** Get files in the same immediate directory (non-recursive). */
  getSiblingFiles(repoId: number, dirPrefix: string, excludeId: number): Array<{ id: number; relative_path: string; ext: string }> {
    const pattern = dirPrefix ? `${dirPrefix}/%` : `%`;
    const rows = this.db.query(`
      SELECT id, relative_path, extension AS ext FROM files
      WHERE repo_id = ? AND relative_path LIKE ? AND id != ?
      LIMIT 50
    `).all(repoId, pattern, excludeId) as any[];
    // Keep only files in the same directory level (no deeper subdirs)
    const prefixLen = dirPrefix ? dirPrefix.length + 1 : 0;
    return rows.filter(r => !r.relative_path.slice(prefixLen).includes("/"));
  }

  /**
   * Find files (in a repo) whose import symbols match any of the given name strings.
   * Used to find dependents: files that import a given module.
   */
  getImportingFiles(repoId: number, namePatterns: string[]): Array<{ file_id: number; relative_path: string; import_name: string }> {
    if (namePatterns.length === 0) return [];
    const placeholders = namePatterns.map(() => "?").join(", ");
    return this.db.query(`
      SELECT s.file_id, f.relative_path, s.name AS import_name
      FROM symbols s
      JOIN files f ON f.id = s.file_id
      WHERE s.repo_id = ? AND s.kind = 'import' AND s.name IN (${placeholders})
      LIMIT 50
    `).all(repoId, ...namePatterns) as any[];
  }
}

export const store = new Store();
