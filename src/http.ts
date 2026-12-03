import express, { type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { mcpAuthRouter, mcpAuthMetadataRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import type { OAuthMetadata } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Config } from "./config.js";
import { createMcpServer, type ServerDeps } from "./server.js";
import { BuiltinAuthProvider, loginPage } from "./auth/builtin.js";
import { JwtVerifier } from "./auth/jwt.js";

export async function createApp(config: Config, deps: ServerDeps) {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  const mcpUrl = new URL("/mcp", config.publicUrl);
  const scopes = [config.auth.requiredScope];
  let bearer: express.RequestHandler | undefined;

  if (config.auth.mode === "builtin") {
    const provider = new BuiltinAuthProvider(config.auth.users, scopes);
    // Authorization server endpoints + both metadata documents (RFC 8414 and RFC 9728).
    app.use(
      mcpAuthRouter({
        provider,
        issuerUrl: config.publicUrl,
        resourceServerUrl: mcpUrl,
        scopesSupported: scopes,
        resourceName: "mcp-sql-server-kit",
      }),
    );
    app.post("/login", express.urlencoded({ extended: false }), (req: Request, res: Response) => {
      const { request_id = "", username = "", password = "" } = req.body ?? {};
      const out = provider.completeLogin(String(request_id), String(username), String(password));
      if ("redirect" in out) return res.redirect(302, out.redirect);
      res.status(400).type("html").send(loginPage(String(request_id), "Your AI client", "/login", out.error));
    });
    bearer = requireBearerAuth({
      verifier: provider,
      requiredScopes: scopes,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
      expectedResource: mcpUrl,
    });
  } else if (config.auth.mode === "jwt") {
    const issuer = config.auth.issuer!;
    const metaRes = await fetch(new URL("/.well-known/openid-configuration", issuer.endsWith("/") ? issuer : issuer + "/"));
    if (!metaRes.ok) throw new Error(`Could not load OIDC metadata from ${issuer}: HTTP ${metaRes.status}`);
    const oauthMetadata = (await metaRes.json()) as OAuthMetadata;
    app.use(mcpAuthMetadataRouter({ oauthMetadata, resourceServerUrl: mcpUrl, scopesSupported: scopes, resourceName: "mcp-sql-server-kit" }));
    bearer = requireBearerAuth({
      verifier: new JwtVerifier(issuer, config.auth.jwksUrl!, config.auth.audience),
      requiredScopes: scopes,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
    });
  } else {
    console.warn("AUTH_MODE=none: the /mcp endpoint is open to anyone who can reach it. Use only on localhost.");
  }

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });

  // Stateless Streamable HTTP: a fresh server + transport per request. Simple to scale horizontally.
  const handle = async (req: Request, res: Response) => {
    const server = createMcpServer(deps);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error("MCP request failed:", e);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
    }
  };
  const guards = bearer ? [bearer] : [];
  app.post("/mcp", ...guards, express.json({ limit: "1mb" }), handle);
  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed (stateless server)" }, id: null });
  };
  app.get("/mcp", methodNotAllowed);
  app.delete("/mcp", methodNotAllowed);

  return app;
}
