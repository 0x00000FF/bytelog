import type { Metadata } from "next";
import { Suspense } from "react";
import { getI18n } from "@/i18n/server";
import { SignedIn } from "@/lib/guards";
import { getSite } from "@/lib/site";
import { AdminNav } from "./AdminNav";
import { AdminSearch } from "./AdminSearch";

export async function generateMetadata(): Promise<Metadata> {
  const [{ m, fmt }, site] = await Promise.all([getI18n(), getSite()]);
  return { title: { default: m.admin.title, template: fmt(m.admin.titleTemplate, { site: site.name }) }, robots: { index: false } };
}

export default function AdminLayout({ children }: LayoutProps<"/[lang]/admin">) {
  return (
    // Nothing of the admin (not even the sidebar) is rendered before the visitor is known to be an admin.
    <Suspense fallback={null}>
      <SignedIn admin next="/admin">
        <div className="container admin-layout">
          <aside className="admin-sidebar">
            <AdminSearch />
            <AdminNav />
          </aside>
          <main className="content admin">{children}</main>
        </div>
      </SignedIn>
    </Suspense>
  );
}
