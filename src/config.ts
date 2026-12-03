export type AuthMode = "builtin" | "jwt" | "none";

export interface Config {
  port: number;
  host: string;
  /** Public URL of this server, e.g. https://mcp.example.com. Used for OAuth metadata. */
  publicUrl: URL;
  databaseUrl: string;
  knowledgePath: string;
  maxRows: number;
  queryTimeoutMs: number;
  auth: {
    mode: AuthMode;
    /** builtin mode: "user:password,user2:password2" */
    users: Map<string, string>;
    /** jwt mode: external identity provider */
    issuer?: string;
    jwksUrl?: string;
    audience?: string;
    requiredScope: string;
  };
}

function parseUsers(raw: string | undefined): Map<string, string> {
  const users = new Map<string, string>();
  for (const pair of (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const i = pair.indexOf(":");
    if (i <= 0) throw new Error(`AUTH_USERS entry "${pair}" must look like user:password`);
    users.set(pair.slice(0, i), pair.slice(i + 1));
  }
  return users;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 3000);
  const mode = (env.AUTH_MODE ?? "builtin") as AuthMode;
  if (!["builtin", "jwt", "none"].includes(mode)) throw new Error(`Unknown AUTH_MODE "${mode}"`);

  const users = parseUsers(env.AUTH_USERS);
  if (mode === "builtin" && users.size === 0) {
    throw new Error("AUTH_MODE=builtin needs AUTH_USERS, e.g. AUTH_USERS=demo:change-me");
  }
  if (mode === "jwt" && (!env.OAUTH_ISSUER || !env.OAUTH_JWKS_URL)) {
    throw new Error("AUTH_MODE=jwt needs OAUTH_ISSUER and OAUTH_JWKS_URL");
  }

  return {
    port,
    host: env.HOST ?? "0.0.0.0",
    publicUrl: new URL(env.PUBLIC_URL ?? `http://localhost:${port}`),
    databaseUrl: env.DATABASE_URL ?? "sqlite:data/demo.sqlite",
    knowledgePath: env.KNOWLEDGE_PATH ?? "knowledge/knowledge.yaml",
    maxRows: Number(env.MAX_ROWS ?? 200),
    queryTimeoutMs: Number(env.QUERY_TIMEOUT_MS ?? 5000),
    auth: {
      mode,
      users,
      issuer: env.OAUTH_ISSUER,
      jwksUrl: env.OAUTH_JWKS_URL,
      audience: env.OAUTH_AUDIENCE,
      requiredScope: env.OAUTH_SCOPE ?? "sql:read",
    },
  };
}
