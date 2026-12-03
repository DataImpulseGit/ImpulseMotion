"use client";
import { useSyncExternalStore } from "react";

/**
 * Kind of the dashboard currently open on /d/[id], shared with the sidebar.
 * Both kinds live under /d/[id], so the path alone cannot tell which entry to
 * highlight: « Mes dashboards » for a consultant dashboard, « Dashboards client » otherwise.
 */
let current: string | null = null;
const listeners = new Set<() => void>();

export function setOpenDashboardKind(kind: string | null) {
  if (current === kind) return;
  current = kind;
  listeners.forEach((l) => l());
}

export function useOpenDashboardKind(): string | null {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => current,
    () => null,
  );
}
