import { PostgresDatabase } from "./postgres.js";
import { SqliteDatabase } from "./sqlite.js";
import type { SqlDatabase } from "./types.js";

export type { SqlDatabase } from "./types.js";

/** DATABASE_URL is either `sqlite:path/to/file.sqlite` or a `postgres://` connection string. */
export function openDatabase(url: string): SqlDatabase {
  if (url.startsWith("sqlite:")) return new SqliteDatabase(url.slice("sqlite:".length));
  if (url.startsWith("postgres://") || url.startsWith("postgresql://")) return new PostgresDatabase(url);
  throw new Error(`Unsupported DATABASE_URL "${url}". Use sqlite:<file> or postgres://...`);
}
