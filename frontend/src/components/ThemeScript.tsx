"use client";

import { useEffect } from "react";

/**
 * The theme's widgets (custom elements its templates use): its module from this site, checked
 * against its SRI hash, loaded once after the page is interactive.
 */
export function ThemeScript({ src, integrity }: { src: string; integrity: string }) {
  useEffect(() => {
    if (document.querySelector(`script[data-theme-script="${CSS.escape(src)}"]`)) return;
    const s = document.createElement("script");
    s.type = "module";
    s.src = src;
    s.integrity = integrity;
    s.dataset.themeScript = src;
    document.head.appendChild(s);
  }, [src, integrity]);
  return null;
}
