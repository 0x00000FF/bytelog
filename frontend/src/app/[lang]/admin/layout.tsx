import type { Metadata } from "next";
import { Suspense } from "react";
import { getI18n } from "@/i18n/server";
import { requireAdmin } from "@/lib/admin";
import { getSite } from "@/lib/site";
import { AdminNav } from "./AdminNav";
import { AdminSearch } from "./AdminSearch";

export async function generateMetadata(): Promise<Metadata> {
  const [{ m, fmt }, site] = await Promise.all([getI18n(), getSite()]);
  return { title: { default: m.admin.title, template: fmt(m.admin.titleTemplate, { site: site.name }) }, robots: { index: false } };
}

async function Guard() {
  await requireAdmin("/admin");
  return null;
}

export default function AdminLayout({ children }: LayoutProps<"/[lang]/admin">) {
  return (
    <div className="container admin-layout">
      <Suspense fallback={null}>
        <Guard />
      </Suspense>
      <aside className="admin-sidebar">
        <AdminSearch />
        <AdminNav />
      </aside>
      <main className="content admin">{children}</main>
    </div>
  );
}
