import Link from "next/link";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { AuthorLink } from "@/components/Avatar";
import { TagList } from "@/components/EntryList";
import { Highlight } from "@/components/Highlight";
import { EntryThumb } from "@/components/EntryThumb";
import { VisibilityBadge } from "@/components/VisibilityBadge";
import { Icon, faChevronLeft, faChevronRight, faMagnifyingGlass, faReply } from "@/components/icons";
import { apiGet } from "@/lib/api-server";
import { getI18n } from "@/i18n/server";
import { categoryHref, entryHref } from "@/lib/format";
import type { Page, SearchHit } from "@/lib/types";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.common.search, robots: { index: false } };
}

const termsOf = (q: string) => q.trim().split(/\s+/).filter(Boolean);

async function Results({ searchParams }: { searchParams: PageProps<"/[lang]/search">["searchParams"] }) {
  const [sp, { m, plur, dateTime }] = await Promise.all([searchParams, getI18n()]);
  const q = typeof sp.q === "string" ? sp.q.slice(0, 200) : "";
  const page = typeof sp.page === "string" ? sp.page : "1";
  const terms = termsOf(q);

  if (terms.length === 0) return null;

  const data = await apiGet<Page<SearchHit>>(`/api/search?${new URLSearchParams({ q, page })}`);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const href = (p: number) => `/search?${new URLSearchParams({ q, page: String(p) })}`;

  return (
    <>
      <p className="muted search-summary">{plur(m.pages.search.results, data?.total ?? 0)}</p>
      {data && data.items.length > 0 && (
        <ol className="entry-list">
          {data.items.map((h) => (
            <li key={h.id} className={`entry-card${h.thumbnail ? " has-thumb" : ""}`}>
              <div className="entry-card-text">
              <h2 className="entry-card-title">
                {h.isReply && <Icon icon={faReply} flip="horizontal" className="muted" />}{" "}
                <Link href={entryHref(h.id)}><Highlight text={h.title} terms={terms} /></Link>{" "}
                <VisibilityBadge visibility={h.visibility} />
              </h2>
              {h.snippet && <p className="excerpt plain"><Highlight text={h.snippet} terms={terms} /></p>}
              <div className="meta">
                <AuthorLink author={h.author} />
                <time dateTime={h.createdAt}>{dateTime(h.createdAt)}</time>
                {h.category && <Link href={categoryHref(h.category.slug)} className="category-link">{h.category.name}</Link>}
              </div>
              <TagList tags={h.tags} />
              </div>
              <EntryThumb thumb={h.thumbnail} href={entryHref(h.id)} />
            </li>
          ))}
        </ol>
      )}
      {pages > 1 && data && (
        <nav className="pager">
          {data.page > 1 ? <Link href={href(data.page - 1)}><Icon icon={faChevronLeft} /> {m.common.previous}</Link> : <span />}
          <span className="muted">{data.page} / {pages}</span>
          {data.page < pages ? <Link href={href(data.page + 1)}>{m.common.next} <Icon icon={faChevronRight} /></Link> : <span />}
        </nav>
      )}
    </>
  );
}

export default async function Page({ searchParams }: PageProps<"/[lang]/search">) {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="page-title"><Icon icon={faMagnifyingGlass} /> {m.common.search}</h1>
      <Suspense fallback={<Loading />}>
        <Results searchParams={searchParams} />
      </Suspense>
    </>
  );
}
