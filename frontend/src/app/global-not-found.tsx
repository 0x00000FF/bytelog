import type { Metadata } from "next";
import { connection } from "next/server";
import "@fortawesome/fontawesome-svg-core/styles.css";
import "./[lang]/globals.css";
import "@/styles/mobile.css";
import "@/styles/theme-layout.css";
import { batang, dotum } from "./[lang]/fonts";
import NotFound from "./[lang]/not-found";
import { SiteFrame } from "./[lang]/layout";
import { getPack } from "@/i18n/server";
import { getTheme } from "@/lib/theme-server";
import { getSiteTheme } from "@/lib/extensions-server";
import { themeAttributes } from "@/lib/theme-engine";
import { ThemeHead } from "@/components/ThemeHead";

/**
 * Addresses no route claims, and the setup wizard's once installed (the proxy sends them to one):
 * answered at the routing level, so the status is a real 404, which a page's own notFound() can't
 * give with Cache Components (it runs after the prerendered shell went out with a 200). The same
 * page as a missing entry, in the site's frame and the visitor's language.
 *
 * Rendered per request, like every page: a shell prerendered at build time would carry scripts
 * without the request's CSP nonce, which the policy blocks.
 */
export const instant = false;
export const metadata: Metadata = { title: "404", robots: { index: false } };

export default async function GlobalNotFound() {
  await connection();
  const [pack, theme, site] = await Promise.all([getPack(), getTheme(), getSiteTheme()]);
  return (
    <html lang={pack.code} dir={pack.dir} data-theme={theme} className={`${dotum.variable} ${batang.variable}`} {...themeAttributes(site)}>
      <head><ThemeHead theme={site} /></head>
      <body>
        <SiteFrame>
          <NotFound />
        </SiteFrame>
      </body>
    </html>
  );
}
