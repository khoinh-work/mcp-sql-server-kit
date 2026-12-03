/**
 * Prints the demo SQLite database as a Postgres SQL script on stdout.
 *   npx tsx scripts/sqlite-to-postgres.ts | psql "$DATABASE_URL"
 */
import Database from "better-sqlite3";

const db = new Database(process.argv[2] ?? "data/demo.sqlite", { readonly: true });
const lit = (v: unknown) => (v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replaceAll("'", "''")}'`);

const out: string[] = ["BEGIN;"];
const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY rowid").all() as { name: string; sql: string }[];
for (const t of tables) out.push(t.sql.replaceAll("REAL", "DOUBLE PRECISION") + ";");
for (const t of tables) {
  for (const row of db.prepare(`SELECT * FROM "${t.name}"`).raw().iterate() as IterableIterator<unknown[]>) {
    out.push(`INSERT INTO ${t.name} VALUES (${row.map(lit).join(",")});`);
  }
}
out.push("COMMIT;");
process.stdout.write(out.join("\n") + "\n");
