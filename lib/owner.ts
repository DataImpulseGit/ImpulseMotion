/**
 * The owner of the installation: who repairs the server's own connections.
 * Narrower than an admin (several people of the agency are), so a name list:
 * OWNER_EMAILS (comma separated) replaces the default.
 */
const DEFAULT_OWNERS = "melvin@impulse-analytics.com";

export function ownerEmails(raw = process.env.OWNER_EMAILS): string[] {
  return (raw?.trim() || DEFAULT_OWNERS).split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
}

export function isOwner(session: { baseRole?: string | null; user?: { email?: string | null } | null } | null | undefined): boolean {
  const email = session?.user?.email?.trim().toLowerCase();
  return session?.baseRole === "admin" && !!email && ownerEmails().includes(email);
}
