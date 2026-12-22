"use client";

/** The menu of a client, the same on each of its pages (staff only). */

import Link from "next/link";
import { usePathname } from "next/navigation";

export function ClientTabs({ clientId }: { clientId: string }) {
  const path = usePathname();
  const tabs = [
    [`/portfolio/${clientId}`, "Fiche"],
    [`/d/${clientId}`, "Dashboard"],
    [`/go-no-go/${clientId}`, "Go / No go"],
    [`/portfolio/${clientId}/acces`, "Accès client"],
  ];
  return (
    <nav aria-label="Menu du client" className="flex gap-5 border-b border-ui-line overflow-x-auto">
      {tabs.map(([href, label]) => (
        <Link key={href} href={href} aria-current={path === href ? "page" : undefined} className={`py-2.5 -mb-px text-sm whitespace-nowrap border-b-2 transition-colors ${path === href ? "border-ui-accent text-ui-fg font-medium" : "border-transparent text-ui-fg2 hover:text-ui-fg"}`}>{label}</Link>
      ))}
    </nav>
  );
}
