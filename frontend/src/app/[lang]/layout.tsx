import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import "@fortawesome/fontawesome-svg-core/styles.css";
import "./globals.css";
import "@/styles/mobile.css";
import { batang, dotum } from "./fonts";
import { HeaderNav } from "@/components/HeaderNav";
import { LanguageMenu } from "@/components/LanguageMenu";
import { ThemeMenu } from "@/components/ThemeMenu";
import { SearchBox, SearchBoxFallback } from "@/components/SearchBox";
import { VisitTracker } from "@/components/VisitTracker";
import { Icon, faFeather } from "@/components/icons";
import { I18nProvider } from "@/i18n/client";
import { BUILTIN_LOCALES } from "@/i18n/config";
import { getMessages, getPacks } from "@/i18n/load";
import { getLocale, getPack } from "@/i18n/server";
import { getSite, ogBase, siteIconUrl, siteUrl } from "@/lib/site";
import { getTheme } from "@/lib/theme-server";
import { ConfirmProvider } from "@/components/ConfirmDialog";
import { ExternalLinkGuard } from "@/components/ExternalLinkGuard";

/**
 * Every page renders per request: its scripts carry the request's CSP nonce (the proxy sets it),
 * which a prerendered shell could not. Data stays cached ("use cache" in lib/site, lib/feed).
 */
export const instant = false;

/** Edge to edge on phones with a notch; the page keeps clear of it with env(safe-area-inset-*). */
export const viewport: Viewport = { viewportFit: "cover" };

/** The built-in packs; the admin's own are rendered on request like everything else. */
export function generateStaticParams() {
  return BUILTIN_LOCALES.map((lang) => ({ lang }));
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  const [site, base, og] = await Promise.all([getSite(), siteUrl(), ogBase(locale)]);
  return {
    metadataBase: base,
    title: { default: site.name, template: `%s · ${site.name}` },
    description: site.description || site.name,
    openGraph: { ...og, type: "website" },
    twitter: { card: "summary" },
    icons: {
      icon: [
        { url: siteIconUrl("icon-32.png", site.iconVersion), sizes: "32x32", type: "image/png" },
        { url: siteIconUrl("icon-192.png", site.iconVersion), sizes: "192x192", type: "image/png" },
      ],
      apple: [{ url: siteIconUrl("apple-touch-icon.png", site.iconVersion), sizes: "180x180", type: "image/png" }],
      shortcut: [{ url: siteIconUrl("favicon.ico", site.iconVersion) }],
    },
    manifest: `/manifest.webmanifest${site.iconVersion ? `?v=${encodeURIComponent(site.iconVersion)}` : ""}`,
    alternates: {
      types: {
        "application/rss+xml": [{ url: "/rss.xml", title: site.name }],
        "application/atom+xml": [{ url: "/atom.xml", title: site.name }],
      },
    },
  };
}

/** What every page sits in: providers and the header. Also the global 404 page's (app/global-not-found). */
export async function SiteFrame({ children }: { children: React.ReactNode }) {
  await connection();
  const [locale, site, { packs }, theme] = await Promise.all([getLocale(), getSite(), getPacks(), getTheme()]);
  return (
    <I18nProvider locale={locale} messages={await getMessages(locale)} packs={packs}>
      <ConfirmProvider>
        <Suspense fallback={null}>
          <VisitTracker />
        </Suspense>
        <header className="site-header">
          <div className="container header-inner">
            <div className="header-start">
              <Link href="/" className="brand">
                <Icon icon={faFeather} /> {site.name}
              </Link>
              <div className="header-prefs">
                <LanguageMenu />
                <ThemeMenu theme={theme} />
              </div>
            </div>
            <Suspense fallback={<SearchBoxFallback />}>
              <SearchBox />
            </Suspense>
            <Suspense fallback={<nav className="nav" />}>
              <HeaderNav />
            </Suspense>
          </div>
        </header>
        {children}
        <ExternalLinkGuard />
      </ConfirmProvider>
    </I18nProvider>
  );
}

export default async function RootLayout({ children }: LayoutProps<"/[lang]">) {
  const [pack, theme] = await Promise.all([getPack(), getTheme()]);
  return (
    <html lang={pack.code} dir={pack.dir} data-theme={theme} className={`${dotum.variable} ${batang.variable}`}>
      <body>
        <SiteFrame>{children}</SiteFrame>
      </body>
    </html>
  );
}
