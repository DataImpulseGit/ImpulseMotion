/** RFC 8414: endpoints of this site's OAuth server, used by Claude to connect to /api/mcp. */
import { NextResponse } from "next/server";
import { CORS_HEADERS, authorizationServerMetadata, publicOrigin } from "@/lib/mcp-server-auth";

export function GET(req: Request) {
  return NextResponse.json(authorizationServerMetadata(publicOrigin(req)), { headers: { ...CORS_HEADERS, "Cache-Control": "public, max-age=300" } });
}
export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}
