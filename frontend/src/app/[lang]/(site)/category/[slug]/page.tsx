import type { Metadata } from "next";
import Link from "next/link";
import { getSite } from "@/lib/site";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { EntryList } from "@/components/EntryList";
import { WriteButton } from "@/components/WriteButton";
import { Loading } from "@/components/Loading";
import { Icon, faChevronRight, faFolder, faFolderOpen } from "@/components/icons";
import { getI18n, getLocale } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { ancestorsOf } from "@/lib/categories";
import { categoryHref } from "@/lib/format";
import type { Category, EntrySummary, Page } from "@/lib/types";
import "@/styles/categories.css";
import { renderCards } from "@/lib/theme-regions";

const listCategories = cache(async () => (await apiGet<Category[]>("/api/categories")) ?? []);
const findCategory = cache(async (slug: string) => (await listCategories()).find((c) => c.slug === slug) ?? null);

export async function generateMetadata({ params }: PageProps<"/[lang]/category/[slug]">): Promise<Metadata> {
  const [category, { m }] = await Promise.all([findCategory(decodeURIComponent((await params).slug)), getI18n()]);
  const site = await getSite();
  // The category's own feed, then the whole site's (Next.js replaces `alternates` as a whole).
  const feeds = (file: string) => [
    ...(category ? [{ url: `/${file}?category=${encodeURIComponent(category.slug)}`, title: `${site.name} · ${category.name}` }] : []),
    { url: `/${file}`, title: site.name },
  ];
  return {
    title: category?.name ?? m.pages.category.fallbackTitle,
    alternates: { types: { "application/rss+xml": feeds("rss.xml"), "application/atom+xml": feeds("atom.xml") } },
  };
}

type Params = PageProps<"/[lang]/category/[slug]">["params"];

async function Heading({ params }: { params: Params }) {
  const [category, list, { m }] = await Promise.all([
    findCategory(decodeURIComponent((await params).slug)), listCategories(), getI18n(),
  ]);
  if (!category) notFound();
  const ancestors = ancestorsOf(list, category.slug);
  const children = list.filter((c) => c.parentId === category.id);
  return (
    <>
      {ancestors.length > 0 && (
        <nav className="category-breadcrumb" aria-label={m.pages.category.breadcrumb}>
          <ol>
            {ancestors.map((a) => (
              <li key={a.slug}>
                <Link href={categoryHref(a.slug)}>{a.name}</Link>
                <Icon icon={faChevronRight} className="crumb-sep" />
              </li>
            ))}
          </ol>
        </nav>
      )}
      <div className="list-head">
        <h1 className="page-title"><Icon icon={faFolder} /> {category.name}</h1>
        <Suspense fallback={null}>
          <WriteButton category={category.slug} />
        </Suspense>
      </div>
      {children.length > 0 && (
        <ul className="category-children" aria-label={m.pages.category.subcategories}>
          {children.map((c) => (
            <li key={c.slug}>
              <Link href={categoryHref(c.slug)}><Icon icon={faFolderOpen} /> {c.name}</Link>
              <span className="count">{c.totalPostCount}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

async function Entries({ params, searchParams }: { params: Params; searchParams: PageProps<"/[lang]/category/[slug]">["searchParams"] }) {
  const slug = decodeURIComponent((await params).slug);
  const [sp, lang] = await Promise.all([searchParams, getLocale()]);
  const page = typeof sp.page === "string" ? sp.page : "1";
  if (!(await findCategory(slug))) return null;
  const data = await apiGet<Page<EntrySummary>>(`/api/entries?${new URLSearchParams({ category: slug, page, lang })}`);
  return data && <EntryList page={data} basePath={`/category/${encodeURIComponent(slug)}`} cards={await renderCards(data.items)} />;
}

export default function Page({ params, searchParams }: PageProps<"/[lang]/category/[slug]">) {
  return (
    <>
      <Suspense fallback={<h1 className="page-title"><Icon icon={faFolder} /></h1>}>
        <Heading params={params} />
      </Suspense>
      <Suspense fallback={<Loading />}>
        <Entries params={params} searchParams={searchParams} />
      </Suspense>
    </>
  );
}
