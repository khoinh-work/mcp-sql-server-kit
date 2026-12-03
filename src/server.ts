import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { SqlDatabase } from "./db/index.js";
import { guardSql } from "./sqlGuard.js";
import { searchKnowledge, type Knowledge } from "./knowledge.js";

export interface ServerDeps {
  db: SqlDatabase;
  knowledge: Knowledge;
  maxRows: number;
  queryTimeoutMs: number;
}

const json = (data: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
});
const fail = (message: string): CallToolResult => ({ isError: true, content: [{ type: "text", text: message }] });

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

/**
 * Five generic tools, on purpose.
 *
 * Tool names and descriptions are sent to the model on every step of an agent loop. A server
 * with one hand-written tool per business question grows that prompt with every new question
 * and makes the model slower and less accurate at picking a tool. Here the tools stay fixed and
 * domain meaning lives in the knowledge file instead (see README, "Why five tools").
 */
export function createMcpServer({ db, knowledge, maxRows, queryTimeoutMs }: ServerDeps): McpServer {
  const server = new McpServer(
    { name: "mcp-sql-server-kit", version: "0.1.0" },
    {
      instructions:
        "Read-only access to a SQL database. Typical flow: search_knowledge for business definitions -> " +
        "list_tables / describe_table -> run_query. Prefer metric SQL from the knowledge base over inventing formulas.",
    },
  );

  server.registerTool(
    "search_knowledge",
    {
      title: "Search business knowledge",
      description: "Look up metric definitions (with reference SQL), glossary terms and data rules. Call this before writing SQL for any business metric.",
      inputSchema: { query: z.string().min(1).describe("Words from the user's question, e.g. 'net revenue by region'") },
      annotations: READ_ONLY,
    },
    async ({ query }) => json(searchKnowledge(knowledge, query)),
  );

  server.registerTool(
    "list_tables",
    {
      title: "List tables",
      description: "List the tables in the database with approximate row counts.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => json({ dialect: db.dialect, tables: await db.listTables() }),
  );

  server.registerTool(
    "describe_table",
    {
      title: "Describe a table",
      description: "Columns (name, type, nullable, primary key) and foreign keys of one table.",
      inputSchema: { table: z.string().min(1) },
      annotations: READ_ONLY,
    },
    async ({ table }) => {
      const d = await db.describeTable(table);
      return d ? json(d) : fail(`Table "${table}" not found. Call list_tables to see available tables.`);
    },
  );

  server.registerTool(
    "sample_rows",
    {
      title: "Sample rows",
      description: "Return a few rows of a table to see real values and formats before writing a query.",
      inputSchema: { table: z.string().min(1), limit: z.number().int().min(1).max(20).default(5) },
      annotations: READ_ONLY,
    },
    async ({ table, limit }) => {
      const d = await db.describeTable(table);
      if (!d) return fail(`Table "${table}" not found. Call list_tables to see available tables.`);
      const ident = `"${table.replaceAll('"', '""')}"`;
      const res = await db.query(`SELECT * FROM ${ident}`, { maxRows: limit, timeoutMs: queryTimeoutMs });
      return json({ table, rows: res.rows });
    },
  );

  server.registerTool(
    "run_query",
    {
      title: "Run a read-only SQL query",
      description: `Run one SELECT (or WITH ... SELECT) statement. Writes are rejected. Results are capped at ${maxRows} rows; aggregate in SQL instead of fetching raw rows.`,
      inputSchema: { sql: z.string().min(1).describe("A single SELECT statement in the database's dialect") },
      annotations: READ_ONLY,
    },
    async ({ sql }) => {
      const g = guardSql(sql);
      if (!g.ok) return fail(g.reason);
      try {
        const res = await db.query(g.sql, { maxRows, timeoutMs: queryTimeoutMs });
        return json({ ...res, rowCount: res.rows.length, note: res.truncated ? `Truncated at ${maxRows} rows. Aggregate or filter to see everything.` : undefined });
      } catch (e) {
        return fail(`Query failed: ${(e as Error).message}`);
      }
    },
  );

  return server;
}
