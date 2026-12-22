"use client";

import { useEffect, useRef, useState } from "react";

/** The client's logo; its initials while loading and when none was found. */
export function ClientLogo({ dashboardId, name, size }: { dashboardId: string; name: string; size: number }) {
  const [ok, setOk] = useState(false);
  const ref = useRef<HTMLImageElement>(null);
  // The picture may have loaded before React attached onLoad.
  useEffect(() => { if (ref.current?.complete && ref.current.naturalWidth > 0) setOk(true); }, []);
  const initials = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
  return (
    <span aria-hidden className="relative shrink-0 inline-flex items-center justify-center rounded-lg overflow-hidden border border-ui-line bg-ui-accent-soft text-ui-accent-ink font-medium" style={{ width: size, height: size, fontSize: size * 0.36 }}>
      {initials}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={ref} src={`/api/go-no-go/${dashboardId}/logo`} alt="" loading="lazy" onLoad={() => setOk(true)} className={`absolute inset-0 w-full h-full object-cover bg-white transition-opacity ${ok ? "opacity-100" : "opacity-0"}`} />
    </span>
  );
}
