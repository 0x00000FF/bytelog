import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { getAuthState } from "@/lib/session";
import { NewPost } from "./NewPost";

export const metadata = { title: "글쓰기", robots: { index: false } };

async function Write({ searchParams }: { searchParams: PageProps<"/[lang]/write">["searchParams"] }) {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/write");
  if (!user.isAdmin) redirect("/");
  const draft = (await searchParams).draft;
  const draftId = typeof draft === "string" && /^[0-9a-f-]{36}$/i.test(draft) ? draft : undefined;
  return <NewPost draftId={draftId} />;
}

export default function Page({ searchParams }: PageProps<"/[lang]/write">) {
  return (
    <>
      <h1 className="page-title">새 글</h1>
      <Suspense fallback={<Loading />}>
        <Write searchParams={searchParams} />
      </Suspense>
    </>
  );
}
