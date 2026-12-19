import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { Thread } from "@/lib/types";
import { EditEntry } from "./EditEntry";

export const metadata = { title: "수정", robots: { index: false } };

async function Edit({ params }: { params: PageProps<"/e/[id]/edit">["params"] }) {
  const { id } = await params;
  const [thread, auth] = await Promise.all([apiGet<Thread>(`/api/entries/${encodeURIComponent(id)}`), getAuthState()]);
  if (!auth.user) redirect(`/login?next=/e/${id}/edit`);
  if (!thread || !thread.entry.canEdit) notFound();
  // In a protected thread an entry may only be protected or private. Ancestors decide that.
  const parentProtected = thread.ancestors.some((a) => a.visibility === "protected");
  return (
    <>
      <h1 className="page-title">{thread.entry.parentId ? "댓글 수정" : "글 수정"}</h1>
      <EditEntry entry={thread.entry} protectedThread={parentProtected} />
    </>
  );
}

export default function Page({ params }: PageProps<"/e/[id]/edit">) {
  return (
    <Suspense fallback={<Loading />}>
      <Edit params={params} />
    </Suspense>
  );
}
