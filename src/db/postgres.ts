import pg from "pg";
import type { QueryResult, SqlDatabase, TableDescription, TableInfo } from "./types.js";

/**
 * PostgreSQL adapter. Every query runs inside a READ ONLY transaction with a statement_timeout,
 * so the engine rejects writes and long-running queries on its own.
 * For production, also connect with a database role that only has SELECT grants.
 */
export class PostgresDatabase implements SqlDatabase {
  readonly dialect = "postgres" as const;
  private pool: pg.Pool;

  constructor(connectionString: string, private schema = "public") {
    this.pool = new pg.Pool({ connectionString, max: 5 });
  }

  private async readOnly<T>(timeoutMs: number, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(timeoutMs))}`);
      const out = await fn(client);
      await client.query("ROLLBACK");
      return out;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async listTables(): Promise<TableInfo[]> {
    return this.readOnly(10_000, async (c) => {
      const { rows } = await c.query(
        `SELECT c.relname AS name, GREATEST(c.reltuples, 0)::bigint AS row_count
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relkind IN ('r','p','v','m') ORDER BY c.relname`,
        [this.schema],
      );
      // reltuples is an estimate; good enough for an agent deciding where to look.
      return rows.map((r) => ({ name: r.name as string, rowCount: Number(r.row_count) }));
    });
  }

  async describeTable(table: string): Promise<TableDescription | undefined> {
    return this.readOnly(10_000, async (c) => {
      const cols = await c.query(
        `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable,
                COALESCE(i.indisprimary, false) AS pk
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid JOIN pg_namespace n ON n.oid = t.relnamespace
         LEFT JOIN pg_index i ON i.indrelid = t.oid AND i.indisprimary AND a.attnum = ANY(i.indkey)
         WHERE n.nspname = $1 AND t.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
         ORDER BY a.attnum`,
        [this.schema, table],
      );
      if (cols.rowCount === 0) return undefined;
      const fks = await c.query(
        `SELECT kcu.column_name AS col, ccu.table_name AS ref, ccu.column_name AS refcol
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
         JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
         WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = $1 AND tc.table_name = $2`,
        [this.schema, table],
      );
      return {
        name: table,
        columns: cols.rows.map((r) => ({ name: r.name, type: r.type, nullable: r.nullable, primaryKey: r.pk })),
        foreignKeys: fks.rows.map((r) => ({ column: r.col, referencesTable: r.ref, referencesColumn: r.refcol })),
      };
    });
  }

  async query(sql: string, opts: { maxRows: number; timeoutMs: number }): Promise<QueryResult> {
    return this.readOnly(opts.timeoutMs, async (c) => {
      // Wrap so Postgres stops producing rows at the limit instead of sending everything.
      const res = await c.query(`SELECT * FROM (${sql}) AS _q LIMIT ${opts.maxRows + 1}`);
      const truncated = res.rows.length > opts.maxRows;
      return { columns: res.fields.map((f) => f.name), rows: res.rows.slice(0, opts.maxRows), truncated };
    });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
