/**
 * sql-indexer.ts — SQL Server metadata crawler
 *
 * Uses `tedious` (pure-JS SQL Server driver, Bun-compatible).
 * Install: bun add tedious
 *
 * Five phases:
 *   1. Connect to SQL Server
 *   2. Bulk metadata extraction (3 queries — columns, row counts, explicit FKs)
 *   3. Store metadata in knowledge.db (db_tables, db_columns, db_relationships)
 *   4. Run ontology extractor (table types, domains, column semantics, inferred FKs)
 *   5. Persist ontology results back to store
 */

import { store } from "./store.ts";
import {
  extractOntology, type RawTable, type RawColumn, type RawRelationship,
} from "./sql-ontology.ts";

// ── Connection string parsing ─────────────────────────────────────────────────

interface TdsConfig {
  server: string;
  port: number;
  database: string;
  user?: string;
  password?: string;
  trustServerCertificate: boolean;
  encrypt: boolean;
  connectTimeout: number;
  requestTimeout: number;
}

export interface CrawlOptions {
  /** Human-readable name for this connection (e.g. "prod-orders") */
  name?: string;
  /** Include views as well as tables (default: false) */
  includeViews?: boolean;
  /** Minimum FK confidence to store inferred relationships (default: 0.45) */
  minFkConfidence?: number;
  /** Verbose progress logging */
  verbose?: boolean;
}

export interface CrawlResult {
  tables: number;
  columns: number;
  explicitFks: number;
  inferredFks: number;
  ontology: {
    entity: number;
    junction: number;
    lookup: number;
    fact: number;
    audit: number;
    unknown: number;
    domains: string[];
    piiColumns: number;
  };
  elapsed: number;
}

function parseConnectionString(cs: string): TdsConfig {
  const get = (keys: string[]): string | undefined => {
    for (const key of keys) {
      const match = cs.match(new RegExp(`(?:^|;)\\s*${key}\\s*=\\s*([^;]+)`, "i"));
      if (match) return match[1].trim();
    }
    return undefined;
  };

  const server = get(["Server", "Data Source", "DataSource"]) ?? "";
  const [serverHost, serverPort] = server.includes(",")
    ? [server.split(",")[0], Number(server.split(",")[1])]
    : [server, 1433];

  return {
    server: serverHost.replace(/^tcp:/i, ""),
    port: serverPort,
    database: get(["Database", "Initial Catalog", "InitialCatalog"]) ?? "master",
    user: get(["User Id", "UserId", "UID", "User"]),
    password: get(["Password", "PWD", "Pwd"]),
    trustServerCertificate: get(["TrustServerCertificate"])?.toLowerCase() === "true",
    encrypt: get(["Encrypt"])?.toLowerCase() !== "false",
    connectTimeout: 15_000,
    requestTimeout: 60_000,
  };
}

function maskConnectionString(cs: string): string {
  return cs.replace(/(password|pwd)\s*=\s*[^;]*/gi, "$1=***");
}

// ── Tedious wrapper ──────────────────────────────────────────────────────────

type Row = Record<string, unknown>;

async function openConnection(cfg: TdsConfig): Promise<unknown> {
  // Dynamic import so missing `tedious` gives a clear error at runtime
  let Connection: any;
  try {
    ({ Connection } = await import("tedious"));
  } catch {
    throw new Error(
      "Package `tedious` not found. Run: bun add tedious"
    );
  }

  return new Promise((resolve, reject) => {
    const conn = new Connection({
      server: cfg.server,
      authentication: {
        type: cfg.user ? "default" : "integrated",
        options: { userName: cfg.user, password: cfg.password },
      },
      options: {
        database: cfg.database,
        encrypt: cfg.encrypt,
        trustServerCertificate: cfg.trustServerCertificate,
        port: cfg.port,
        connectTimeout: cfg.connectTimeout,
        requestTimeout: cfg.requestTimeout,
      },
    });
    conn.on("connect", (err: Error | null) => {
      if (err) reject(new Error(`SQL Server connection failed: ${err.message}`));
      else resolve(conn);
    });
    conn.on("error", (err: Error) => reject(err));
    conn.connect();
  });
}

