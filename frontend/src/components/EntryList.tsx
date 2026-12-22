"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/client";
import { categoryHref } from "@/lib/format";
import type { EntrySummary, Page } from "@/lib/types";
import { AuthorLink } from "./Avatar";
import { ThemeSlots } from "./ThemeSlots";
import { VisibilityBadge } from "./VisibilityBadge";
import { EntryThumb, PhotoBadge } from "./EntryThumb";
import { Icon, faChevronLeft, faChevronRight, faFolder, faLanguage, faReply, faTag } from "./icons";
import "@/styles/translate.css";

export function TagList({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <ul className="tags">
      {tags.map((t) => (
        <li key={t}>
          <Link href={`/?tag=${encodeURIComponent(t)}`} className="tag">
            <Icon icon={faTag} /> {t}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** A language's name in the page's language ("Translated from Korean"). */
function languageIn(locale: string, lang: string): string | undefined {
  try {
    return new Intl.DisplayNames([locale], { type: "language" }).of(lang);
  } catch {
    return undefined;
  }
}

export function EntryList({ page, basePath, query = {}, showAllBadges = false, cards }: {
  page: Page<EntrySummary>;
  basePath: string;
  query?: Record<string, string>;
  showAllBadges?: boolean;
  /** The theme's card template, rendered on the server per post (lib/theme-regions). */
  cards?: Record<string, React.ReactNode>;
}) {
  const { m, fmt, dateTime, locale, langName } = useI18n();
  if (page.items.length === 0) return <p className="empty">{m.entry.noPosts}</p>;
  const pages = Math.max(1, Math.ceil(page.total / page.pageSize));
  const href = (p: number) => `${basePath}?${new URLSearchParams({ ...query, page: String(p) })}`;

  return (
    <>
      <ol className="entry-list">
        {page.items.map((e) => {
          // In a sentence the original's language is named in the page's language ("Translated from Korean").
          const from = e.lang ? fmt(m.translate.translatedFrom, { lang: languageIn(locale, e.lang) ?? langName(e.lang) }) : m.translate.translated;
          const translatedMark = e.translated && (
            <span className="translated-mark" role="img" aria-label={from} title={from}>
              <Icon icon={faLanguage} />
            </span>
          );
          const card = cards?.[e.id];
          if (card) {
            return (
              <li key={e.id} className="entry-card themed">
                <ThemeSlots slots={{
                  badges: <><VisibilityBadge visibility={e.visibility} showPublic={showAllBadges} publishAt={e.publishAt} /><PhotoBadge thumb={e.thumbnail} /></>,
                  thumb: <EntryThumb thumb={e.thumbnail} href={`/e/${e.id}`} />,
                  translated: translatedMark,
                  category: e.category && <Link href={categoryHref(e.category.slug)} className="category-link"><Icon icon={faFolder} /> {e.category.name}</Link>,
                  tags: <TagList tags={e.tags} />,
                  replies: e.replyCount !== null && e.replyCount > 0 && <span className="replies"><Icon icon={faReply} /> {e.replyCount}</span>,
                  author: <AuthorLink author={e.author} />,
                }}>{card}</ThemeSlots>
              </li>
            );
          }
          return (
          <li key={e.id} className={`entry-card${e.thumbnail ? " has-thumb" : ""}`}>
            <div className="entry-card-text">
            <h2 className="entry-card-title">
              <Link href={`/e/${e.id}`} lang={e.translated ? locale : e.lang ?? undefined}>{e.title}</Link>
              {e.translated && (
                <span className="translated-mark" role="img"
                  aria-label={from} title={from}>
                  <Icon icon={faLanguage} />
                </span>
              )}{" "}
              <VisibilityBadge visibility={e.visibility} showPublic={showAllBadges} publishAt={e.publishAt} />
              <PhotoBadge thumb={e.thumbnail} />
            </h2>
            {e.excerpt && (
              // One flowing line of text: paragraph breaks would leave "…" alone on the clamped last line.
              <p className="excerpt" lang={e.translated ? locale : e.lang ?? undefined}>{e.excerpt.replace(/\s*\n+\s*/g, " ")}</p>
            )}
            <div className="meta">
              {e.category && (
                <Link href={categoryHref(e.category.slug)} className="category-link">
                  <Icon icon={faFolder} /> {e.category.name}
                </Link>
              )}
              <AuthorLink author={e.author} />
              <time dateTime={e.createdAt}>{dateTime(e.createdAt)}</time>
              {e.replyCount !== null && e.replyCount > 0 && (
                <span>
                  <Icon icon={faReply} /> {e.replyCount}
                </span>
              )}
            </div>
            <TagList tags={e.tags} />
            </div>
            <EntryThumb thumb={e.thumbnail} href={`/e/${e.id}`} />
          </li>
          );
        })}
      </ol>
      {pages > 1 && (
        <nav className="pager">
          {page.page > 1 ? <Link href={href(page.page - 1)}><Icon icon={faChevronLeft} /> {m.common.previous}</Link> : <span />}
          <span className="muted" dir="ltr">{page.page} / {pages}</span>
          {page.page < pages ? <Link href={href(page.page + 1)}>{m.common.next} <Icon icon={faChevronRight} /></Link> : <span />}
        </nav>
      )}
    </>
  );
}
