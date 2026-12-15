/**
 * Who the extension talks to: one page (Mo) and one relay. Nothing else is ever
 * contacted; the manifest says the same thing (externally_connectable and the
 * CSP's connect-src), a test keeps the two in step.
 */
export const APP_ORIGIN = "https://impulsemotion.ai";
export const RELAY_HOST = "72-62-29-196.sslip.io";
export const MO_URL = `${APP_ORIGIN}/mo`;

/** The address handed over by the Mo page is taken only if it is this relay's bridge, in wss. */
export function relayAddressOk(raw) {
  try {
    const u = new URL(String(raw));
    return u.protocol === "wss:" && u.host === RELAY_HOST && u.pathname === "/browser/bridge" && !u.search && !u.hash && !u.username && !u.password;
  } catch { return false; }
}

/** Only Mo itself, as the main page of a tab: never a frame, another site, or another extension. */
export function senderIsMo(sender) {
  return !!sender && sender.origin === APP_ORIGIN && !!sender.tab && sender.frameId === 0;
}
