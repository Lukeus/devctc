/**
 * sql-ontology.ts — Pure metadata-driven ontology extractor
 *
 * No extra SQL queries. Works entirely from already-extracted metadata:
 * tables, columns, row counts, explicit FKs, and index info.
 *
 * Detects:
 *   - Table type: entity | junction | lookup | fact | audit | unknown
 *   - Domains: by schema name, FK connectivity, or name prefix clustering
 *   - Column semantics: pii:*, temporal:*, monetary, flag, audit:*, key, business_key
 *   - Naming conventions: prefix patterns, case style, ID column style
 */

export interface RawTable {
  id: number;
  schema_name: string;
  table_name: string;
  full_name: string;
  row_count: number;
  column_count: number;
}

export interface RawColumn {
  id: number;
  table_id: number;
  name: string;
  data_type: string;
  nullable: number;
  is_identity: number;
  is_primary_key: number;
}

export interface RawRelationship {
  fk_schema: string;
  fk_table: string;
  fk_column: string;
  pk_schema: string;
  pk_table: string;
  pk_column: string;
  rel_type: string;
}

export interface OntologyResult {
  tableType: Map<number, string>;           // table_id → type
  tableDomain: Map<number, string>;         // table_id → domain
  columnSemantics: Map<number, string[]>;   // col_id → tags
  namingConventions: NamingConventions;
  inferredRelationships: InferredRelationship[];
}

export interface NamingConventions {
  tablePrefix: string;        // common prefix like "tbl_", "t_", "" if none
  caseStyle: string;          // "snake_case" | "PascalCase" | "camelCase" | "UPPER_CASE" | "mixed"
  idColumnStyle: string;      // "_id" | "Id" | "ID" | "_key" | "id" | "mixed"
  hasSchemaSegmentation: boolean;
  schemas: string[];
}

export interface InferredRelationship {
  fkSchema: string;
  fkTable: string;
  fkColumn: string;
  pkSchema: string;
  pkTable: string;
  pkColumn: string;
  confidence: number;
  reasons: string[];
}

// ── Column semantic tags ─────────────────────────────────────────────────────

const PII_EMAIL = ["email", "e_mail", "email_addr", "email_address", "emailaddress", "mail"];
const PII_PHONE = ["phone", "mobile", "cell", "telephone", "fax", "phone_num", "phone_number",
  "phonenumber", "mobile_number", "cell_number", "tele"];
const PII_SSN = ["ssn", "social_security", "social_sec", "socialsecurity", "sin"];
const PII_DOB = ["dob", "date_of_birth", "dateofbirth", "birth_date", "birthdate", "birthday",
  "birth_day", "date_birth"];
const PII_IP = ["ip", "ip_addr", "ip_address", "ipaddress", "ipv4", "ipv6", "client_ip",
  "remote_ip", "source_ip"];
const PII_PAYMENT = ["credit_card", "creditcard", "card_number", "cardnumber", "cc_num",
  "ccnum", "pan", "card_num"];
const PII_CREDENTIAL = ["password", "passwd", "pwd", "hash", "salt", "secret", "token",
  "api_key", "apikey", "private_key", "passphrase"];
const PII_NAME = ["first_name", "firstname", "last_name", "lastname", "full_name", "fullname",
  "legal_name", "display_name", "displayname", "given_name", "surname", "forename"];
const PII_ADDRESS = ["address", "addr", "street", "street_addr", "city", "state", "zip",
  "postal", "postal_code", "zipcode", "country", "country_code", "region"];
const PII_LOCATION = ["latitude", "longitude", "lat", "lng", "lon", "geo", "gps",
  "coordinates", "location"];

const TEMPORAL_SUFFIXES = ["_at", "_date", "_on", "_time", "_datetime", "_timestamp",
  "_created", "_updated", "_modified", "_deleted", "_archived", "_expires", "_expiry",
  "_start", "_end", "_from", "_to", "_since", "_until", "_when"];
