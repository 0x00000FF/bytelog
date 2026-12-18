import { Suspense } from "react";
import { EntryList } from "@/components/EntryList";
import { Icon, faTag } from "@/components/icons";
import { apiGet } from "@/lib/api-server";
import type { EntrySummary, Page } from "@/lib/types";

async function FrontPage({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  const sp = await searchParams;
  const tag = typeof sp.tag === "string" ? sp.tag : undefined;
  const page = typeof sp.page === "string" ? sp.page : "1";
  const qs = new URLSearchParams({ page, ...(tag ? { tag } : {}) });
  const data = await apiGet<Page<EntrySummary>>(`/api/entries?${qs}`);
  return (
    <>
      {tag && <h1 className="page-title"><Icon icon={faTag} /> {tag}</h1>}
      {data && <EntryList page={data} basePath="/" query={tag ? { tag } : {}} />}
    </>
  );
}

export default function Home({ searchParams }: PageProps<"/">) {
  return (
    <Suspense fallback={<p className="muted">불러오는 중…</p>}>
      <FrontPage searchParams={searchParams} />
    </Suspense>
  );
}
