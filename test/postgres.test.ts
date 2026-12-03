import { afterAll, describe, expect, it } from "vitest";
import { PostgresDatabase } from "../src/db/postgres.js";

// Runs only when TEST_POSTGRES_URL points at a database loaded with the demo dataset.
const url = process.env.TEST_POSTGRES_URL;
const d = url ? describe : describe.skip;

d("PostgresDatabase", () => {
  const db = new PostgresDatabase(url ?? "postgres://unused");
  afterAll(() => db.close());

  it("lists and describes tables", async () => {
    expect((await db.listTables()).map((t) => t.name)).toContain("orders");
    const items = await db.describeTable("order_items");
    expect(items?.columns.filter((c) => c.primaryKey).map((c) => c.name).sort()).toEqual(["line_no", "order_id"]);
    expect(items?.foreignKeys.length).toBe(2);
    expect(await db.describeTable("nope")).toBeUndefined();
  });

  it("caps rows", async () => {
    const r = await db.query("SELECT * FROM orders", { maxRows: 10, timeoutMs: 2000 });
    expect(r.rows.length).toBe(10);
    expect(r.truncated).toBe(true);
  });

  it("refuses writes at the engine level", async () => {
    // lo_create writes a large object; inside a READ ONLY transaction Postgres must refuse it.
    await expect(db.query("SELECT lo_create(0) AS oid", { maxRows: 1, timeoutMs: 2000 })).rejects.toThrow(/read-only/);
    await expect(db.query("SELECT * FROM orders", { maxRows: 1, timeoutMs: 2000 })).resolves.toBeTruthy();
  });

  it("enforces the statement timeout", async () => {
    await expect(db.query("SELECT pg_sleep(2)", { maxRows: 1, timeoutMs: 200 })).rejects.toThrow(/timeout|cancel/i);
  });
});
