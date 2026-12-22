/** POST /api/oauth/register — dynamic client registration (RFC 7591) for the MCP server. Public clients, PKCE. */
import { NextResponse } from "next/server";
import { CORS_HEADERS, OAuthError, registerClient } from "@/lib/mcp-server-auth";

export async function POST(req: Request) {
  try {
    const out = await registerClient(await req.json().catch(() => null));
    return NextResponse.json(out, { status: 201, headers: CORS_HEADERS });
  } catch (e) {
    if (e instanceof OAuthError) return NextResponse.json({ error: e.code, error_description: e.message }, { status: e.status, headers: CORS_HEADERS });
    throw e;
  }
}
export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}
