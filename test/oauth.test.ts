import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { loadConfig } from "../src/config.js";
import { SqliteDatabase } from "../src/db/sqlite.js";
import { loadKnowledge } from "../src/knowledge.js";
import { createApp } from "../src/http.js";

// Full OAuth 2.1 flow as a real MCP client performs it: discovery -> registration ->
// authorize (PKCE) -> sign in -> token -> authenticated MCP call -> refresh.

let server: Server;
let base: string;
let db: SqliteDatabase;
const REDIRECT = "http://127.0.0.1:9999/callback";

beforeAll(async () => {
  db = new SqliteDatabase("data/demo.sqlite");
  const probe = loadConfig({ AUTH_MODE: "builtin", AUTH_USERS: "demo:s3cret", PORT: "0" });
  const app0 = (await import("express")).default();
  // Bind first to learn the port, then build the app with the right public URL.
  server = app0.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as AddressInfo).port;
  base = `http://localhost:${port}`;
  const config = { ...probe, port, publicUrl: new URL(base) };
  const app = await createApp(config, { db, knowledge: loadKnowledge("knowledge/knowledge.yaml"), maxRows: 20, queryTimeoutMs: 2000 });
  server.removeAllListeners("request");
  server.on("request", app);
});

afterAll(async () => {
  server.close();
  await db.close();
});

const mcp = (token: string | undefined, body: unknown) =>
  fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

describe("OAuth-protected /mcp", () => {
  it("rejects anonymous calls and points to resource metadata", async () => {
    const res = await mcp(undefined, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/mcp");
  });

  it("completes the full flow and calls a tool", async () => {
    // 1. Discovery
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(prm.resource).toBe(`${base}/mcp`);
    const asMeta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    expect(asMeta.code_challenge_methods_supported).toContain("S256");

    // 2. Dynamic client registration
    const reg = await (
      await fetch(asMeta.registration_endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "Test client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
      })
    ).json();
    expect(reg.client_id).toBeTruthy();

    // 3. Authorize with PKCE -> login page
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const authUrl = new URL(asMeta.authorization_endpoint);
    Object.entries({
      response_type: "code",
      client_id: reg.client_id,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "xyz",
      scope: "sql:read",
      resource: `${base}/mcp`,
    }).forEach(([k, v]) => authUrl.searchParams.set(k, v));
    const page = await (await fetch(authUrl)).text();
    const requestId = page.match(/name="request_id" value="([^"]+)"/)?.[1];
    expect(requestId).toBeTruthy();

    // 4. Wrong password is refused, right password redirects with a code
    const login = (password: string) =>
      fetch(`${base}/login`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ request_id: requestId!, username: "demo", password }),
      });
    expect((await login("wrong")).status).toBe(400);
    const ok = await login("s3cret");
    expect(ok.status).toBe(302);
    const cb = new URL(ok.headers.get("location")!);
    expect(cb.searchParams.get("state")).toBe("xyz");
    const code = cb.searchParams.get("code")!;

    // 5. Token exchange (bad verifier first)
    const token = (v: string) =>
      fetch(asMeta.token_endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: v, client_id: reg.client_id, redirect_uri: REDIRECT, resource: `${base}/mcp` }),
      });
    expect((await token("not-the-verifier")).status).toBe(400);
    expect((await token(verifier)).status).toBe(200);
    // Authorization codes are single use.
    expect((await token(verifier)).status).toBe(400);
  });

  it("issues tokens that work on /mcp and can be refreshed", async () => {
    const asMeta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    const reg = await (
      await fetch(asMeta.registration_endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "Test client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
      })
    ).json();
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const authUrl = new URL(asMeta.authorization_endpoint);
    Object.entries({ response_type: "code", client_id: reg.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", resource: `${base}/mcp` }).forEach(([k, v]) =>
      authUrl.searchParams.set(k, v),
    );
    const requestId = (await (await fetch(authUrl)).text()).match(/name="request_id" value="([^"]+)"/)![1];
    const loc = (
      await fetch(`${base}/login`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ request_id: requestId, username: "demo", password: "s3cret" }),
      })
    ).headers.get("location")!;
    const code = new URL(loc).searchParams.get("code")!;
    const tok = await (
      await fetch(asMeta.token_endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: REDIRECT, resource: `${base}/mcp` }),
      })
    ).json();
    expect(tok.access_token).toBeTruthy();
    expect(tok.scope).toBe("sql:read");

    const init = await mcp(tok.access_token, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    });
    expect(init.status).toBe(200);
    const call = await mcp(tok.access_token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "run_query", arguments: { sql: "SELECT COUNT(*) AS n FROM orders" } } });
    const body = await call.json();
    expect(JSON.parse(body.result.content[0].text).rows[0].n).toBe(3000);

    // Refresh token rotation: new pair works, old refresh token is dead.
    const refresh = (rt: string) =>
      fetch(asMeta.token_endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: rt, client_id: reg.client_id }),
      });
    const r1 = await refresh(tok.refresh_token);
    expect(r1.status).toBe(200);
    expect((await refresh(tok.refresh_token)).status).toBe(400);

    // Revocation
    const rev = await fetch(asMeta.revocation_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: tok.access_token, client_id: reg.client_id }),
    });
    expect(rev.status).toBe(200);
    expect((await mcp(tok.access_token, { jsonrpc: "2.0", id: 3, method: "tools/list" })).status).toBe(401);
  });
});
