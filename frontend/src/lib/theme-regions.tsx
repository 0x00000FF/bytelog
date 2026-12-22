import "server-only";
import { getI18n } from "@/i18n/server";
import type { I18n } from "@/i18n/core";
import { getSiteTheme } from "./extensions-server";
import { categoryHref, entryHref } from "./format";
import { regionRenderer, renderRegion } from "./theme-templates";
import type { Author, CategoryRef, Entry, EntrySummary } from "./types";

/**
 * The page contexts theme templates get (context v1). Only what the page shows anyway, as the API
 * already filtered it for this viewer: titles in the reader's language where the core picks them,
 * guests' names as the server masked them, nothing of protected posts beyond their list entry.
 * Addresses are this site's paths. Changing a field's meaning needs a new context version.
 */

const author = (a: Author | null) => a && ({
  name: a.name, username: a.kind === "guest" ? "" : a.username, kind: a.kind,
  url: a.kind === "guest" ? "" : `/u/${encodeURIComponent(a.username)}`,
  avatarUrl: a.avatarUrl ?? "",
});
const category = (c: CategoryRef | null) => c && ({
  name: c.name, url: categoryHref(c.slug), ancestors: (c.ancestors ?? []).map((a) => ({ name: a.name, url: categoryHref(a.slug) })),
});
const tags = (list: string[]) => list.map((t) => ({ name: t, url: `/?tag=${encodeURIComponent(t)}` }));

function cardContext(e: EntrySummary, i18n: I18n) {
  return {
    locale: i18n.locale,
    entry: {
      id: e.id, url: entryHref(e.id), title: e.title, excerpt: e.excerpt.replace(/\s*\n+\s*/g, " "),
      lang: (e.translated ? i18n.locale : e.lang) ?? "", translated: !!e.translated, visibility: e.visibility,
      createdAt: e.createdAt, createdAtText: i18n.dateTime(e.createdAt), updatedAt: e.updatedAt,
      author: author(e.author), category: category(e.category), tags: tags(e.tags), replyCount: e.replyCount ?? 0,
      thumbnail: e.thumbnail ? { url: e.thumbnail.url, width: e.thumbnail.width, height: e.thumbnail.height, alt: e.thumbnail.alt, video: e.thumbnail.video } : null,
    },
  };
}

/** The theme's card per post of a list page, or undefined when the theme has no card template. */
export async function renderCards(items: EntrySummary[]): Promise<Record<string, React.ReactNode> | undefined> {
  const theme = await getSiteTheme();
  if (!theme.templates.card || items.length === 0) return undefined;
  const [i18n, render] = await Promise.all([getI18n(), regionRenderer(theme, "card")]);
  if (!render) return undefined;
  const out: Record<string, React.ReactNode> = {};
  for (const e of items) {
    // A private (or scheduled) post's title and excerpt never reach a theme: the core draws its card.
    if (e.visibility === "private") continue;
    const node = render(cardContext(e, i18n));
    if (node === null) return undefined; // one failed or the page's budget ran out: the core's list for all of them
    out[e.id] = node;
  }
  return out;
}

/** The theme's markup of a post's page, or null for the core's own. */
export async function renderEntry(entry: Entry): Promise<React.ReactNode | null> {
  const theme = await getSiteTheme();
  // A private post's page is the core's own: its title and details never reach a theme.
  if (!theme.templates.entry || entry.deleted || entry.visibility === "private") return null;
  const i18n = await getI18n();
  const done = (entry.translations ?? []).filter((t) => t.status === "done" && t.lang !== entry.lang);
  // The title the page opens with (ThreadView shows the reader's language when it is there).
  const shown = !entry.protection && entry.lang !== i18n.locale ? done.find((t) => t.lang === i18n.locale) : undefined;
  return renderRegion(theme, "entry", {
    locale: i18n.locale,
    entry: {
      id: entry.id, url: entryHref(entry.id), title: (shown ? shown.title ?? entry.title : entry.title) ?? "",
      lang: (shown ? shown.lang : entry.lang) ?? "", visibility: entry.visibility, protected: !!entry.protection,
      createdAt: entry.createdAt, createdAtText: i18n.dateTime(entry.createdAt),
      updatedAt: entry.updatedAt, updatedAtText: i18n.dateTime(entry.updatedAt), edited: entry.updatedAt !== entry.createdAt,
      author: author(entry.author), category: category(entry.category), tags: tags(entry.tags),
      translations: done.map((t) => t.lang),
    },
  });
}
