import Link from "next/link";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { categoryHref } from "@/lib/format";
import type { Category } from "@/lib/types";
import { Icon, faFolder, faRss, faTag } from "./icons";

interface TagCount { name: string; count: number }

export async function Sidebar() {
  const [categories, tags, { m }] = await Promise.all([
    apiGet<Category[]>("/api/categories").then((c) => c ?? []),
    apiGet<TagCount[]>("/api/tags").then((t) => t ?? []),
    getI18n(),
  ]);
  return (
    <>
      {categories.length > 0 && (
        <section className="side-section">
          <h2 className="side-title"><Icon icon={faFolder} /> {m.entry.sidebar.categories}</h2>
          <ul className="side-categories">
            {categories.map((c) => (
              <li key={c.slug}>
                <Link href={categoryHref(c.slug)}>{c.name}</Link> <span className="count">{c.postCount}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {tags.length > 0 && (
        <section className="side-section">
          <h2 className="side-title"><Icon icon={faTag} /> {m.entry.sidebar.tags}</h2>
          <ul className="side-tags">
            {tags.slice(0, 40).map((t) => (
              <li key={t.name}>
                <Link href={`/?tag=${encodeURIComponent(t.name)}`} className="tag">
                  {t.name} <span className="count">{t.count}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="side-section">
        {/* A file, not a page: a plain link, no client-side navigation. */}
        <a href="/rss.xml" className="side-feed" type="application/rss+xml"><Icon icon={faRss} /> {m.entry.sidebar.rss}</a>
      </section>
    </>
  );
}
