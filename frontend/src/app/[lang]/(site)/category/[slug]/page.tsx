import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { EntryList } from "@/components/EntryList";
import { Loading } from "@/components/Loading";
import { Icon, faFolder } from "@/components/icons";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import type { Category, EntrySummary, Page } from "@/lib/types";

const findCategory = cache(async (slug: string) =>
  (await apiGet<Category[]>("/api/categories"))?.find((c) => c.slug === slug) ?? null);

export async function generateMetadata({ params }: PageProps<"/[lang]/category/[slug]">): Promise<Metadata> {
  const [category, { m }] = await Promise.all([findCategory(decodeURIComponent((await params).slug)), getI18n()]);
  return { title: category?.name ?? m.pages.category.fallbackTitle };
}

type Params = PageProps<"/[lang]/category/[slug]">["params"];

async function Heading({ params }: { params: Params }) {
  const category = await findCategory(decodeURIComponent((await params).slug));
  if (!category) notFound();
  return <h1 className="page-title"><Icon icon={faFolder} /> {category.name}</h1>;
}

async function Entries({ params, searchParams }: { params: Params; searchParams: PageProps<"/[lang]/category/[slug]">["searchParams"] }) {
  const slug = decodeURIComponent((await params).slug);
  const sp = await searchParams;
  const page = typeof sp.page === "string" ? sp.page : "1";
  if (!(await findCategory(slug))) return null;
  const data = await apiGet<Page<EntrySummary>>(`/api/entries?${new URLSearchParams({ category: slug, page })}`);
  return data && <EntryList page={data} basePath={`/category/${encodeURIComponent(slug)}`} />;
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
