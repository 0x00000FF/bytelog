"use client";

import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { Suspense } from "react";
import {
  Icon, faChartLine, faComments, faFileLines, faFolderOpen, faGear, faListUl, faSliders, faTags, faUsers,
} from "@/components/icons";
import { useI18n } from "@/i18n/client";
import type { Messages } from "@/i18n/messages";

/** `segment` is the folder under app/[lang]/admin the tab opens (null: the stats page itself). */
const TABS = [
  { href: "/admin", segment: null, tab: "stats", icon: faChartLine },
  { href: "/admin/posts", segment: "posts", tab: "posts", icon: faFileLines },
  { href: "/admin/comments", segment: "comments", tab: "comments", icon: faComments },
  { href: "/admin/tags", segment: "tags", tab: "tags", icon: faTags },
  { href: "/admin/categories", segment: "categories", tab: "categories", icon: faFolderOpen },
  { href: "/admin/users", segment: "users", tab: "users", icon: faUsers },
  { href: "/admin/visits", segment: "visits", tab: "visits", icon: faListUl },
  { href: "/admin/settings", segment: "settings", tab: "settings", icon: faSliders },
  { href: "/admin/site", segment: "site", tab: "site", icon: faGear },
] satisfies { href: string; segment: string | null; tab: keyof Messages["admin"]["tabs"]; icon: unknown }[];

function Links({ segment }: { segment: string | null | undefined }) {
  const { m } = useI18n();
  return (
    <>
      {TABS.map((t) => {
        const active = segment !== undefined && t.segment === segment;
        return (
          <Link key={t.href} href={t.href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
            <Icon icon={t.icon} /> {m.admin.tabs[t.tab]}
          </Link>
        );
      })}
    </>
  );
}

/**
 * The active tab comes from the route segment, not the URL: pages are served from /{lang}/admin/…
 * by a rewrite, so a pathname read during prerendering would never match. The segment is known
 * when the page is prerendered, so the highlight is in the first HTML.
 */
function ActiveLinks() {
  return <Links segment={useSelectedLayoutSegment()} />;
}

export function AdminNav() {
  const { m } = useI18n();
  return (
    <nav className="admin-nav" aria-label={m.admin.title}>
      {/* Only pages with request-time params (a user's page) wait here. */}
      <Suspense fallback={<Links segment={undefined} />}>
        <ActiveLinks />
      </Suspense>
    </nav>
  );
}
