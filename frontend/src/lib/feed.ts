import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { isBuiltinLocale, type Locale } from "@/i18n/config";
import { API_INTERNAL_URL } from "./api-server";
import { SITE_TAG, getSite, siteUrl } from "./site";
import { MESSAGES } from "@/i18n/messages";
import { DEFAULT_LOCALE } from "@/i18n/config";
import { docHtml } from "./doc/html";
import { parseDoc } from "./doc/parse";
import { blocksOf, docText } from "./doc/schema";
import type { Category, EntrySummary, Page, Thread } from "./types";

/** One post in a feed, already resolved to absolute URLs and the requested language. */
export interface FeedItem {
  url: string;
  title: string;
  author: string;
  published: string;
  updated: string;
  category: { name: string; url: string } | null;
  tags: string[];
  /** Short plain text; for a protected post just a lock. */
  summary: string;
  /** Full plain text; null for a protected post. */
  body: string | null;
  /** The full text as HTML (documents rendered, plain text as paragraphs); null for a protected post. */
  html: string | null;
  /** A document post's thumbnail, absolute (never for protected posts). */
  thumbnail: { url: string; width: number; height: number; alt: string } | null;
  protected: boolean;
}

export interface Feed {
  title: string;
  description: string;
  siteUrl: string;
  /** The query part both formats share (category, tag, lang), e.g. "?tag=x". */
  query: string;
  lang: Locale | null;
  updated: string;
  items: FeedItem[];
}

export interface FeedRequest {
  category: string | null;
  tag: string | null;
  lang: Locale | null;
}

export const FEED_ITEMS = 20;

/** ?category=<slug>&tag=<tag>&lang=<a language code: ko, en, ja, or a pack's>, cut to sane lengths. */
export function feedRequest(url: string): FeedRequest {
  const p = new URL(url).searchParams;
  const lang = p.get("lang");
  return {
    category: p.get("category")?.slice(0, 64) || null,
    tag: p.get("tag")?.slice(0, 64) || null,
    lang: lang && lang.length <= 35 && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(lang) ? lang : null,
  };
}

/**
 * The newest public posts as an anonymous visitor sees them, cached for a few minutes so feed
 * readers don't hit the API on every poll. Null when the category does not exist.
 */
export async function loadFeed(category: string | null, tag: string | null, lang: Locale | null): Promise<Feed | null> {
  "use cache";
  cacheTag("feed", SITE_TAG);
  cacheLife("minutes");

  const [site, base] = await Promise.all([getSite(), siteUrl()]);
  const list = new URLSearchParams({ pageSize: String(FEED_ITEMS) });
  const shared = new URLSearchParams();
  let suffix = "";
  if (category) {
    const found = (await get<Category[]>("/api/categories"))?.find((c) => c.slug === category);
    if (!found) return null;
    list.set("category", category);
    shared.set("category", category);
    suffix = ` · ${found.name}`;
  }
  if (tag) {
    list.set("tag", tag);
    shared.set("tag", tag);
    suffix += ` · #${tag}`;
  }
  if (lang) {
    list.set("lang", lang);
    shared.set("lang", lang);
  }
  const page = await get<Page<EntrySummary>>(`/api/entries?${list}`);
  if (!page) return null;
  const threads = await Promise.all(
    page.items.map((s) => (s.visibility === "protected" ? Promise.resolve(null) : get<Thread>(`/api/entries/${s.id}`))));
  const abs = (path: string) => new URL(path, base).toString();

  const items = page.items.map((s, i): FeedItem => {
    const entry = threads[i]?.entry;
    const isProtected = s.visibility === "protected";
    const translated = lang && entry?.lang !== lang
      ? entry?.translations?.find((t) => t.lang === lang && t.status === "done") : undefined;
    const raw = isProtected ? null : translated?.body ?? entry?.body ?? s.excerpt;
    // A document (or its translation, a document too) as HTML; its text for the summary.
    const doc = raw !== null && entry?.format === "doc" ? parseDoc(raw) : null;
    const docLang = lang ?? entry?.lang ?? DEFAULT_LOCALE;
    const body = doc ? docText(doc) || [...blocksOf(doc)].find((b) => b.type === "image")?.alt || s.title : raw;
    const thumbnail = !isProtected && s.thumbnail
      ? { url: abs(s.thumbnail.url), width: s.thumbnail.width, height: s.thumbnail.height, alt: s.thumbnail.alt } : null;
    const rendered = doc ? docHtml(doc, { base: String(base), locale: docLang, t: MESSAGES[isBuiltinLocale(docLang) ? docLang : DEFAULT_LOCALE].doc }) : raw === null ? null : paragraphsHtml(raw);
    // A video post leads with its poster (the player itself is only a link in feeds).
    const html = rendered !== null && thumbnail && s.thumbnail?.video
      ? `<p><a href="${xmlEscape(abs(`/e/${s.id}`))}"><img src="${xmlEscape(thumbnail.url)}" width="${thumbnail.width}" height="${thumbnail.height}" alt="${xmlEscape(thumbnail.alt)}"></a></p>\n${rendered}`
      : rendered;
    return {
      url: abs(`/e/${s.id}`),
      title: s.title,
      author: s.author.name,
      published: s.createdAt,
      updated: s.updatedAt,
      category: s.category ? { name: s.category.name, url: abs(`/category/${encodeURIComponent(s.category.slug)}`) } : null,
      tags: s.tags,
      summary: isProtected ? "🔒" : excerpt(body ?? ""),
      body,
      html,
      thumbnail,
      protected: isProtected,
    };
  });
  const updated = items.reduce((max, it) => (it.updated > max ? it.updated : max), items[0]?.updated ?? new Date(0).toISOString());
  const q = shared.toString();
  return {
    title: site.name + suffix,
    description: site.description || site.name,
    siteUrl: abs("/"),
    query: q ? `?${q}` : "",
    lang,
    updated,
    items,
  };
}

/** Anonymous on purpose: a feed shows what anyone may read. */
async function get<T>(path: string): Promise<T | null> {
  const res = await fetch(`${API_INTERNAL_URL}${path}`);
  // A filter the API refuses (a malformed tag, say) is a feed that doesn't exist, like an unknown category.
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`API ${path} -> ${res.status}`);
  return (await res.json()) as T;
}

export const xmlEscape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** Plain text stays plain text: escaped, blank lines become paragraphs, single newlines <br>. */
export function paragraphsHtml(text: string): string {
  return text.trim().split(/\n{2,}/).map((p) => `<p>${xmlEscape(p).replace(/\n/g, "<br>")}</p>`).join("\n");
}

function excerpt(text: string, max = 300): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max).trimEnd()}…`;
}

export function feedResponse(xml: string | null, contentType: string): Response {
  if (xml === null) return new Response("Not found", { status: 404 });
  return new Response(xml, {
    headers: { "Content-Type": `${contentType}; charset=utf-8`, "Cache-Control": "public, max-age=600", "X-Content-Type-Options": "nosniff" },
  });
}
