import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { StickyPostBar } from "@/components/StickyPostBar";
import { ThreadView } from "@/components/ThreadView";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import { getSite, ogBase, summary } from "@/lib/site";
import { withPath } from "@/lib/categories";
import type { Category, CommentOptions, Thread } from "@/lib/types";

const getThread = (id: string) => apiGet<Thread>(`/api/entries/${encodeURIComponent(id)}`);

export async function generateMetadata({ params }: PageProps<"/[lang]/e/[id]">): Promise<Metadata> {
  const { id } = await params;
  const [thread, { m, locale }] = await Promise.all([getThread(id), getI18n()]);
  if (!thread || thread.entry.deleted) return { title: m.pages.entry.notFound, robots: { index: false } };
  const e = thread.entry;
  const post = e.parentId === null ? e : thread.ancestors[0];
  const title = e.title ?? post?.title ?? m.pages.entry.replyTitle;
  const description = e.protection ? m.pages.entry.protectedDescription : summary(e.body) || undefined;
  const url = `/e/${e.id}`;
  // A shared link previews with the first attached picture, when the entry shows it in the clear.
  const image = e.protection ? undefined : e.files.find((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.contentType));
  const images = image ? [{ url: image.url, alt: image.name }] : undefined;
  return {
    title,
    description,
    // Next.js replaces `alternates` as a whole, so the feed link is repeated here.
    alternates: {
      canonical: url,
      types: {
        "application/rss+xml": [{ url: "/rss.xml", title: (await getSite()).name }],
        "application/atom+xml": [{ url: "/atom.xml", title: (await getSite()).name }],
      },
    },
    // Only public entries are meant to be found; an unlisted link still previews when shared.
    robots: e.visibility === "public" ? undefined : { index: false, follow: false },
    openGraph: {
      ...(await ogBase(locale)),
      type: "article",
      url,
      title,
      description,
      publishedTime: e.createdAt,
      modifiedTime: e.updatedAt,
      authors: e.author ? [e.author.name] : undefined,
      section: post?.category?.name,
      tags: e.tags,
      images,
    },
    twitter: { card: images ? "summary_large_image" : "summary", title, description, images },
  };
}

async function EntryPage({ params }: { params: PageProps<"/[lang]/e/[id]">["params"] }) {
  const { id } = await params;
  const [thread, auth, options, categories] = await Promise.all([
    getThread(id), getAuthState(), apiGet<CommentOptions>("/api/auth/comment-options"),
    apiGet<Category[]>("/api/categories").catch(() => null),
  ]);
  // Whether an entry exists depends on who asks (private entries), so this is a request-time
  // check. With Cache Components it runs after the shell is sent: the status stays 200, and
  // Next.js renders not-found.tsx and injects <meta name="robots" content="noindex">.
  if (!thread) notFound();
  // The post's category is shown with its ancestors.
  const withAncestors: Thread = {
    ...thread,
    entry: { ...thread.entry, category: withPath(categories, thread.entry.category) },
    ancestors: thread.ancestors.map((a) => ({ ...a, category: withPath(categories, a.category) })),
  };
  return <ThreadView thread={withAncestors} me={auth.user} options={options ?? undefined} />;
}

export default function Page({ params }: PageProps<"/[lang]/e/[id]">) {
  return (
    <>
      <Suspense fallback={<Loading />}>
        <EntryPage params={params} />
      </Suspense>
      <StickyPostBar />
    </>
  );
}
