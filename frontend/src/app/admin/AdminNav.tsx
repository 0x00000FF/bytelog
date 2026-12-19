"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";
import {
  Icon, faChartLine, faComments, faFileLines, faFolderOpen, faListUl, faSliders, faTags,
} from "@/components/icons";

const TABS = [
  { href: "/admin", label: "통계", icon: faChartLine },
  { href: "/admin/posts", label: "글", icon: faFileLines },
  { href: "/admin/comments", label: "댓글", icon: faComments },
  { href: "/admin/tags", label: "태그", icon: faTags },
  { href: "/admin/categories", label: "카테고리", icon: faFolderOpen },
  { href: "/admin/visits", label: "접속 기록", icon: faListUl },
  { href: "/admin/settings", label: "댓글 설정", icon: faSliders },
];

function Links({ pathname }: { pathname: string | null }) {
  return (
    <>
      {TABS.map((t) => {
        const active = pathname !== null && (t.href === "/admin" ? pathname === "/admin" : pathname.startsWith(t.href));
        return (
          <Link key={t.href} href={t.href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
            <Icon icon={t.icon} /> {t.label}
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
  return (
    <nav className="admin-nav" aria-label="관리">
      <Suspense fallback={<Links pathname={null} />}>
        <ActiveLinks />
      </Suspense>
    </nav>
  );
}
