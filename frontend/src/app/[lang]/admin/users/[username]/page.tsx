import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faChevronLeft } from "@/components/icons";
import { getI18n } from "@/i18n/server";
import { UserDetail } from "./UserDetail";

type Params = PageProps<"/[lang]/admin/users/[username]">["params"];

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return { title: decodeURIComponent((await params).username) };
}

async function Detail({ params }: { params: Params }) {
  return <UserDetail username={decodeURIComponent((await params).username)} />;
}

export default async function Page({ params }: PageProps<"/[lang]/admin/users/[username]">) {
  const { m } = await getI18n();
  return (
    <>
      <nav className="admin-back">
        <Link href="/admin/users"><Icon icon={faChevronLeft} /> {m.admin.tabs.users}</Link>
      </nav>
      <Suspense fallback={<Loading />}>
        <Detail params={params} />
      </Suspense>
    </>
  );
}
