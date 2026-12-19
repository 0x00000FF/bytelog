"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";
import {
  Icon, faChartLine, faComments, faFileLines, faFolderOpen, faListUl, faSliders, faTags,
} from "@/components/icons";
import { useI18n } from "@/i18n/client";
import type { Messages } from "@/i18n/messages";

const TABS = [
  { href: "/admin", tab: "stats", icon: faChartLine },
  { href: "/admin/posts", tab: "posts", icon: faFileLines },
  { href: "/admin/comments", tab: "comments", icon: faComments },
  { href: "/admin/tags", tab: "tags", icon: faTags },
  { href: "/admin/categories", tab: "categories", icon: faFolderOpen },
  { href: "/admin/visits", tab: "visits", icon: faListUl },
  { href: "/admin/settings", tab: "settings", icon: faSliders },
] satisfies { href: string; tab: keyof Messages["admin"]["tabs"]; icon: unknown }[];

function Links({ pathname }: { pathname: string | null }) {
  const { m } = useI18n();
  return (
    <>
      {TABS.map((t) => {
        const active = pathname !== null && (t.href === "/admin" ? pathname === "/admin" : pathname.startsWith(t.href));
        return (
          <Link key={t.href} href={t.href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
            <Icon icon={t.icon} /> {m.admin.tabs[t.tab]}
          </Link>
        );
      })}
    </>
  );
}

function ActiveLinks() {
  return <Links pathname={usePathname()} />;
}

export function AdminNav() {
  const { m } = useI18n();
  return (
    <nav className="admin-nav" aria-label={m.admin.title}>
      <Suspense fallback={<Links pathname={null} />}>
        <ActiveLinks />
      </Suspense>
    </nav>
  );
}
