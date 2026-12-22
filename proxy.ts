import { auth } from "@/auth";
import { NextResponse } from "next/server";
import { isRealAdminPath } from "@/lib/roles";
import { hasRoutinesAccess, isRoutinesPath } from "@/lib/routines/access-rule";

// Route surface reachable by the "client" role — the dashboard and the API it
// needs, nothing else. Everything outside redirects to /client (pages) or 403s (APIs).
const CLIENT_ALLOWED_PREFIXES = [
  "/d",
  "/client",
  "/api/dashboards",
  "/api/me/accounts",
  "/api/meta/accounts",
  "/api/media/proxy-image",
  "/api/auth",
  "/bot",
  "/api/bot",
  // Créas Go / No go: lib/gonogo.ts lets a client in only where their membership has creaReview.
  "/go-no-go",
  "/api/go-no-go",
  // Detached AI turns of the bots (follow, stop, list).
  "/api/ai/jobs",
  // Own-account management: a client must be able to change their password.
  "/settings",
  "/api/me/password",
];


export default auth((req) => {
  const { pathname } = req.nextUrl;
  const session = req.auth;

  // /api/cron and /api/ingest authenticate themselves (CRON_SECRET / bearer token).
  // /api/tiktok-verify must answer the TikTok crawler, which has no session.
  // /api/studio/media serves signed, short-lived links that Agnes AI fetches (no session): the signature is checked by the route.
  // The ImpulseMotion MCP server authenticates itself (OAuth bearer, lib/mcp-server-auth.ts): /api/mcp, its
  // discovery documents (/.well-known/), registration and token (/api/oauth/), and /oauth/authorize, which
  // sends to /login with its own callbackUrl (the redirect below would lose the request).
  // /dash-runtime.js and /vendor/ are public static scripts loaded by the sandboxed
  // iframe of a staff dashboard (opaque origin: the session cookie is not sent).
  const publicPaths = ["/s/", "/api/s/", "/login", "/api/auth", "/api/cron", "/api/ingest", "/api/ai/jobs/complete", "/api/mo/tools", "/api/tiktok-verify", "/api/mcp-oauth/callback", "/api/studio/media/", "/.well-known/", "/api/oauth/", "/oauth/", "/_next", "/favicon", "/dash-runtime.js", "/dash-catalog.js", "/vendor/"];
  // The background passes of a fabrique call themselves with the relay's bearer (checked by the route): no session there.
  const isPublic = publicPaths.some((p) => pathname.startsWith(p)) || pathname === "/api/mcp" || /^\/api\/creas\/factory\/[a-z0-9]{10,40}\/continue$/i.test(pathname);

  const isAdminPath = pathname.startsWith("/admin") || pathname.startsWith("/api/admin");
  if (isAdminPath) {
    if (!session?.userId) {
      if (pathname.startsWith("/api/")) {
        return NextResponse.json({ error: "unauthorized" }, { status: 401 });
      }
      return NextResponse.redirect(new URL("/login", req.url));
    }
    const isStaff = session.role === "admin" || session.role === "consultant";
    // People management stays with the real admins; the rest follows the applied role.
    const allowed = isRealAdminPath(pathname) ? session.baseRole === "admin" : isStaff;
    if (!allowed) {
      if (pathname.startsWith("/api/")) {
        return NextResponse.json({ error: "forbidden" }, { status: 403 });
      }
      return NextResponse.redirect(new URL("/", req.url));
    }
    return NextResponse.next();
  }

  if (isPublic) {
    return NextResponse.next();
  }

  if (!session) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    return NextResponse.redirect(new URL("/login", req.url));
  }

  // The space of the routines is closed to who has not the access (ROUTINES_ACCESS): same answer as for a
  // client elsewhere, a redirection for a page and 403 for the API. The routes check again by themselves.
  if (session.role !== "client" && isRoutinesPath(pathname) && !hasRoutinesAccess(session)) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    return NextResponse.redirect(new URL("/", req.url));
  }

  // Clients only ever see their dashboard.
  if (session.role === "client") {
    const allowed = CLIENT_ALLOWED_PREFIXES.some(
      (p) => pathname === p || pathname.startsWith(p + "/"),
    );
    if (!allowed) {
      if (pathname.startsWith("/api/")) {
        return NextResponse.json({ error: "forbidden" }, { status: 403 });
      }
      return NextResponse.redirect(new URL("/d", req.url));
    }
  }
});

export const config = {
  matcher: [
    // The exclusion names the TikTok verification file explicitly: a blanket
    // `.*\.txt` would let ANY future route ending in .txt — /api/ ones
    // included — skip the middleware entirely.
    "/((?!login|api/auth|_next/static|_next/image|favicon.ico|tiktokvWEKPzvuaeiKervgnnetgZzrGjHnHDad\\.txt).*)",
  ],
};
