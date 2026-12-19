import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import "@fortawesome/fontawesome-svg-core/styles.css";
import "./globals.css";
import { batang, dotum } from "./fonts";
import { HeaderNav } from "@/components/HeaderNav";
import { SearchBox, SearchBoxFallback } from "@/components/SearchBox";
import { VisitTracker } from "@/components/VisitTracker";
import { Icon, faFeather } from "@/components/icons";
import { I18nProvider } from "@/i18n/client";
import { LOCALES } from "@/i18n/config";
import { MESSAGES } from "@/i18n/messages";
import { getLocale } from "@/i18n/server";
import { SITE_NAME, SITE_URL, ogBase } from "@/lib/site";
import { ConfirmProvider } from "@/components/ConfirmDialog";

export function generateStaticParams() {
  return LOCALES.map((lang) => ({ lang }));
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  return {
    metadataBase: SITE_URL,
    title: { default: SITE_NAME, template: `%s · ${SITE_NAME}` },
    description: SITE_NAME,
    openGraph: { ...ogBase(locale), type: "website" },
    twitter: { card: "summary" },
  };
}

export default async function RootLayout({ children }: LayoutProps<"/[lang]">) {
  const locale = await getLocale();
  return (
    <html lang={locale} className={`${dotum.variable} ${batang.variable}`}>
      <body>
        <I18nProvider locale={locale} messages={MESSAGES[locale]}>
          <ConfirmProvider>
            <Suspense fallback={null}>
              <VisitTracker />
            </Suspense>
            <header className="site-header">
              <div className="container header-inner">
                <Link href="/" className="brand">
                  <Icon icon={faFeather} /> bytelog
                </Link>
                <Suspense fallback={<SearchBoxFallback />}>
                  <SearchBox />
                </Suspense>
                <Suspense fallback={<nav className="nav" />}>
                  <HeaderNav />
                </Suspense>
              </div>
            </header>
            {children}
          </ConfirmProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
