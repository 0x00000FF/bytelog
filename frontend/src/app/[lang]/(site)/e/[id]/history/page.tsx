import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faClockRotateLeft } from "@/components/icons";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { RevisionSummary, Thread } from "@/lib/types";
import { History } from "./History";

export const metadata = { title: "기록", robots: { index: false } };

async function Load({ params }: { params: PageProps<"/[lang]/e/[id]/history">["params"] }) {
  const { id } = await params;
  const { user } = await getAuthState();
  if (!user) redirect(`/login?next=/e/${id}/history`);
  const [thread, revisions] = await Promise.all([
    apiGet<Thread>(`/api/entries/${encodeURIComponent(id)}`),
    apiGet<RevisionSummary[]>(`/api/entries/${encodeURIComponent(id)}/revisions`),
  ]);
  if (!thread || !revisions) notFound();
  return <History entryId={id} title={thread.entry.title ?? thread.ancestors[0]?.title ?? ""} revisions={revisions} />;
}

export default function Page({ params }: PageProps<"/[lang]/e/[id]/history">) {
  return (
    <>
      <h1 className="page-title"><Icon icon={faClockRotateLeft} /> 기록</h1>
      <Suspense fallback={<Loading />}>
        <Load params={params} />
      </Suspense>
    </>
  );
}
