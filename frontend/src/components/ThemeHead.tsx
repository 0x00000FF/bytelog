"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { themeCss, type SiteTheme } from "@/lib/theme-engine";

/**
 * Pages the theme never touches: the admin area (where installs and safe mode are decided — a
 * theme must not be able to hide a warning there) and signing in. They are drawn by the core alone.
 */
const CORE_ONLY = /^\/(?:[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*\/)?(admin|login|register|verify-email|setup)(\/|$)/;
export const useCoreOnly = () => CORE_ONLY.test(usePathname() ?? "");

/**
 * The site theme's look: its variables (values checked in lib/theme-engine; `:root:root` outranks
 * globals.css's `:root`) and its own stylesheet from this site. Plain elements, not hoisted ones,
 * so they leave with the page when the reader moves into the admin area.
 */
export function ThemeStyles({ theme }: { theme: SiteTheme }) {
  if (useCoreOnly()) return null;
  return (
    <>
      <style id="site-theme-vars">{themeCss(theme).replace(/^:root/, ":root:root")}</style>
      {theme.style && <link rel="stylesheet" href={theme.style} />}
    </>
  );
}

/** A region the theme's template draws, or the core's own on core-only pages. */
export function ThemedRegion({ themed, core }: { themed: React.ReactNode; core: React.ReactNode }) {
  return <>{useCoreOnly() ? core : themed}</>;
}

/**
 * The theme's widgets (custom elements its templates use): its module from this site, checked
 * against its SRI hash, loaded once after the page is interactive — never on core-only pages.
 */
export function ThemeScript({ src, integrity }: { src: string; integrity: string }) {
  const coreOnly = useCoreOnly();
  useEffect(() => {
    if (coreOnly || document.querySelector(`script[data-theme-script="${CSS.escape(src)}"]`)) return;
    const s = document.createElement("script");
    s.type = "module";
    s.src = src;
    s.integrity = integrity;
    s.dataset.themeScript = src;
    document.head.appendChild(s);
  }, [src, integrity, coreOnly]);
  return null;
}
