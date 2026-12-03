import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SqliteDatabase } from "../src/db/sqlite.js";
import { loadKnowledge } from "../src/knowledge.js";
import { createMcpServer } from "../src/server.js";

const dbFile = join(mkdtempSync(join(tmpdir(), "mcpkit-")), "demo.sqlite");
let db: SqliteDatabase;
let client: Client;

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0].text);
const call = async (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });

beforeAll(async () => {
  execFileSync("npx", ["tsx", "scripts/seed.ts", dbFile], { stdio: "ignore" });
  db = new SqliteDatabase(dbFile);
  const server = createMcpServer({ db, knowledge: loadKnowledge("knowledge/knowledge.yaml"), maxRows: 50, queryTimeoutMs: 2000 });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "test", version: "0" });
  await client.connect(b);
}, 60_000);

afterAll(async () => {
  await client.close();
  await db.close();
});

describe("tools", () => {
  it("exposes exactly five read-only tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["describe_table", "list_tables", "run_query", "sample_rows", "search_knowledge"]);
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
  });

  it("keeps the tool list small enough to send on every model call", async () => {
    const { tools } = await client.listTools();
    const size = JSON.stringify(tools).length;
    expect(size).toBeLessThan(4000);
  });

  it("lists and describes tables", async () => {
    const tables = JSON.parse(text(await call("list_tables"))).tables;
    expect(tables.find((t: { name: string }) => t.name === "orders").rowCount).toBe(3000);
    const d = JSON.parse(text(await call("describe_table", { table: "order_items" })));
    expect(d.foreignKeys.map((f: { referencesTable: string }) => f.referencesTable).sort()).toEqual(["orders", "products"]);
  });

  it("answers a metric question with knowledge + SQL", async () => {
    const k = JSON.parse(text(await call("search_knowledge", { query: "net revenue" })));
    expect(k.metrics[0].name).toBe("net_revenue");
    const r = JSON.parse(text(await call("run_query", { sql: k.metrics[0].sql })));
    expect(r.rows[0].net_revenue).toBeGreaterThan(0);
  });

  it("caps rows and says so", async () => {
    const r = JSON.parse(text(await call("run_query", { sql: "SELECT * FROM orders" })));
    expect(r.rowCount).toBe(50);
    expect(r.truncated).toBe(true);
  });

  it("rejects writes at the guard", async () => {
    const r = await call("run_query", { sql: "DELETE FROM orders" });
    expect(r.isError).toBe(true);
  });

  it("rejects writes at the engine even if the guard were bypassed", async () => {
    await expect(db.query("DELETE FROM orders", { maxRows: 1, timeoutMs: 1000 })).rejects.toThrow();
  });

  it("returns a helpful error for unknown tables", async () => {
    const r = await call("describe_table", { table: "nope" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("list_tables");
  });
});
