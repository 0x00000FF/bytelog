import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { GuestbookPage } from "@/components/Guestbook";
import { Loading } from "@/components/Loading";
import { Icon, faBookOpen } from "@/components/icons";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { getCommentOptions } from "@/lib/guestbook";
import { getAuthState } from "@/lib/session";
import type { GuestbookItem, Page as ApiPage } from "@/lib/types";

type SearchParams = PageProps<"/[lang]/guestbook">["searchParams"];

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.pages.guestbook.title };
}

/** The heading, once the guestbook is known to be open (closed, the page is a 404 with none). */
async function Heading() {
  const [{ m }, options] = await Promise.all([getI18n(), getCommentOptions()]);
  if (!options.guestbook) return null;
  return <h1 className="page-title"><Icon icon={faBookOpen} /> {m.pages.guestbook.title}</h1>;
}

async function Entries({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const page = typeof sp.page === "string" && /^\d{1,5}$/.test(sp.page) ? sp.page : "1";
  const [data, auth, options] = await Promise.all([
    apiGet<ApiPage<GuestbookItem>>(`/api/guestbook?${new URLSearchParams({ page, pageSize: "20" })}`),
    getAuthState(), getCommentOptions(),
  ]);
  // Closed by the admin: the API answers 404, and so does this page.
  if (!data) notFound();
  return <GuestbookPage data={data} me={auth.user} options={options} />;
}

export default function Page({ searchParams }: PageProps<"/[lang]/guestbook">) {
  return (
    <>
      <Suspense fallback={null}>
        <Heading />
      </Suspense>
      <Suspense fallback={<Loading />}>
        <Entries searchParams={searchParams} />
      </Suspense>
    </>
  );
}
