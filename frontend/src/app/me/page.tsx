import { redirect } from "next/navigation";
import { Suspense } from "react";
import { EntryList } from "@/components/EntryList";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { EntrySummary, Page } from "@/lib/types";

export const metadata = { title: "내 글", robots: { index: false } };

async function Mine({ searchParams }: { searchParams: PageProps<"/me">["searchParams"] }) {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/me");
  const sp = await searchParams;
  const page = typeof sp.page === "string" ? sp.page : "1";
  const data = await apiGet<Page<EntrySummary>>(`/api/entries/mine?page=${encodeURIComponent(page)}`);
  return data && <EntryList page={data} basePath="/me" showAllBadges />;
}

export default function Page({ searchParams }: PageProps<"/me">) {
  return (
    <>
      <h1 className="page-title">내 글</h1>
      <p className="muted">비공개·링크공개 글을 포함한 내가 쓴 모든 글입니다.</p>
      <Suspense fallback={<p className="muted">불러오는 중…</p>}>
        <Mine searchParams={searchParams} />
      </Suspense>
    </>
  );
}