const TEMPORAL_EXACT_NAMES: Record<string, string> = {
  "created_at": "temporal:created", "createdat": "temporal:created",
  "created_date": "temporal:created", "createdate": "temporal:created",
  "create_date": "temporal:created", "date_created": "temporal:created",
  "updated_at": "temporal:updated", "updatedat": "temporal:updated",
  "modified_at": "temporal:updated", "last_modified": "temporal:updated",
  "last_updated": "temporal:updated", "updated_date": "temporal:updated",
  "deleted_at": "temporal:soft_delete", "deletedat": "temporal:soft_delete",
  "archived_at": "temporal:soft_delete", "removed_at": "temporal:soft_delete",
  "start_date": "temporal:range", "end_date": "temporal:range",
  "from_date": "temporal:range", "to_date": "temporal:range",
  "effective_date": "temporal:range", "expiry_date": "temporal:range",
  "expiration_date": "temporal:range",
};

const MONETARY_SUFFIXES = ["_amount", "_amt", "_price", "_cost", "_fee", "_rate", "_charge",
  "_total", "_sum", "_value", "_revenue", "_balance", "_discount", "_tax", "_wage",
  "_salary", "_budget", "_spend"];
const MONETARY_CURRENCY = ["currency", "currency_code", "currency_id", "currencycode",
  "iso_currency", "currencytype"];

const FLAG_PREFIXES = ["is_", "has_", "can_", "allow_", "enable_", "disable_",
  "show_", "hide_", "use_", "should_"];
const FLAG_SUFFIXES = ["_flag", "_active", "_enabled", "_disabled", "_deleted",
  "_visible", "_archived", "_published", "_locked", "_verified", "_approved",
  "_required", "_optional", "_default", "_nullable", "_checked"];

const AUDIT_EXACT: Record<string, string> = {
  "created_by": "audit:created_by", "createdby": "audit:created_by",
  "created_by_id": "audit:created_by", "created_user": "audit:created_by",
  "create_user": "audit:created_by", "author": "audit:created_by",
  "updated_by": "audit:updated_by", "updatedby": "audit:updated_by",
  "modified_by": "audit:updated_by", "changed_by": "audit:updated_by",
  "last_modified_by": "audit:updated_by",
  "version": "audit:version", "row_version": "audit:version",
  "rowversion": "audit:version", "concurrency_stamp": "audit:version",
  "etag": "audit:version", "revision": "audit:version",
};

const SEQUENCE_SUFFIXES = ["_seq", "_sequence", "_sort", "_order", "_rank",
  "_position", "_pos", "_priority", "_weight", "_index", "_idx"];

const CLASSIFICATION_EXACT = new Set(["status", "state", "type", "category",
  "kind", "role", "level", "grade", "tier", "class", "group"]);

const NUMERIC_TYPES = new Set(["int", "bigint", "smallint", "tinyint", "decimal",
  "numeric", "float", "real", "money", "smallmoney"]);
const STRING_TYPES = new Set(["varchar", "nvarchar", "char", "nchar", "text", "ntext"]);

// ── Helpers ──────────────────────────────────────────────────────────────────

function normalize(name: string): string {
  return name.toLowerCase().replace(/\s+/g, "_");
}

function matchesAny(name: string, list: string[]): boolean {
  return list.some(p => name === p);
}

function hasSuffix(name: string, suffixes: string[]): boolean {
  return suffixes.some(s => name.endsWith(s));
}

function hasPrefix(name: string, prefixes: string[]): boolean {
  return prefixes.some(p => name.startsWith(p));
}

// ── Column semantics annotator ───────────────────────────────────────────────

