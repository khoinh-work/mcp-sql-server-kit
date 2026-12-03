import { createRemoteJWKSet, jwtVerify } from "jose";
import type { OAuthTokenVerifier } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

/**
 * Verifies access tokens issued by an external identity provider (Auth0, Keycloak, Entra ID,
 * Okta, ...) using its public JWKS. In this mode the MCP server is only a resource server.
 */
export class JwtVerifier implements OAuthTokenVerifier {
  private jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(
    private issuer: string,
    jwksUrl: string,
    private audience?: string,
  ) {
    this.jwks = createRemoteJWKSet(new URL(jwksUrl));
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    try {
      const { payload } = await jwtVerify(token, this.jwks, { issuer: this.issuer, audience: this.audience });
      const scopes =
        typeof payload.scope === "string" ? payload.scope.split(" ").filter(Boolean) : Array.isArray(payload.scp) ? (payload.scp as string[]) : [];
      const aud = Array.isArray(payload.aud) ? payload.aud[0] : payload.aud;
      return {
        token,
        clientId: String(payload.azp ?? payload.client_id ?? payload.sub ?? "unknown"),
        scopes,
        expiresAt: payload.exp,
        resource: aud && /^https?:\/\//.test(aud) ? new URL(aud) : undefined,
        extra: { user: payload.sub },
      };
    } catch (e) {
      throw new InvalidTokenError(`Invalid token: ${(e as Error).message}`);
    }
  }
}
