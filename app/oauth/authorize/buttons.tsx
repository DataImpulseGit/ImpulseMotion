"use client";

import { useState } from "react";
import { decide } from "./decide";

export function AuthorizeButtons({ query }: { query: Record<string, string> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go(allow: boolean) {
    setBusy(true);
    setError(null);
    try {
      const { url } = await decide(query, allow);
      window.location.assign(url);
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : "échec, réessayez");
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={() => go(true)} className="flex-1 px-4 py-2.5 rounded-lg text-sm font-medium bg-ui-accent text-ui-on-accent hover:brightness-110 disabled:opacity-60">{busy ? "…" : "Autoriser"}</button>
        <button type="button" disabled={busy} onClick={() => go(false)} className="px-4 py-2.5 rounded-lg text-sm font-medium border border-ui-line text-ui-fg2 hover:text-ui-fg">Refuser</button>
      </div>
      {error && <p className="text-xs text-rose-500">{error}</p>}
    </div>
  );
}
