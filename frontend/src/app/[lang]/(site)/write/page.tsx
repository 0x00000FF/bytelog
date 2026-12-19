import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { getI18n } from "@/i18n/server";
import { getAuthState } from "@/lib/session";
import { NewPost } from "./NewPost";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.nav.write, robots: { index: false } };
}

async function Write({ searchParams }: { searchParams: PageProps<"/[lang]/write">["searchParams"] }) {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/write");
  if (!user.isAdmin) redirect("/");
  const draft = (await searchParams).draft;
  const draftId = typeof draft === "string" && /^[0-9a-f-]{36}$/i.test(draft) ? draft : undefined;
  return <NewPost draftId={draftId} />;
}

export default async function Page({ searchParams }: PageProps<"/[lang]/write">) {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="page-title">{m.pages.write.heading}</h1>
      <Suspense fallback={<Loading />}>
        <Write searchParams={searchParams} />
      </Suspense>
    </>
  );
}
