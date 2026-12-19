import type { Metadata } from "next";
import { Suspense } from "react";
import "@fortawesome/fontawesome-svg-core/styles.css";
import "./[lang]/globals.css";
import "@/styles/mobile.css";
import { batang, dotum } from "./[lang]/fonts";
import NotFound from "./[lang]/not-found";
import { SiteFrame } from "./[lang]/layout";
import { getLocale } from "@/i18n/server";

/**
 * Addresses no route claims, and the setup wizard's once installed (the proxy sends them to one):
 * answered at the routing level, so the status is a real 404, which a page's own notFound() can't
 * give with Cache Components (it runs after the prerendered shell went out with a 200). The same
 * page as a missing entry, in the site's frame; what depends on the request (its language, the
 * site's name) streams in.
 */
export const metadata: Metadata = { title: "404", robots: { index: false } };

async function InLanguage({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  return <div lang={locale} style={{ display: "contents" }}>{children}</div>;
}

export default function GlobalNotFound() {
  return (
    <html className={`${dotum.variable} ${batang.variable}`}>
      <body>
        <Suspense fallback={null}>
          <InLanguage>
            <SiteFrame>
              <NotFound />
            </SiteFrame>
          </InLanguage>
        </Suspense>
      </body>
    </html>
  );
}