export function annotateColumn(colName: string, dataType: string): string[] {
  const n = normalize(colName);
  const tags: string[] = [];

  // PII
  if (matchesAny(n, PII_EMAIL)) tags.push("pii:email");
  if (matchesAny(n, PII_PHONE)) tags.push("pii:phone");
  if (matchesAny(n, PII_SSN)) tags.push("pii:ssn");
  if (matchesAny(n, PII_DOB)) tags.push("pii:dob");
  if (matchesAny(n, PII_IP)) tags.push("pii:ip");
  if (matchesAny(n, PII_PAYMENT)) tags.push("pii:payment");
  if (matchesAny(n, PII_CREDENTIAL)) tags.push("pii:credential");
  if (matchesAny(n, PII_NAME)) tags.push("pii:name");
  if (matchesAny(n, PII_ADDRESS)) tags.push("pii:address");
  if (matchesAny(n, PII_LOCATION)) tags.push("pii:location");

  // Temporal — exact names first, then suffixes
  if (TEMPORAL_EXACT_NAMES[n]) {
    tags.push(TEMPORAL_EXACT_NAMES[n]);
  } else if (hasSuffix(n, TEMPORAL_SUFFIXES) && (STRING_TYPES.has(dataType) || dataType.includes("date") || dataType.includes("time"))) {
    tags.push("temporal");
  }

  // Monetary
  if (matchesAny(n, MONETARY_CURRENCY)) tags.push("monetary:currency");
  else if (hasSuffix(n, MONETARY_SUFFIXES) && NUMERIC_TYPES.has(dataType)) tags.push("monetary");

  // Flag
  if (hasPrefix(n, FLAG_PREFIXES) || hasSuffix(n, FLAG_SUFFIXES)) tags.push("flag");

  // Audit
  if (AUDIT_EXACT[n]) {
    tags.push(AUDIT_EXACT[n]);
  }

  // Sequence / ordering
  if (hasSuffix(n, SEQUENCE_SUFFIXES)) tags.push("sequence");

  // Classification / status
  if (CLASSIFICATION_EXACT.has(n)) tags.push("classification");

  // Key patterns
  if (n === "id" || n.endsWith("_id") || n.endsWith("id")) tags.push("key");
  else if (n.endsWith("_key") || n.endsWith("_guid") || n.endsWith("_uuid")) tags.push("key");
  if (n.endsWith("_code") || n.endsWith("_no") || n.endsWith("_num") || n.endsWith("_number") || n.endsWith("_nbr")) {
    tags.push("business_key");
  }

  return tags;
}

// ── Table type classifier ─────────────────────────────────────────────────────

const AUDIT_TABLE_PATTERN = /(hist|history|log|audit|archive|track|event|change|version|changelog|activ)/i;
const FACT_TABLE_PATTERN = /(fact|transaction|txn|event|sale|order|purchase|payment|invoice|ledger)/i;
const LOOKUP_TABLE_PATTERN = /(lookup|ref|reference|type|status|code|enum|category|config|setting|param)/i;

export function classifyTable(
  table: RawTable,
  columns: RawColumn[],
  outgoingFkCount: number,     // how many FK relationships this table has going OUT
  incomingRefCount: number,    // how many tables reference this table
  allFkColumns: Set<string>,   // set of "schema.table.column" that are FK sources
): { type: string; reasons: string[] } {
  const n = normalize(table.table_name);
  const reasons: string[] = [];

  // Audit/history: name match
  if (AUDIT_TABLE_PATTERN.test(n)) {
    reasons.push("name matches audit/history pattern");
    return { type: "audit", reasons };
  }

  // Junction: small column count, all non-PK non-identity columns are FK candidates
  const pkCols = columns.filter(c => c.is_primary_key);
  const fkCandidateCols = columns.filter(c => {
    const cn = normalize(c.name);
    return cn.endsWith("_id") || cn.endsWith("_key") || cn.endsWith("id");
  });
  const isSmall = columns.length <= 6;
  const nonKeyColCount = columns.filter(c => !c.is_primary_key && !c.is_identity).length;
  const mostColsAreFkCandidates = fkCandidateCols.length >= 2 && fkCandidateCols.length >= nonKeyColCount * 0.6;

  if (isSmall && outgoingFkCount >= 2 && mostColsAreFkCandidates) {
    reasons.push(`all ${columns.length} columns are FK candidates`);
    reasons.push(`${outgoingFkCount} outgoing FK references`);
    return { type: "junction", reasons };
  }

  // Lookup/dimension: small row count, frequently referenced by others, name pattern
  if (LOOKUP_TABLE_PATTERN.test(n)) {
    reasons.push("name matches lookup/reference pattern");
    if (table.row_count > 0 && table.row_count < 10_000) reasons.push(`small table (${table.row_count} rows)`);
    return { type: "lookup", reasons };
  }
  if (table.row_count > 0 && table.row_count < 1_000 && incomingRefCount >= 2) {
    reasons.push(`small table (${table.row_count} rows)`);
    reasons.push(`referenced by ${incomingRefCount} other tables`);
    return { type: "lookup", reasons };
  }

  // Fact: many FK references out, has numeric measure columns, matches pattern
  const numericCols = columns.filter(c => NUMERIC_TYPES.has(c.data_type));
  const hasMonetaryOrCount = numericCols.some(c => {
    const cn = normalize(c.name);
    return hasSuffix(cn, MONETARY_SUFFIXES) || cn.includes("count") || cn.includes("qty") || cn.includes("quantity");
  });

  if (FACT_TABLE_PATTERN.test(n) || (outgoingFkCount >= 3 && hasMonetaryOrCount)) {
    reasons.push(FACT_TABLE_PATTERN.test(n) ? "name matches fact/transaction pattern" : `${outgoingFkCount} FK refs + numeric measures`);
    return { type: "fact", reasons };
  }

  // Default: entity
  reasons.push("default entity classification");
  return { type: "entity", reasons };
}

