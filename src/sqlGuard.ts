/**
 * First line of defence for model-written SQL. It is deliberately conservative and is NOT the
 * only protection: both database adapters also enforce read-only access at the engine level.
 * The guard exists to give the model a clear, early error message it can correct from.
 */

const FORBIDDEN = [
  "insert", "update", "delete", "merge", "upsert",
  "create", "alter", "drop", "truncate", "rename",
  "grant", "revoke", "attach", "detach", "pragma", "vacuum", "reindex", "analyze",
  "copy", "call", "exec", "execute", "do", "lock", "set", "reset", "listen", "notify",
  "into", // SELECT ... INTO creates a table in Postgres
];

const FORBIDDEN_FUNCTIONS = ["pg_sleep", "pg_read_file", "pg_read_binary_file", "lo_import", "lo_export", "dblink", "load_extension"];

export type GuardResult = { ok: true; sql: string } | { ok: false; reason: string };

/** Replace string literals, quoted identifiers and comments with spaces so keyword checks can't be fooled by them. */
export function stripLiteralsAndComments(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      out += " ";
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
      i += 2;
      out += " ";
    } else if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      i++;
      while (i < sql.length) {
        if (sql[i] === quote && sql[i + 1] === quote) i += 2;
        else if (sql[i] === quote) break;
        else i++;
      }
      i++;
      out += quote === "'" ? " '' " : ' "x" ';
    } else if (ch === "$" && /[A-Za-z0-9_]*\$/.test(sql.slice(i + 1, i + 64))) {
      // Postgres dollar-quoted string: $tag$ ... $tag$
      const tag = sql.slice(i, sql.indexOf("$", i + 1) + 1);
      const end = sql.indexOf(tag, i + tag.length);
      i = end === -1 ? sql.length : end + tag.length;
      out += " '' ";
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

export function guardSql(input: string): GuardResult {
  const sql = input.trim().replace(/;\s*$/, "");
  if (!sql) return { ok: false, reason: "The query is empty." };

  const bare = stripLiteralsAndComments(sql);
  if (bare.includes(";")) return { ok: false, reason: "Send exactly one statement (no ';' in the middle)." };

  const lower = bare.toLowerCase();
  const first = lower.match(/^\s*\(?\s*([a-z]+)/)?.[1];
  if (first !== "select" && first !== "with") {
    return { ok: false, reason: "Only SELECT queries (optionally starting with WITH) are allowed." };
  }

  const words = new Set(lower.match(/[a-z_]+/g) ?? []);
  for (const w of FORBIDDEN) {
    if (words.has(w)) return { ok: false, reason: `The keyword "${w.toUpperCase()}" is not allowed: this server is read-only.` };
  }
  for (const f of FORBIDDEN_FUNCTIONS) {
    if (words.has(f)) return { ok: false, reason: `The function "${f}" is not allowed.` };
  }
  return { ok: true, sql };
}
