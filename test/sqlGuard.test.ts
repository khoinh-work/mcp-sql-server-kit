import { describe, expect, it } from "vitest";
import { guardSql } from "../src/sqlGuard.js";

describe("guardSql", () => {
  it.each([
    "SELECT 1",
    "select * from orders where status = 'completed';",
    "WITH m AS (SELECT substr(ordered_at,1,7) AS month FROM orders) SELECT month, count(*) FROM m GROUP BY month",
    "SELECT 'drop table orders' AS harmless_text",
    "SELECT replace(name, 'Oak', 'Pine') FROM products",
    "SELECT 1 -- delete everything\n",
  ])("allows %s", (sql) => {
    expect(guardSql(sql).ok).toBe(true);
  });

  it.each([
    ["DELETE FROM orders", "Only SELECT"],
    ["UPDATE orders SET status = 'x'", "Only SELECT"],
    ["SELECT 1; DROP TABLE orders", "exactly one statement"],
    ["WITH d AS (DELETE FROM orders RETURNING *) SELECT * FROM d", "DELETE"],
    ["SELECT * INTO backup FROM orders", "INTO"],
    ["SELECT pg_sleep(10)", "pg_sleep"],
    ["PRAGMA table_info(orders)", "Only SELECT"],
    ["ATTACH DATABASE 'x.db' AS x", "Only SELECT"],
    ["", "empty"],
  ])("rejects %s", (sql, reason) => {
    const r = guardSql(sql);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain(reason);
  });

  it("is not fooled by keywords hidden in comments or strings", () => {
    expect(guardSql("SELECT 1 /* ; */").ok).toBe(true);
    expect(guardSql("SELECT ';' AS semicolon").ok).toBe(true);
  });
});
