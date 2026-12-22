import { Suspense } from "react";
import { EntryList } from "@/components/EntryList";
import { Loading } from "@/components/Loading";
import { Icon, faTag } from "@/components/icons";
import { WriteButton } from "@/components/WriteButton";
import { getLocale } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import type { EntrySummary, Page } from "@/lib/types";
import { renderCards } from "@/lib/theme-regions";

type SearchParams = PageProps<"/[lang]">["searchParams"];

const tagOf = (sp: Awaited<SearchParams>) => (typeof sp.tag === "string" ? sp.tag : undefined);

async function TagHeading({ searchParams }: { searchParams: SearchParams }) {
  const tag = tagOf(await searchParams);
  return tag ? <h1 className="page-title"><Icon icon={faTag} /> {tag}</h1> : null;
}

async function Entries({ searchParams }: { searchParams: SearchParams }) {
  const [sp, lang] = await Promise.all([searchParams, getLocale()]);
  const tag = tagOf(sp);
  const page = typeof sp.page === "string" ? sp.page : "1";
  const data = await apiGet<Page<EntrySummary>>(`/api/entries?${new URLSearchParams({ page, lang, ...(tag ? { tag } : {}) })}`);
  return data && <EntryList page={data} basePath="/" query={tag ? { tag } : {}} cards={await renderCards(data.items)} />;
}

export default function Home({ searchParams }: PageProps<"/[lang]">) {
  return (
    <>
      <div className="list-head">
        <Suspense fallback={null}>
          <TagHeading searchParams={searchParams} />
        </Suspense>
        <Suspense fallback={null}>
          <WriteButton />
        </Suspense>
      </div>
      <Suspense fallback={<Loading />}>
        <Entries searchParams={searchParams} />
      </Suspense>
    </>
  );
}
