import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faChevronLeft } from "@/components/icons";
import { getI18n } from "@/i18n/server";
import { LangpackEditor } from "../LangpackEditor";

type Params = PageProps<"/[lang]/admin/langpacks/[code]">["params"];

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: `${decodeURIComponent((await params).code)} · ${m.admin.tabs.langpacks}` };
}

async function Editor({ params }: { params: Params }) {
  return <LangpackEditor code={decodeURIComponent((await params).code)} />;
}

export default async function Page({ params }: { params: Params }) {
  const { m } = await getI18n();
  return (
    <>
      <nav className="admin-back">
        <Link href="/admin/langpacks"><Icon icon={faChevronLeft} /> {m.admin.tabs.langpacks}</Link>
      </nav>
      <Suspense fallback={<Loading />}>
        <Editor params={params} />
      </Suspense>
    </>
  );
}