async function execQuery(conn: unknown, sql: string): Promise<Row[]> {
  let Request: any;
  try {
    ({ Request } = await import("tedious"));
  } catch {
    throw new Error("Package `tedious` not found. Run: bun add tedious");
  }

  return new Promise((resolve, reject) => {
    const rows: Row[] = [];
    const req = new Request(sql, (err: Error | null) => {
      if (err) reject(err);
      else resolve(rows);
    });
    req.on("row", (cols: Array<{ metadata: { colName: string }; value: unknown }>) => {
      const row: Row = {};
      for (const col of cols) row[col.metadata.colName] = col.value;
      rows.push(row);
    });
    (conn as any).execSql(req);
  });
}

function closeConnection(conn: unknown) {
  try { (conn as any).close(); } catch { /* ignore */ }
}

// ── Bulk SQL queries (from SqlCrawler.md, translated to SQL Server T-SQL) ────

const SQL_ALL_COLUMNS = `
  SELECT
    SCHEMA_NAME(t.schema_id)                     AS schema_name,
    t.name                                        AS table_name,
    c.column_id                                   AS ordinal_position,
    c.name                                        AS column_name,
    tp.name                                       AS data_type,
    c.max_length,
    c.precision,
    c.scale,
    CAST(c.is_nullable AS INT)                    AS is_nullable,
    CAST(c.is_identity AS INT)                    AS is_identity,
    CAST(c.is_computed AS INT)                    AS is_computed,
    dc.definition                                 AS default_value
  FROM sys.tables t
  JOIN sys.columns c  ON t.object_id = c.object_id
  JOIN sys.types   tp ON c.user_type_id = tp.user_type_id
  LEFT JOIN sys.default_constraints dc
    ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id
  WHERE t.is_ms_shipped = 0
  ORDER BY schema_name, table_name, c.column_id
`;

const SQL_INCLUDE_VIEWS = `
  SELECT
    SCHEMA_NAME(v.schema_id)                     AS schema_name,
    v.name                                        AS table_name,
    c.column_id                                   AS ordinal_position,
    c.name                                        AS column_name,
    tp.name                                       AS data_type,
    c.max_length,
    c.precision,
    c.scale,
    CAST(c.is_nullable AS INT)                    AS is_nullable,
    CAST(0 AS INT)                               AS is_identity,
    CAST(c.is_computed AS INT)                   AS is_computed,
    NULL                                          AS default_value
  FROM sys.views v
  JOIN sys.columns c  ON v.object_id = c.object_id
  JOIN sys.types   tp ON c.user_type_id = tp.user_type_id
  WHERE v.is_ms_shipped = 0
  ORDER BY schema_name, table_name, c.column_id
`;

const SQL_ROW_COUNTS = `
  SELECT
    SCHEMA_NAME(t.schema_id) + '.' + t.name      AS full_name,
    SUM(p.row_count)                              AS row_count
  FROM sys.tables t
  JOIN sys.dm_db_partition_stats p
    ON t.object_id = p.object_id AND p.index_id < 2
  WHERE t.is_ms_shipped = 0
  GROUP BY t.schema_id, t.name
`;

const SQL_PRIMARY_KEYS = `
  SELECT
    SCHEMA_NAME(t.schema_id)   AS schema_name,
    t.name                     AS table_name,
    c.name                     AS column_name
  FROM sys.tables t
  JOIN sys.indexes i
    ON t.object_id = i.object_id AND i.is_primary_key = 1
  JOIN sys.index_columns ic
    ON i.object_id = ic.object_id AND i.index_id = ic.index_id
  JOIN sys.columns c
    ON ic.object_id = c.object_id AND ic.column_id = c.column_id
  WHERE t.is_ms_shipped = 0
`;

