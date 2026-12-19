import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { ThreadView } from "@/components/ThreadView";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { CommentOptions, Thread } from "@/lib/types";

const getThread = (id: string) => apiGet<Thread>(`/api/entries/${encodeURIComponent(id)}`);

export async function generateMetadata({ params }: PageProps<"/[lang]/e/[id]">): Promise<Metadata> {
  const { id } = await params;
  const [thread, { m }] = await Promise.all([getThread(id), getI18n()]);
  if (!thread || thread.entry.deleted) return { title: m.pages.entry.notFound, robots: { index: false } };
  const e = thread.entry;
  return {
    title: e.title ?? thread.ancestors[0]?.title ?? m.pages.entry.replyTitle,
    description: e.protection ? m.pages.entry.protectedDescription : e.body.slice(0, 160),
    // Only public entries are meant to be found.
    robots: e.visibility === "public" ? undefined : { index: false, follow: false },
  };
}

async function EntryPage({ params }: { params: PageProps<"/[lang]/e/[id]">["params"] }) {
  const { id } = await params;
  const [thread, auth, options] = await Promise.all([
    getThread(id), getAuthState(), apiGet<CommentOptions>("/api/auth/comment-options"),
  ]);
  // Whether an entry exists depends on who asks (private entries), so this is a request-time
  // check. With Cache Components it runs after the shell is sent: the status stays 200, and
  // Next.js renders not-found.tsx and injects <meta name="robots" content="noindex">.
  if (!thread) notFound();
  return <ThreadView thread={thread} me={auth.user} options={options ?? undefined} />;
}

export default function Page({ params }: PageProps<"/[lang]/e/[id]">) {
  return (
    <Suspense fallback={<Loading />}>
      <EntryPage params={params} />
    </Suspense>
  );
}
