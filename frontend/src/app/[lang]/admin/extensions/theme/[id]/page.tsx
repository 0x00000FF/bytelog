import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faChevronLeft } from "@/components/icons";
import { getI18n } from "@/i18n/server";
import { ThemeSettingsForm } from "../../ThemeSettingsForm";

type Params = PageProps<"/[lang]/admin/extensions/theme/[id]">["params"];

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: `${m.extensions.customize} · ${m.admin.titles.extensions}` };
}

async function Form({ params }: { params: Params }) {
  return <ThemeSettingsForm id={decodeURIComponent((await params).id)} />;
}

export default async function Page({ params }: { params: Params }) {
  const { m } = await getI18n();
  return (
    <>
      <nav className="admin-back">
        <Link href="/admin/extensions"><Icon icon={faChevronLeft} /> {m.extensions.theme.back}</Link>
      </nav>
      <Suspense fallback={<Loading />}>
        <Form params={params} />
      </Suspense>
    </>
  );
}
