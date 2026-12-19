import { Suspense } from "react";
import { Sidebar } from "@/components/Sidebar";

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="container layout">
      <main className="content">{children}</main>
      <aside className="sidebar" aria-label="둘러보기">
        <Suspense fallback={null}>
          <Sidebar />
        </Suspense>
      </aside>
    </div>
  );
}