// ── Domain grouping ──────────────────────────────────────────────────────────

function detectTablePrefix(tables: RawTable[]): string {
  const names = tables.map(t => t.table_name.toLowerCase());
  const candidates = ["tbl_", "tb_", "t_", "dim_", "fct_", "fact_", "stg_", "raw_"];
  for (const prefix of candidates) {
    const matchCount = names.filter(n => n.startsWith(prefix)).length;
    if (matchCount > names.length * 0.5) return prefix;
  }
  return "";
}

function detectCaseStyle(names: string[]): string {
  const snake = names.filter(n => n.includes("_")).length;
  const pascal = names.filter(n => /^[A-Z][a-z]/.test(n) && !n.includes("_")).length;
  const upper = names.filter(n => n === n.toUpperCase() && n.includes("_")).length;
  const total = names.length;
  if (upper / total > 0.5) return "UPPER_CASE";
  if (snake / total > 0.5) return "snake_case";
  if (pascal / total > 0.5) return "PascalCase";
  return "mixed";
}

function detectIdStyle(columns: RawColumn[]): string {
  const pkCols = columns.filter(c => c.is_primary_key);
  const styles: Record<string, number> = {};
  for (const col of pkCols) {
    const n = col.name;
    if (n.toLowerCase() === "id") styles["id"] = (styles["id"] || 0) + 1;
    else if (n.endsWith("Id") && /[A-Z]/.test(n[0])) styles["Id"] = (styles["Id"] || 0) + 1;
    else if (n.endsWith("_id")) styles["_id"] = (styles["_id"] || 0) + 1;
    else if (n.endsWith("ID")) styles["ID"] = (styles["ID"] || 0) + 1;
    else if (n.endsWith("_key")) styles["_key"] = (styles["_key"] || 0) + 1;
  }
  const best = Object.entries(styles).sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : "mixed";
}

/**
 * Group tables into domains using 3 strategies (applied in priority order):
 * 1. Schema name (if multiple non-dbo schemas exist)
 * 2. FK connected-component clustering
 * 3. Name prefix extraction (e.g. "Order" from OrderItem, OrderStatus)
 */
export function detectDomains(
  tables: RawTable[],
  relationships: RawRelationship[],
): Map<number, string> {
  const result = new Map<number, string>(); // table_id → domain
  const tableById = new Map(tables.map(t => [t.id, t]));
  const tableByFullName = new Map(tables.map(t => [t.full_name.toLowerCase(), t]));

  // Strategy 1: distinct schemas
  const schemas = [...new Set(tables.map(t => t.schema_name.toLowerCase()))];
  const nontrivialSchemas = schemas.filter(s => s !== "dbo" && s !== "public" && s !== "main");
  if (nontrivialSchemas.length >= 2) {
    for (const t of tables) {
      result.set(t.id, t.schema_name.toLowerCase());
    }
    return result;
  }

  // Strategy 2: FK connected components (union-find)
  const parent = new Map<number, number>(tables.map(t => [t.id, t.id]));

  function find(id: number): number {
    while (parent.get(id) !== id) {
      const p = parent.get(id)!;
      parent.set(id, parent.get(p) ?? p);
      id = p;
    }
    return id;
  }

  function union(a: number, b: number) {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }

  for (const rel of relationships) {
    const fkKey = `${rel.fk_schema}.${rel.fk_table}`.toLowerCase();
    const pkKey = `${rel.pk_schema}.${rel.pk_table}`.toLowerCase();
    const fkTable = tableByFullName.get(fkKey);
    const pkTable = tableByFullName.get(pkKey);
    if (fkTable && pkTable) union(fkTable.id, pkTable.id);
  }

  const components = new Map<number, number[]>(); // root → [table_ids]
  for (const t of tables) {
    const root = find(t.id);
    if (!components.has(root)) components.set(root, []);
    components.get(root)!.push(t.id);
  }

  // Name each component by its most "central" table (fewest FK prefix chars, most referenced)
  for (const [root, members] of components) {
    const memberTables = members.map(id => tableById.get(id)!).filter(Boolean);
    const domain = bestDomainName(memberTables);
    for (const id of members) result.set(id, domain);
  }

  return result;
}

