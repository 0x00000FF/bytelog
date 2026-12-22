"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import { Suspense } from "react";
import {
  Icon, faBookOpen, faChartLine, faComments, faFileLines, faEnvelope, faFolderOpen, faGear, faGlobe, faHardDrive, faLanguage, faListUl, faPalette, faPenToSquare, faPlug, faRightToBracket, faShieldHalved, faTags, faUsers,
} from "@/components/icons";
import { TabLinks } from "@/components/TabLinks";
import { useI18n } from "@/i18n/client";
import type { Messages } from "@/i18n/messages";

/**
 * Grouped by what an admin is doing: looking at the site, managing content, managing people,
 * configuring. `segment` is the folder under app/[lang]/admin ("" for the stats page itself).
 */
export const TABS = [
  { group: "overview", href: "/admin", segment: "", tab: "stats", icon: faChartLine },
  { group: "content", href: "/admin/posts", segment: "posts", tab: "posts", icon: faFileLines },
  { group: "content", href: "/admin/comments", segment: "comments", tab: "comments", icon: faComments },
  { group: "content", href: "/admin/guestbook", segment: "guestbook", tab: "guestbook", icon: faBookOpen },
  { group: "content", href: "/admin/categories", segment: "categories", tab: "categories", icon: faFolderOpen },
  { group: "content", href: "/admin/tags", segment: "tags", tab: "tags", icon: faTags },
  { group: "people", href: "/admin/users", segment: "users", tab: "users", icon: faUsers },
  { group: "people", href: "/admin/visits", segment: "visits", tab: "visits", icon: faListUl },
  { group: "settings", href: "/admin/site", segment: "site", tab: "site", icon: faGear },
  { group: "settings", href: "/admin/settings", segment: "settings", tab: "settings", icon: faRightToBracket },
  { group: "settings", href: "/admin/mail", segment: "mail", tab: "mail", icon: faEnvelope },
  { group: "settings", href: "/admin/llm", segment: "llm", tab: "llm", icon: faLanguage },
  { group: "settings", href: "/admin/langpacks", segment: "langpacks", tab: "langpacks", icon: faGlobe },
  { group: "settings", href: "/admin/editor", segment: "editor", tab: "editor", icon: faPenToSquare },
  { group: "settings", href: "/admin/extensions", segment: "extensions", tab: "extensions", icon: faPalette },
  { group: "settings", href: "/admin/integrations", segment: "integrations", tab: "integrations", icon: faPlug },
  { group: "settings", href: "/admin/csp", segment: "csp", tab: "csp", icon: faShieldHalved },
  { group: "settings", href: "/admin/storage", segment: "storage", tab: "storage", icon: faHardDrive },
] satisfies {
  group: keyof Messages["admin"]["groups"]; href: string; segment: string; tab: keyof Messages["admin"]["tabs"]; icon: unknown;
}[];

function Tabs({ current }: { current: string | null }) {
  const { m } = useI18n();
  return (
    <TabLinks
      className="admin-nav"
      label={m.admin.title}
      current={current}
      items={TABS.map((t) => ({
        key: t.segment, href: t.href, group: m.admin.groups[t.group], label: <><Icon icon={t.icon} /> {m.admin.tabs[t.tab]}</>,
      }))}
    />
  );
}

/**
 * The active tab comes from the route segment, not the URL: pages are served from /{lang}/admin/…
 * by a rewrite, so a pathname read during prerendering would never match. The segment is known when
 * the page is prerendered, so the highlight is in the first HTML; a click moves it at once.
 */
function SegmentTabs() {
  return <Tabs current={useSelectedLayoutSegment() ?? ""} />;
}

export function AdminNav() {
  return (
    // Only pages with request-time params (a user's page) wait here.
    <Suspense fallback={<Tabs current={null} />}>
      <SegmentTabs />
    </Suspense>
  );
}
