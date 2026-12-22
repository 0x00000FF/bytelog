import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { EntryList } from "@/components/EntryList";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { DraftSummary } from "@/lib/drafts";
import type { EntrySummary, Page } from "@/lib/types";
import { DraftList } from "./DraftList";
import { renderCards } from "@/lib/theme-regions";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.profile.me.title, robots: { index: false } };
}

async function Drafts() {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/me");
  const drafts = await apiGet<DraftSummary[]>("/api/drafts");
  return drafts && drafts.length > 0 && <DraftList drafts={drafts} />;
}

async function Mine({ searchParams }: { searchParams: PageProps<"/[lang]/me">["searchParams"] }) {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/me");
  const sp = await searchParams;
  const page = typeof sp.page === "string" ? sp.page : "1";
  const data = await apiGet<Page<EntrySummary>>(`/api/entries/mine?page=${encodeURIComponent(page)}`);
  return data && <EntryList page={data} basePath="/me" showAllBadges cards={await renderCards(data.items)} />;
}

export default async function Page({ searchParams }: PageProps<"/[lang]/me">) {
  const { m } = await getI18n();
  return (
    <>
      <div className="page-head">
        <h1 className="page-title">{m.profile.me.title}</h1>
        <span className="page-head-links">
          <Link href="/me/profile" className="link-button">{m.profile.me.editProfile}</Link>
          <Link href="/me/security" className="link-button">{m.account.title}</Link>
        </span>
      </div>
      <Suspense fallback={null}>
        <Drafts />
      </Suspense>
      <Suspense fallback={<Loading />}>
        <Mine searchParams={searchParams} />
      </Suspense>
    </>
  );
}
