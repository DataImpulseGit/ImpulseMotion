/**
 * Sign-in history — the address of every successful sign-in is kept and
 * compared with the addresses the account was already seen from.
 *
 * A sign-in from an address never seen for this account is marked `unusual`
 * and written to the server log. It is NOT refused: people change network
 * (office, home, phone) all day. Never throws: when the database cannot be
 * written, sign-in works as before.
 */

import { prisma } from "@/lib/prisma";
import { clientIp } from "@/lib/login-throttle";

/** Pure: an address is unusual when the account has a history and this address is not in it. */
export function isUnusual(knownIps: readonly (string | null)[], ip: string | null): boolean {
  if (!ip) return false;
  const known = knownIps.filter((k): k is string => !!k);
  return known.length > 0 && !known.includes(ip);
}

/** The address of the request being served (route handler of the sign-in), or null. */
export async function requestIp(): Promise<string | null> {
  try {
    const { headers } = await import("next/headers");
    return clientIp(await headers());
  } catch {
    return null;
  }
}

export async function recordSignIn(userId: string, ip: string | null, provider: string): Promise<void> {
  try {
    const known = await prisma.loginEvent.findMany({ where: { userId, ip: { not: null } }, distinct: ["ip"], select: { ip: true } });
    const unusual = isUnusual(known.map((k) => k.ip), ip);
    await prisma.loginEvent.create({ data: { userId, ip, provider, unusual } });
    if (unusual) console.warn(`[login-history] connexion depuis une adresse inhabituelle (compte ${userId}, ${provider})`);
  } catch (e) {
    console.error("[login-history] not recorded", e);
  }
}
