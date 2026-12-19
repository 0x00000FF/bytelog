"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import { Suspense } from "react";
import { TabLinks } from "@/components/TabLinks";
import { useI18n } from "@/i18n/client";

const TABS = [
  { tab: "policy", segment: "", href: "/admin/csp" },
  { tab: "sources", segment: "sources", href: "/admin/csp/sources" },
  { tab: "reports", segment: "reports", href: "/admin/csp/reports" },
] as const;

function Tabs({ current }: { current: string | null }) {
  const { m } = useI18n();
  return (
    <TabLinks
      className="page-tabs"
      label={m.admin.tabs.csp}
      current={current}
      items={TABS.map((t) => ({ key: t.segment, href: t.href, label: m.csp.tabs[t.tab] }))}
    />
  );
}

/** The segment under /admin/csp names the tab (the pathname carries the language prefix). */
function SegmentTabs() {
  return <Tabs current={useSelectedLayoutSegment() ?? ""} />;
}

export function CspTabs() {
  return (
    <Suspense fallback={<Tabs current={null} />}>
      <SegmentTabs />
    </Suspense>
  );
}
