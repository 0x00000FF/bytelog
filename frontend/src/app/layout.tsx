import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import "@fortawesome/fontawesome-svg-core/styles.css";
import "./globals.css";
import { batang, dotum } from "./fonts";
import { HeaderNav } from "@/components/HeaderNav";
import { SearchBox, SearchBoxFallback } from "@/components/SearchBox";
import { Sidebar } from "@/components/Sidebar";
import { VisitTracker } from "@/components/VisitTracker";
import { Icon, faFeather } from "@/components/icons";

export const metadata: Metadata = {
  title: { default: "bytelog", template: "%s · bytelog" },
  description: "bytelog",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko" className={`${dotum.variable} ${batang.variable}`}>
      <body>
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
        <div className="container layout">
          <main className="content">{children}</main>
          <aside className="sidebar" aria-label="둘러보기">
            <Suspense fallback={null}>
              <Sidebar />
            </Suspense>
          </aside>
        </div>
      </body>
    </html>
  );
}