/**
 * Pick a domain name from a set of related tables.
 * Extracts the longest common prefix of PascalCase or snake_case components.
 */
function bestDomainName(tables: RawTable[]): string {
  if (tables.length === 1) return stripTablePrefix(tables[0].table_name);

  // Try common PascalCase prefix
  const names = tables.map(t => t.table_name);
  const prefix = longestCommonPrefix(names);
  if (prefix.length >= 3) return prefix.replace(/[_-]+$/, "");

  // Fallback: most referenced table (likely the "root" entity)
  return stripTablePrefix(tables[0].table_name);
}

function stripTablePrefix(name: string): string {
  return name.replace(/^(tbl_|tb_|t_|dim_|fct_|fact_|stg_|raw_)/i, "");
}

function longestCommonPrefix(strs: string[]): string {
  if (strs.length === 0) return "";
  let prefix = strs[0];
  for (let i = 1; i < strs.length; i++) {
    while (!strs[i].startsWith(prefix)) {
      prefix = prefix.slice(0, -1);
      if (!prefix) return "";
    }
  }
  return prefix;
}

// ── Inferred FK name-pattern matching ────────────────────────────────────────

export function inferRelationships(
  tables: RawTable[],
  allColumns: Map<number, RawColumn[]>,   // table_id → columns
  existingFks: Set<string>,               // "fkSchema.fkTable.fkCol→pkSchema.pkTable.pkCol"
): InferredRelationship[] {
  const tableByName = new Map<string, RawTable>();
  for (const t of tables) {
    tableByName.set(t.table_name.toLowerCase(), t);
    // Also store singularized forms
    const lower = t.table_name.toLowerCase();
    if (lower.endsWith("ies")) tableByName.set(lower.slice(0, -3) + "y", t);  // categories → category
    else if (lower.endsWith("es")) tableByName.set(lower.slice(0, -2), t);    // addresses → address
    else if (lower.endsWith("s")) tableByName.set(lower.slice(0, -1), t);     // customers → customer
  }

  const results: InferredRelationship[] = [];
  const SUFFIXES = ["_id", "id", "_key", "_fk", "_ref"];

  for (const table of tables) {
    const cols = allColumns.get(table.id) ?? [];
    for (const col of cols) {
      if (col.is_primary_key || col.is_identity) continue;
      const cn = col.name.toLowerCase();

      for (const suffix of SUFFIXES) {
        if (!cn.endsWith(suffix)) continue;
        const stem = cn.slice(0, -suffix.length).replace(/[_-]+$/, "");
        if (stem.length < 2) continue;

        // Try variants: exact, with/without trailing s
        const variants = [stem, stem + "s", stem + "es",
          stem.endsWith("y") ? stem.slice(0, -1) + "ies" : "",
        ].filter(Boolean);

        for (const variant of variants) {
          const refTable = tableByName.get(variant);
          if (!refTable || refTable.id === table.id) continue;

          // Find likely PK column on the referenced table
          const refCols = allColumns.get(refTable.id) ?? [];
          const pkCol = refCols.find(c => c.is_primary_key) ??
                        refCols.find(c => normalize(c.name) === "id") ??
                        refCols.find(c => normalize(c.name).endsWith("_id"));
          if (!pkCol) continue;

          const key = `${table.schema_name}.${table.table_name}.${col.name}→${refTable.schema_name}.${refTable.table_name}.${pkCol.name}`;
          if (existingFks.has(key)) continue;

          // Score confidence
          const reasons: string[] = [];
          let confidence = 0.0;

          // Name match
          reasons.push(`column "${col.name}" matches table "${refTable.table_name}"`);
          confidence += 0.35;

          // Type compatibility (FK and PK should be same int/guid family)
          const fkType = col.data_type.toLowerCase();
          const pkType = pkCol.data_type.toLowerCase();
          const intTypes = new Set(["int", "bigint", "smallint", "tinyint"]);
          const strTypes = new Set(["varchar", "nvarchar", "char", "nchar"]);
          const guidTypes = new Set(["uniqueidentifier"]);
          if (fkType === pkType ||
            (intTypes.has(fkType) && intTypes.has(pkType)) ||
            (strTypes.has(fkType) && strTypes.has(pkType)) ||
            (guidTypes.has(fkType) && guidTypes.has(pkType))) {
            reasons.push("type compatible");
            confidence += 0.20;
          }

          // PK is unique (it's a PK, so always true)
          reasons.push("pk column is unique");
          confidence += 0.10;

          // Suffix bonus
          if (suffix === "_id") {
            reasons.push("uses _id suffix convention");
            confidence += 0.15;
          }

          // Penalize if column is nullable (real FKs are usually NOT NULL)
          if (col.nullable) {
            confidence -= 0.05;
          }

          if (confidence >= 0.45) {
            results.push({
              fkSchema: table.schema_name,
              fkTable: table.table_name,
              fkColumn: col.name,
              pkSchema: refTable.schema_name,
              pkTable: refTable.table_name,
              pkColumn: pkCol.name,
              confidence: Math.min(confidence, 0.95), // cap at 0.95 — never as certain as explicit FK
              reasons,
            });
            break; // don't double-count same column for multiple variants
          }
        }
      }
    }
  }

  // De-duplicate: keep highest confidence per FK column
  const best = new Map<string, InferredRelationship>();
  for (const r of results) {
    const k = `${r.fkSchema}.${r.fkTable}.${r.fkColumn}`;
    const existing = best.get(k);
    if (!existing || r.confidence > existing.confidence) best.set(k, r);
  }

  return [...best.values()].sort((a, b) => b.confidence - a.confidence);
}

