/** RFC 9728: the ImpulseMotion MCP server (/api/mcp) is protected by this site's OAuth (lib/mcp-server-auth.ts). */
import { NextResponse } from "next/server";
import { CORS_HEADERS, protectedResourceMetadata, publicOrigin } from "@/lib/mcp-server-auth";

export function GET(req: Request) {
  return NextResponse.json(protectedResourceMetadata(publicOrigin(req)), { headers: { ...CORS_HEADERS, "Cache-Control": "public, max-age=300" } });
}
export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}
