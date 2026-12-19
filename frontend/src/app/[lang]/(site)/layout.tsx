import { Suspense } from "react";
import { UnlockProvider } from "@/components/Protected";
import { Sidebar } from "@/components/Sidebar";
import { getI18n } from "@/i18n/server";

export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  const { m } = await getI18n();
  return (
    <div className="container layout">
      {/* Passwords of protected posts opened in this tab (memory only) carry across pages. */}
      <main className="content"><UnlockProvider>{children}</UnlockProvider></main>
      <aside className="sidebar" aria-label={m.pages.browse}>
        <Suspense fallback={null}>
          <Sidebar />
        </Suspense>
      </aside>
    </div>
  );
}
