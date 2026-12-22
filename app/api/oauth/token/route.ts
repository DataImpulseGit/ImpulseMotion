/** POST /api/oauth/token — authorization_code (+ PKCE) and refresh_token grants of the MCP server (lib/mcp-server-auth.ts). */
import { NextResponse } from "next/server";
import { CORS_HEADERS, OAuthError, exchangeToken } from "@/lib/mcp-server-auth";

export async function POST(req: Request) {
  const type = req.headers.get("content-type") ?? "";
  let form: URLSearchParams;
  if (type.includes("application/json")) {
    const j = await req.json().catch(() => ({}));
    form = new URLSearchParams(Object.entries(j ?? {}).filter(([, v]) => typeof v === "string") as Array<[string, string]>);
  } else {
    form = new URLSearchParams(await req.text());
  }
  const headers = { ...CORS_HEADERS, "Cache-Control": "no-store", Pragma: "no-cache" };
  try {
    return NextResponse.json(await exchangeToken(form), { headers });
  } catch (e) {
    if (e instanceof OAuthError) return NextResponse.json({ error: e.code, error_description: e.message }, { status: e.status, headers });
    throw e;
  }
}
export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}
