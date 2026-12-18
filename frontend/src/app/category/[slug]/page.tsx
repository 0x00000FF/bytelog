import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { EntryList } from "@/components/EntryList";
import { Icon, faFolder } from "@/components/icons";
import { apiGet } from "@/lib/api-server";
import type { Category, EntrySummary, Page } from "@/lib/types";

async function findCategory(slug: string) {
  return (await apiGet<Category[]>("/api/categories"))?.find((c) => c.slug === slug) ?? null;
}

export async function generateMetadata({ params }: PageProps<"/category/[slug]">): Promise<Metadata> {
  const category = await findCategory(decodeURIComponent((await params).slug));
  return { title: category?.name ?? "카테고리" };
}

async function CategoryPage({ params, searchParams }: {
  params: PageProps<"/category/[slug]">["params"];
  searchParams: PageProps<"/category/[slug]">["searchParams"];
}) {
  const slug = decodeURIComponent((await params).slug);
  const sp = await searchParams;
  const page = typeof sp.page === "string" ? sp.page : "1";
  const category = await findCategory(slug);
  if (!category) notFound();
  const data = await apiGet<Page<EntrySummary>>(`/api/entries?${new URLSearchParams({ category: slug, page })}`);
  return (
    <>
      <h1 className="page-title"><Icon icon={faFolder} /> {category.name}</h1>
      {data && <EntryList page={data} basePath={`/category/${encodeURIComponent(slug)}`} />}
    </>
  );
}

export default function Page({ params, searchParams }: PageProps<"/category/[slug]">) {
  return (
    <Suspense fallback={<p className="muted">불러오는 중…</p>}>
      <CategoryPage params={params} searchParams={searchParams} />
    </Suspense>
  );
}