const SQL_EXPLICIT_FKS = `
  SELECT
    fk.name                              AS fk_name,
    SCHEMA_NAME(fk_tab.schema_id)        AS fk_schema,
    fk_tab.name                          AS fk_table,
    fk_col.name                          AS fk_column,
    SCHEMA_NAME(pk_tab.schema_id)        AS pk_schema,
    pk_tab.name                          AS pk_table,
    pk_col.name                          AS pk_column
  FROM sys.foreign_keys fk
  JOIN sys.tables fk_tab             ON fk.parent_object_id     = fk_tab.object_id
  JOIN sys.tables pk_tab             ON fk.referenced_object_id = pk_tab.object_id
  JOIN sys.foreign_key_columns fkc   ON fk.object_id            = fkc.constraint_object_id
  JOIN sys.columns fk_col
    ON fkc.parent_object_id = fk_col.object_id AND fkc.parent_column_id = fk_col.column_id
  JOIN sys.columns pk_col
    ON fkc.referenced_object_id = pk_col.object_id AND fkc.referenced_column_id = pk_col.column_id
  ORDER BY fk_tab.name, fk.name, fkc.constraint_column_id
`;

// ── Main crawler ─────────────────────────────────────────────────────────────

export async function indexDatabase(
  connectionString: string,
  opts: CrawlOptions = {},
): Promise<CrawlResult> {
  const startTime = Date.now();
  const cfg = parseConnectionString(connectionString);
  const dbName = opts.name ?? `${cfg.server}/${cfg.database}`;
  const log = opts.verbose ? (msg: string) => process.stderr.write(`  ${msg}\n`) : () => {};
  const minConf = opts.minFkConfidence ?? 0.45;

  log(`Connecting to ${cfg.server}:${cfg.port}/${cfg.database}…`);
  const conn = await openConnection(cfg);

  try {
    log("Running bulk metadata queries…");

    // Run all 4 queries in parallel where possible
    const [colRows, rowCountRows, pkRows, fkRows, viewRows] = await Promise.all([
      execQuery(conn, SQL_ALL_COLUMNS),
      execQuery(conn, SQL_ROW_COUNTS),
      execQuery(conn, SQL_PRIMARY_KEYS),
      execQuery(conn, SQL_EXPLICIT_FKS),
      opts.includeViews ? execQuery(conn, SQL_INCLUDE_VIEWS) : Promise.resolve([]),
    ]);

    log(`Got ${colRows.length} columns, ${rowCountRows.length} tables, ${fkRows.length} FKs`);

    // ── Assemble raw metadata ─────────────────────────────────────────────

    // Row count map: "schema.table" → count
    const rowCounts = new Map<string, number>();
    for (const row of rowCountRows) {
      rowCounts.set(String(row.full_name), Number(row.row_count ?? 0));
    }

    // PK set: "schema.table.column" → true
    const pkSet = new Set<string>();
    for (const row of pkRows) {
      pkSet.add(`${row.schema_name}.${row.table_name}.${row.column_name}`);
    }

    // Group columns by table
    const tableColumns = new Map<string, Row[]>();
    for (const row of [...colRows, ...viewRows]) {
      const key = `${row.schema_name}.${row.table_name}`;
      if (!tableColumns.has(key)) tableColumns.set(key, []);
      tableColumns.get(key)!.push(row);
    }

    // ── Store metadata + prepare raw structures for ontology ─────────────

    const maskedCs = maskConnectionString(connectionString);
    const connId = store.upsertDbConnection(dbName, cfg.server, cfg.database, maskedCs);

    const rawTables: RawTable[] = [];
    const rawAllColumns = new Map<number, RawColumn[]>();
    const tableNameToId = new Map<string, number>(); // "schema.table" → db_tables.id

    for (const [fullName, cols] of tableColumns) {
      const firstCol = cols[0];
      const schema = String(firstCol.schema_name);
      const table = String(firstCol.table_name);
      const rowCount = rowCounts.get(fullName) ?? 0;

      const tableId = store.insertDbTable(connId, schema, table, rowCount, cols.length);
      tableNameToId.set(fullName, tableId);

      const rawTable: RawTable = {
        id: tableId, schema_name: schema, table_name: table,
        full_name: fullName, row_count: rowCount, column_count: cols.length,
      };
      rawTables.push(rawTable);

      const rawCols: RawColumn[] = [];
      for (const col of cols) {
        const isPk = pkSet.has(`${schema}.${table}.${col.column_name}`);
        const colId = store.insertDbColumn(tableId, connId, {
          name: String(col.column_name),
          dataType: String(col.data_type),
          maxLength: Number(col.max_length ?? -1),
          precision: Number(col.precision ?? 0),
          scale: Number(col.scale ?? 0),
          nullable: col.is_nullable === 1,
          isIdentity: col.is_identity === 1,
          isPrimaryKey: isPk,
          ordinal: Number(col.ordinal_position ?? 0),
          defaultValue: col.default_value ? String(col.default_value) : null,
        });

        rawCols.push({
          id: colId, table_id: tableId,
          name: String(col.column_name),
          data_type: String(col.data_type),
          nullable: col.is_nullable === 1 ? 1 : 0,
          is_identity: col.is_identity === 1 ? 1 : 0,
          is_primary_key: isPk ? 1 : 0,
        });
      }
      rawAllColumns.set(tableId, rawCols);
    }

    store.updateDbConnectionTableCount(connId, rawTables.length);

    // Store explicit FKs
    const rawRels: RawRelationship[] = [];
    for (const row of fkRows) {
      store.insertDbRelationship(connId, {
        fkSchema: String(row.fk_schema),
        fkTable: String(row.fk_table),
        fkColumn: String(row.fk_column),
        pkSchema: String(row.pk_schema),
        pkTable: String(row.pk_table),
        pkColumn: String(row.pk_column),
        constraintName: row.fk_name ? String(row.fk_name) : null,
        relType: "explicit_fk",
        confidence: 1.0,
        inclusionRatio: 1.0,
      });

      rawRels.push({
        fk_schema: String(row.fk_schema),
        fk_table: String(row.fk_table),
        fk_column: String(row.fk_column),
        pk_schema: String(row.pk_schema),
        pk_table: String(row.pk_table),
        pk_column: String(row.pk_column),
        rel_type: "explicit_fk",
      });
    }

    // ── Run ontology extractor ────────────────────────────────────────────

    log("Running ontology extractor…");
    const ontology = extractOntology(rawTables, rawAllColumns, rawRels);

    // Persist table classifications + domains
    for (const table of rawTables) {
      const type = ontology.tableType.get(table.id) ?? "unknown";
      const domain = ontology.tableDomain.get(table.id) ?? "";
      store.updateDbTableOntology(table.id, type, domain);
    }

    // Persist column semantics
    for (const [colId, tags] of ontology.columnSemantics) {
      store.updateDbColumnSemantics(colId, tags);
    }

    // Store inferred FK relationships above confidence threshold
    let inferredCount = 0;
    for (const rel of ontology.inferredRelationships) {
      if (rel.confidence < minConf) continue;
      store.insertDbRelationship(connId, {
        fkSchema: rel.fkSchema,
        fkTable: rel.fkTable,
        fkColumn: rel.fkColumn,
        pkSchema: rel.pkSchema,
        pkTable: rel.pkTable,
        pkColumn: rel.pkColumn,
        constraintName: null,
        relType: "name_match",
        confidence: rel.confidence,
        inclusionRatio: 0,
      });
      inferredCount++;
    }

    log(`Ontology: ${[...ontology.tableType.values()].filter(t => t === "entity").length} entities, ` +
        `${inferredCount} inferred FKs stored`);

    // ── Build result summary ──────────────────────────────────────────────

    const typeCounts = { entity: 0, junction: 0, lookup: 0, fact: 0, audit: 0, unknown: 0 };
    for (const t of ontology.tableType.values()) {
      if (t in typeCounts) typeCounts[t as keyof typeof typeCounts]++;
    }

    const domains = [...new Set(ontology.tableDomain.values())].filter(Boolean).sort();
    const piiColumns = [...ontology.columnSemantics.values()]
      .flat()
      .filter(tag => tag.startsWith("pii:")).length;

    const totalCols = [...rawAllColumns.values()].reduce((sum, cols) => sum + cols.length, 0);

    return {
      tables: rawTables.length,
      columns: totalCols,
      explicitFks: fkRows.length,
      inferredFks: inferredCount,
      ontology: { ...typeCounts, domains, piiColumns },
      elapsed: Date.now() - startTime,
    };

  } finally {
    closeConnection(conn);
  }
}
