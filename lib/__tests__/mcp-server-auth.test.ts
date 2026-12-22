import { describe, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { pkceMatches, redirectUriAllowed, authorizationServerMetadata, protectedResourceMetadata, publicOrigin } from "@/lib/mcp-server-auth";

describe("OAuth du serveur MCP", () => {
  it("PKCE S256", () => {
    const verifier = "a".repeat(50);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(pkceMatches(verifier, challenge)).toBe(true);
    expect(pkceMatches("b".repeat(50), challenge)).toBe(false);
    expect(pkceMatches("court", challenge)).toBe(false);
  });
  it("adresses de retour : https, ou le loopback en http", () => {
    expect(redirectUriAllowed("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(redirectUriAllowed("http://localhost:33418/callback")).toBe(true);
    expect(redirectUriAllowed("http://127.0.0.1:5000/cb")).toBe(true);
    expect(redirectUriAllowed("http://evil.tld/cb")).toBe(false);
    expect(redirectUriAllowed("javascript:alert(1)")).toBe(false);
    expect(redirectUriAllowed("https://u:p@claude.ai/cb")).toBe(false);
  });
  it("métadonnées cohérentes avec /api/mcp", () => {
    const o = "https://impulsemotion.ai";
    expect(protectedResourceMetadata(o)).toMatchObject({ resource: `${o}/api/mcp`, authorization_servers: [o] });
    expect(authorizationServerMetadata(o)).toMatchObject({ issuer: o, code_challenge_methods_supported: ["S256"], token_endpoint: `${o}/api/oauth/token` });
  });
  it("origine publique derrière Vercel", () => {
    const req = new Request("http://internal/x", { headers: { "x-forwarded-host": "impulsemotion.ai", "x-forwarded-proto": "https" } });
    expect(publicOrigin(req)).toBe("https://impulsemotion.ai");
  });
});
