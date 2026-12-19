import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { Thread } from "@/lib/types";
import { EditEntry } from "./EditEntry";

export const metadata = { title: "수정", robots: { index: false } };

async function Edit({ params }: { params: PageProps<"/[lang]/e/[id]/edit">["params"] }) {
  const { id } = await params;
  const [thread, auth] = await Promise.all([apiGet<Thread>(`/api/entries/${encodeURIComponent(id)}`), getAuthState()]);
  if (!auth.user) redirect(`/login?next=/e/${id}/edit`);
  if (!thread || !thread.entry.canEdit) notFound();
  // A reply in a protected post's thread is encrypted with the post's key.
  const post = thread.ancestors[0];
  const postProtection = thread.replyMustBeProtected && post ? post.protection : null;
  return (
    <>
      <h1 className="page-title">{thread.entry.parentId ? "댓글 수정" : "글 수정"}</h1>
      <EditEntry entry={thread.entry} postProtection={postProtection} />
    </>
  );
}

export default function Page({ params }: PageProps<"/[lang]/e/[id]/edit">) {
  return (
    <Suspense fallback={<Loading />}>
      <Edit params={params} />
    </Suspense>
  );
}