// ── Master extractor ─────────────────────────────────────────────────────────

export function extractOntology(
  tables: RawTable[],
  allColumns: Map<number, RawColumn[]>,
  relationships: RawRelationship[],
): OntologyResult {

  // Build lookup structures
  const outgoingFkCount = new Map<string, number>(); // "schema.table" → count
  const incomingRefCount = new Map<string, number>();

  for (const rel of relationships) {
    const fkKey = `${rel.fk_schema}.${rel.fk_table}`;
    const pkKey = `${rel.pk_schema}.${rel.pk_table}`;
    outgoingFkCount.set(fkKey, (outgoingFkCount.get(fkKey) ?? 0) + 1);
    incomingRefCount.set(pkKey, (incomingRefCount.get(pkKey) ?? 0) + 1);
  }

  const allFkColumns = new Set(relationships.map(r =>
    `${r.fk_schema}.${r.fk_table}.${r.fk_column}`
  ));

  const existingFkKeys = new Set(relationships.map(r =>
    `${r.fk_schema}.${r.fk_table}.${r.fk_column}→${r.pk_schema}.${r.pk_table}.${r.pk_column}`
  ));

  // Classify tables
  const tableType = new Map<number, string>();
  for (const table of tables) {
    const cols = allColumns.get(table.id) ?? [];
    const out = outgoingFkCount.get(table.full_name) ?? 0;
    const inc = incomingRefCount.get(table.full_name) ?? 0;
    const { type } = classifyTable(table, cols, out, inc, allFkColumns);
    tableType.set(table.id, type);
  }

  // Domain grouping
  const tableDomain = detectDomains(tables, relationships);

  // Column semantics
  const columnSemantics = new Map<number, string[]>();
  for (const [tableId, cols] of allColumns) {
    for (const col of cols) {
      const tags = annotateColumn(col.name, col.data_type);
      if (tags.length > 0) columnSemantics.set(col.id, tags);
    }
  }

  // Naming conventions
  const tableNames = tables.map(t => t.table_name);
  const tablePrefix = detectTablePrefix(tables);
  const caseStyle = detectCaseStyle(tableNames);
  const allCols = [...allColumns.values()].flat();
  const idColumnStyle = detectIdStyle(allCols);
  const schemas = [...new Set(tables.map(t => t.schema_name))];

  const namingConventions: NamingConventions = {
    tablePrefix,
    caseStyle,
    idColumnStyle,
    hasSchemaSegmentation: schemas.filter(s => s !== "dbo" && s !== "public").length >= 2,
    schemas,
  };

  // Infer additional FK relationships from name patterns
  const inferredRelationships = inferRelationships(tables, allColumns, existingFkKeys);

  return {
    tableType,
    tableDomain,
    columnSemantics,
    namingConventions,
    inferredRelationships,
  };
}
