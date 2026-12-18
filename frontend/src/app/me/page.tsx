import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { EntryList } from "@/components/EntryList";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { DraftSummary } from "@/lib/drafts";
import type { EntrySummary, Page } from "@/lib/types";
import { DraftList } from "./DraftList";

export const metadata = { title: "내 글", robots: { index: false } };

async function Mine({ searchParams }: { searchParams: PageProps<"/me">["searchParams"] }) {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/me");
  const sp = await searchParams;
  const page = typeof sp.page === "string" ? sp.page : "1";
  const [data, drafts] = await Promise.all([
    apiGet<Page<EntrySummary>>(`/api/entries/mine?page=${encodeURIComponent(page)}`),
    apiGet<DraftSummary[]>("/api/drafts"),
  ]);
  return (
    <>
      {drafts && drafts.length > 0 && <DraftList drafts={drafts} />}
      {data && <EntryList page={data} basePath="/me" showAllBadges />}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/me">) {
  return (
    <>
      <div className="page-head">
        <h1 className="page-title">내 글</h1>
        <Link href="/me/profile" className="link-button">프로필 편집</Link>
      </div>
      <Suspense fallback={<p className="muted">불러오는 중…</p>}>
        <Mine searchParams={searchParams} />
      </Suspense>
    </>
  );
}
