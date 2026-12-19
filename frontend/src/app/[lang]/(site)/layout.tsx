import { Suspense } from "react";
import { UnlockProvider } from "@/components/Protected";
import { Sidebar } from "@/components/Sidebar";
import { EmbedPolicyProvider } from "@/components/doc/EmbedPolicy";
import { SidebarToc } from "@/components/doc/Toc";
import { requestEmbedPolicy } from "@/lib/doc/embeds-server";
import { getI18n } from "@/i18n/server";

export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  const [{ m }, embeds] = await Promise.all([getI18n(), requestEmbedPolicy()]);
  return (
    <div className="container layout">
      {/* Passwords of protected posts opened in this tab (memory only) carry across pages. */}
      <main className="content"><EmbedPolicyProvider value={embeds}><UnlockProvider>{children}</UnlockProvider></EmbedPolicyProvider></main>
      <aside className="sidebar" aria-label={m.pages.browse}>
        {/* A post's table of contents (on its page, once it is shown) heads the sidebar. */}
        <SidebarToc />
        <Suspense fallback={null}>
          <Sidebar />
        </Suspense>
      </aside>
    </div>
  );
}
