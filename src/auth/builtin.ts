import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import type { Response } from "express";
import type { OAuthServerProvider, AuthorizationParams } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokens, OAuthTokenRevocationRequest } from "@modelcontextprotocol/sdk/shared/auth.js";
import { InvalidGrantError, InvalidRequestError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

/**
 * A small, self-contained OAuth 2.1 authorization server for demos and single-team deployments:
 * dynamic client registration, authorization code + PKCE, refresh token rotation, revocation.
 *
 * State lives in memory, so a restart signs everyone out. For production, point the server at
 * your real identity provider instead (AUTH_MODE=jwt) - the MCP side does not change.
 */

const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_S = 30 * 24 * 60 * 60;
const CODE_TTL_MS = 5 * 60 * 1000;
const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;

const newToken = () => randomBytes(32).toString("base64url");
const nowS = () => Math.floor(Date.now() / 1000);

interface Pending {
  clientId: string;
  params: AuthorizationParams;
  createdAt: number;
  failedAttempts: number;
}
interface Code {
  clientId: string;
  user: string;
  params: AuthorizationParams;
  expiresAt: number;
}
interface Grant {
  clientId: string;
  user: string;
  scopes: string[];
  resource?: string;
  expiresAt: number;
}

class MemoryClients implements OAuthRegisteredClientsStore {
  private clients = new Map<string, OAuthClientInformationFull>();
  getClient(id: string) {
    return this.clients.get(id);
  }
  registerClient(client: OAuthClientInformationFull) {
    this.clients.set(client.client_id, client);
    return client;
  }
}

function sameSecret(a: string, b: string): boolean {
  // Hash first so lengths match and the comparison is constant-time.
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export class BuiltinAuthProvider implements OAuthServerProvider {
  readonly clientsStore = new MemoryClients();
  private pending = new Map<string, Pending>();
  private codes = new Map<string, Code>();
  private access = new Map<string, Grant>();
  private refresh = new Map<string, Grant>();

  constructor(
    private users: Map<string, string>,
    private defaultScopes: string[],
    private loginPath = "/login",
  ) {}

  /** Step 1: the client sends the user here. We show a sign-in form tied to a server-side request id. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    this.gc();
    const requestId = newToken();
    this.pending.set(requestId, { clientId: client.client_id, params, createdAt: Date.now(), failedAttempts: 0 });
    res.status(200).type("html").send(loginPage(requestId, client.client_name ?? client.client_id, this.loginPath));
  }

  /** Step 2: the sign-in form posts here (wired up in http.ts). Returns where to redirect the browser. */
  completeLogin(requestId: string, user: string, password: string): { redirect: string } | { error: string } {
    const p = this.pending.get(requestId);
    if (!p || Date.now() - p.createdAt > PENDING_TTL_MS) return { error: "This sign-in link has expired. Start again from your AI client." };
    const expected = this.users.get(user);
    if (expected === undefined || !sameSecret(password, expected)) {
      if (++p.failedAttempts >= MAX_ATTEMPTS) this.pending.delete(requestId);
      return { error: "Wrong username or password." };
    }

    this.pending.delete(requestId);
    const code = newToken();
    this.codes.set(code, { clientId: p.clientId, user, params: p.params, expiresAt: Date.now() + CODE_TTL_MS });
    const target = new URL(p.params.redirectUri);
    target.searchParams.set("code", code);
    if (p.params.state !== undefined) target.searchParams.set("state", p.params.state);
    return { redirect: target.href };
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const c = this.codes.get(authorizationCode);
    if (!c || c.clientId !== client.client_id) throw new InvalidGrantError("Invalid authorization code");
    return c.params.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const c = this.codes.get(authorizationCode);
    this.codes.delete(authorizationCode); // single use, even on failure
    if (!c || c.clientId !== client.client_id) throw new InvalidGrantError("Invalid authorization code");
    if (c.expiresAt < Date.now()) throw new InvalidGrantError("Authorization code expired");
    if (redirectUri && redirectUri !== c.params.redirectUri) throw new InvalidGrantError("redirect_uri does not match");
    const res = resource?.href ?? c.params.resource?.href;
    if (resource && c.params.resource && resource.href !== c.params.resource.href) throw new InvalidRequestError("resource does not match");
    const scopes = c.params.scopes?.length ? c.params.scopes : this.defaultScopes;
    return this.issue({ clientId: client.client_id, user: c.user, scopes, resource: res });
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const g = this.refresh.get(refreshToken);
    if (!g || g.clientId !== client.client_id || g.expiresAt < nowS()) throw new InvalidGrantError("Invalid refresh token");
    if (scopes?.some((s) => !g.scopes.includes(s))) throw new InvalidGrantError("Cannot widen scopes on refresh");
    this.refresh.delete(refreshToken); // rotation
    return this.issue({ ...g, scopes: scopes?.length ? scopes : g.scopes, resource: resource?.href ?? g.resource });
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const g = this.access.get(token);
    if (!g || g.expiresAt < nowS()) throw new InvalidTokenError("Invalid or expired access token");
    return {
      token,
      clientId: g.clientId,
      scopes: g.scopes,
      expiresAt: g.expiresAt,
      resource: g.resource ? new URL(g.resource) : undefined,
      extra: { user: g.user },
    };
  }

  async revokeToken(_client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    this.access.delete(request.token);
    this.refresh.delete(request.token);
  }

  private issue(g: Omit<Grant, "expiresAt">): OAuthTokens {
    const accessToken = newToken();
    const refreshToken = newToken();
    this.access.set(accessToken, { ...g, expiresAt: nowS() + ACCESS_TTL_S });
    this.refresh.set(refreshToken, { ...g, expiresAt: nowS() + REFRESH_TTL_S });
    return { access_token: accessToken, token_type: "bearer", expires_in: ACCESS_TTL_S, refresh_token: refreshToken, scope: g.scopes.join(" ") };
  }

  private gc() {
    const now = Date.now();
    for (const [k, p] of this.pending) if (now - p.createdAt > PENDING_TTL_MS) this.pending.delete(k);
    for (const [k, c] of this.codes) if (c.expiresAt < now) this.codes.delete(k);
    for (const [k, g] of this.access) if (g.expiresAt < nowS()) this.access.delete(k);
  }
}

export function loginPage(requestId: string, clientName: string, action: string, error?: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in - mcp-sql-server-kit</title>
<style>body{font:16px system-ui,sans-serif;background:#f6f7f9;display:grid;place-items:center;min-height:100vh;margin:0}
form{background:#fff;padding:2rem;border-radius:12px;box-shadow:0 2px 12px #0001;width:min(340px,90vw)}
h1{font-size:1.2rem;margin:0 0 .25rem}p{color:#555;margin:0 0 1.25rem;font-size:.9rem}
label{display:block;font-size:.85rem;margin:.75rem 0 .25rem}input{width:100%;padding:.6rem;border:1px solid #ccd;border-radius:8px;box-sizing:border-box}
button{margin-top:1.25rem;width:100%;padding:.7rem;border:0;border-radius:8px;background:#1f5eff;color:#fff;font-weight:600;cursor:pointer}
.err{color:#b00020}</style></head><body>
<form method="post" action="${esc(action)}">
<h1>Sign in</h1><p><strong>${esc(clientName)}</strong> wants read-only access to the database.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<input type="hidden" name="request_id" value="${esc(requestId)}">
<label for="u">Username</label><input id="u" name="username" autocomplete="username" required>
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Allow access</button></form></body></html>`;
}
