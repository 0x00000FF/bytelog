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
import type { Category, CommentOptions, Entry, Thread } from "@/lib/types";
import { DocView } from "@/components/doc/DocView";
import { requestEmbedPolicy } from "@/lib/doc/embeds-server";
import { parseDoc } from "@/lib/doc/parse";
import { blocksOf, docText, type Doc } from "@/lib/doc/schema";
import { fileUrl } from "@/lib/doc/files";
import { GuestbookPermalink } from "@/components/GuestbookPermalink";
import { getCommentOptions } from "@/lib/guestbook";
import { renderEntry } from "@/lib/theme-regions";

/** A public document post's text for descriptions; a photo post without text says its alt text. */
function docSummary(doc: Doc): string {
  const text = docText(doc);
  if (text.trim()) return text;
  for (const b of blocksOf(doc)) if (b.type === "image" && b.alt) return b.alt;
  return "";
}

function firstImage(doc: Doc) {
  for (const b of blocksOf(doc)) if (b.type === "image") return { url: fileUrl(b.file), alt: b.alt || b.file.name, width: b.width, height: b.height };
  return undefined;
}

const getThread = (id: string) => apiGet<Thread>(`/api/entries/${encodeURIComponent(id)}`);

export async function generateMetadata({ params }: PageProps<"/[lang]/e/[id]">): Promise<Metadata> {
  const { id } = await params;
  const [thread, { m, locale }] = await Promise.all([getThread(id), getI18n()]);
  if (!thread || thread.entry.deleted) return { title: m.pages.entry.notFound, robots: { index: false } };
  const e = thread.entry;
  const post = e.parentId === null ? e : thread.ancestors[0];
  const title = e.kind === "guestbook" ? m.pages.guestbook.title : e.title ?? post?.title ?? m.pages.entry.replyTitle;
  const doc = !e.protection && e.format === "doc" ? parseDoc(e.body) : null;
  const description = e.protection ? m.pages.entry.protectedDescription
    : summary(doc ? docSummary(doc) : e.body) || (doc ? title : undefined) || undefined;
  const url = `/e/${e.id}`;
  // A shared link previews with the first attached picture, when the entry shows it in the clear.
  const image = e.protection ? undefined : e.files.find((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.contentType));
  // A document previews with its first image (a photo post's photo).
  // The post's thumbnail (its picked image or a video's poster) at link-preview size, made by the API.
  const thumb = !e.protection && e.thumbnail ? { url: `${e.thumbnail.url}&size=large`, alt: e.thumbnail.alt || title } : undefined;
  const docImage = doc ? firstImage(doc) : undefined;
  const images = thumb ? [thumb] : docImage ? [docImage] : image ? [{ url: image.url, alt: image.name }] : undefined;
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
  // A guestbook entry (or a reply in one) shows as on the guestbook, with its whole thread.
  if (thread.entry.kind === "guestbook") {
    const rootId = thread.entry.rootId ?? thread.entry.id;
    const root = rootId === thread.entry.id ? thread : await getThread(rootId);
    if (!root) notFound();
    return <GuestbookPermalink thread={root} me={auth.user} options={(await getCommentOptions()) ?? options} />;
  }
  // The post's category is shown with its ancestors.
  const withAncestors: Thread = {
    ...thread,
    entry: { ...thread.entry, category: withPath(categories, thread.entry.category) },
    ancestors: thread.ancestors.map((a) => ({ ...a, category: withPath(categories, a.category) })),
  };
  const [docViews, template] = await Promise.all([docViewsOf(thread.entry), renderEntry(thread.entry)]);
  return <ThreadView thread={withAncestors} me={auth.user} options={options ?? undefined} id={id} docViews={docViews} template={template} />;
}

/**
 * A public document post rendered here on the server (code highlighted, formulas evaluated): the
 * original by "" and each finished translation by its language, each with its table of contents.
 * Protected ones render in the browser once decrypted (their headings, too, only then).
 */
async function docViewsOf(e: Entry): Promise<Record<string, React.ReactNode> | undefined> {
  if (e.deleted || e.protection || e.parentId !== null || e.format !== "doc") return undefined;
  const [{ m, locale }, embeds] = await Promise.all([getI18n(), requestEmbedPolicy()]);
  const views: Record<string, React.ReactNode> = {};
  const original = parseDoc(e.body);
  if (original) views[""] = <DocView doc={original} t={m.doc} locale={locale} lang={e.lang ?? undefined} embeds={embeds} toc />;
  for (const t of e.translations ?? []) {
    if (t.status !== "done") continue;
    const doc = parseDoc(t.body);
    if (doc) views[t.lang] = <DocView doc={doc} t={m.doc} locale={locale} lang={t.lang} embeds={embeds} toc />;
  }
  return views;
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
