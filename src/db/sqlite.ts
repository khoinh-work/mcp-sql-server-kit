import Database from "better-sqlite3";
import type { QueryResult, SqlDatabase, TableDescription, TableInfo } from "./types.js";

/**
 * SQLite adapter. The file is opened read-only, so the engine itself rejects any write,
 * independent of the SQL guard that runs before it.
 *
 * Note: better-sqlite3 is synchronous and has no per-statement timeout. Rows are streamed and
 * reading stops at the row limit, but a pathological query can still run long. Use Postgres
 * (which enforces statement_timeout) for anything exposed to untrusted users at scale.
 */
export class SqliteDatabase implements SqlDatabase {
  readonly dialect = "sqlite" as const;
  private db: Database.Database;

  constructor(file: string) {
    this.db = new Database(file, { readonly: true, fileMustExist: true });
    this.db.pragma("query_only = ON");
  }

  async listTables(): Promise<TableInfo[]> {
    const names = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as { name: string }[];
    return names.map(({ name }) => ({
      name,
      rowCount: (this.db.prepare(`SELECT COUNT(*) AS n FROM "${name.replaceAll('"', '""')}"`).get() as { n: number }).n,
    }));
  }

  async describeTable(table: string): Promise<TableDescription | undefined> {
    const exists = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    if (!exists) return undefined;
    const cols = this.db.prepare("SELECT name, type, \"notnull\" AS nn, pk FROM pragma_table_info(?)").all(table) as {
      name: string;
      type: string;
      nn: number;
      pk: number;
    }[];
    const fks = this.db.prepare('SELECT "from" AS col, "table" AS ref, "to" AS refcol FROM pragma_foreign_key_list(?)').all(table) as {
      col: string;
      ref: string;
      refcol: string;
    }[];
    return {
      name: table,
      columns: cols.map((c) => ({ name: c.name, type: c.type || "ANY", nullable: c.nn === 0 && c.pk === 0, primaryKey: c.pk > 0 })),
      foreignKeys: fks.map((f) => ({ column: f.col, referencesTable: f.ref, referencesColumn: f.refcol })),
    };
  }

  async query(sql: string, opts: { maxRows: number; timeoutMs: number }): Promise<QueryResult> {
    const stmt = this.db.prepare(sql);
    if (!stmt.reader || !stmt.readonly) throw new Error("Only read-only queries that return rows are allowed.");
    const columns = stmt.columns().map((c) => c.name);
    const rows: Record<string, unknown>[] = [];
    let truncated = false;
    const deadline = Date.now() + opts.timeoutMs;
    for (const row of stmt.iterate() as IterableIterator<Record<string, unknown>>) {
      if (rows.length >= opts.maxRows) {
        truncated = true;
        break;
      }
      rows.push(row);
      if (Date.now() > deadline) {
        truncated = true;
        break;
      }
    }
    return { columns, rows, truncated };
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
