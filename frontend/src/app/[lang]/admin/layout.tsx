import { Suspense } from "react";
import { requireAdmin } from "@/lib/admin";
import { AdminNav } from "./AdminNav";

export const metadata = { title: { default: "관리", template: "%s · 관리 · bytelog" }, robots: { index: false } };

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
