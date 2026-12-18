"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * Reports each page view to the access log. The external referrer is sent with the first view only;
 * later views are navigations inside the site. Admin pages are not recorded.
 */
export function VisitTracker() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const first = useRef(true);

  useEffect(() => {
    if (pathname.startsWith("/admin")) return;
    const referrer = first.current ? document.referrer || null : null;
    first.current = false;
    void fetch("/api/visits", {
      method: "POST",
      keepalive: true,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Bytelog-Request": "1" },
      body: JSON.stringify({ path: search ? `${pathname}?${search}` : pathname, referrer }),
    }).catch(() => {});
  }, [pathname, search]);

  return null;
}
