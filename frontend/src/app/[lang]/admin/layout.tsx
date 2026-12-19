import type { Metadata } from "next";
import { Suspense } from "react";
import { getI18n } from "@/i18n/server";
import { requireAdmin } from "@/lib/admin";
import { AdminNav } from "./AdminNav";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: { default: m.admin.title, template: m.admin.titleTemplate }, robots: { index: false } };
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
        <AdminNav />
      </aside>
      <main className="content admin">{children}</main>
    </div>
  );
}
