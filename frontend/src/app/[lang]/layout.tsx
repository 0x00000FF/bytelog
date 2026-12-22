import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import "@fortawesome/fontawesome-svg-core/styles.css";
import "./globals.css";
import "@/styles/mobile.css";
import "@/styles/theme-layout.css";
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
import { getEditorFeatures, getPlugins, getSiteTheme } from "@/lib/extensions-server";
import { PluginRuntime } from "@/components/PluginRuntime";
import { ThemeScript, ThemeStyles, ThemedRegion } from "@/components/ThemeHead";
import { ThemeSlots } from "@/components/ThemeSlots";
import { pageBudget, renderRegion } from "@/lib/theme-templates";
import { themeAttributes } from "@/lib/theme-engine";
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
  const [locale, site, { packs }, theme, { plugins }, look, editorFeatures] = await Promise.all([getLocale(), getSite(), getPacks(), getTheme(), getPlugins(), getSiteTheme(), getEditorFeatures()]);
  const base = { site: { name: site.name, description: site.description, url: site.siteUrl ?? "" }, locale };
  const budget = pageBudget();
  const [headerTpl, footerTpl] = await Promise.all([
    renderRegion(look, "header", base, budget),
    renderRegion(look, "footer", { ...base, year: new Date().getFullYear() }, budget),
  ]);
  const brand = (
    <Link href="/" className="brand">
      <Icon icon={faFeather} /> {site.name}
    </Link>
  );
  const search = (
    <Suspense fallback={<SearchBoxFallback />}>
      <SearchBox />
    </Suspense>
  );
  const nav = (
    <Suspense fallback={<nav className="nav" />}>
      <HeaderNav />
    </Suspense>
  );
  return (
    <I18nProvider locale={locale} messages={await getMessages(locale)} packs={packs}>
      <ConfirmProvider>
        <PluginRuntime plugins={plugins} features={editorFeatures}>
        <Suspense fallback={null}>
          <VisitTracker />
        </Suspense>
        <ThemeStyles theme={look} />
        {(() => {
          const coreHeader = (
            <header className="site-header">
              <div className="container header-inner">
                <div className="header-start">
                  {brand}
                  <div className="header-prefs">
                    <LanguageMenu />
                    <ThemeMenu theme={theme} />
                  </div>
                </div>
                {search}
                {nav}
              </div>
            </header>
          );
          return headerTpl ? (
            <ThemedRegion core={coreHeader} themed={(
              <header className="site-header themed">
                <div className="container header-inner">
                  <ThemeSlots slots={{ brand, language: <LanguageMenu />, theme: <ThemeMenu theme={theme} />, search, nav }}>{headerTpl}</ThemeSlots>
                </div>
              </header>
            )} />
          ) : coreHeader;
        })()}
        {children}
        {footerTpl && <ThemedRegion core={null} themed={<footer className="site-footer themed"><div className="container">{footerTpl}</div></footer>} />}
        </PluginRuntime>
        {look.script && <ThemeScript src={look.script} integrity={look.scriptIntegrity!} />}
        <ExternalLinkGuard />
      </ConfirmProvider>
    </I18nProvider>
  );
}

export default async function RootLayout({ children }: LayoutProps<"/[lang]">) {
  const [pack, theme, site] = await Promise.all([getPack(), getTheme(), getSiteTheme()]);
  return (
    <html lang={pack.code} dir={pack.dir} data-theme={theme} className={`${dotum.variable} ${batang.variable}`} {...themeAttributes(site)}>
      <body>
        <SiteFrame>{children}</SiteFrame>
      </body>
    </html>
  );
}
