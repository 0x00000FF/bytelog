import Link from "next/link";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { categoryHref } from "@/lib/format";
import type { Category } from "@/lib/types";
import { getCommentOptions } from "@/lib/guestbook";
import { Icon, faBookOpen, faFolder, faRss, faTag } from "./icons";
import "@/styles/categories.css";

interface TagCount { name: string; count: number }

/** One level of the category tree; counts take in the posts of subcategories. */
function CategoryBranch({ list, parentId }: { list: Category[]; parentId: number | null }) {
  const kids = list.filter((c) => c.parentId === parentId);
  if (kids.length === 0) return null;
  return (
    <ul className={parentId === null ? "side-categories" : "side-categories nested"}>
      {kids.map((c) => (
        <li key={c.slug}>
          <span className="side-category">
            <Link href={categoryHref(c.slug)}>{c.name}</Link> <span className="count">{c.totalPostCount}</span>
          </span>
          <CategoryBranch list={list} parentId={c.id} />
        </li>
      ))}
    </ul>
  );
}

export async function Sidebar() {
  const [categories, tags, { m }, options] = await Promise.all([
    apiGet<Category[]>("/api/categories").then((c) => c ?? []),
    apiGet<TagCount[]>("/api/tags").then((t) => t ?? []),
    getI18n(),
    getCommentOptions(),
  ]);
  return (
    <>
      {categories.length > 0 && (
        <section className="side-section">
          <h2 className="side-title"><Icon icon={faFolder} /> {m.entry.sidebar.categories}</h2>
          <CategoryBranch list={categories} parentId={null} />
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
      {options.guestbook && (
        <section className="side-section">
          <Link href="/guestbook" className="side-feed side-guestbook"><Icon icon={faBookOpen} /> {m.nav.guestbook}</Link>
        </section>
      )}
      <section className="side-section">
        {/* A file, not a page: a plain link, no client-side navigation. */}
        <a href="/rss.xml" className="side-feed" type="application/rss+xml"><Icon icon={faRss} /> {m.entry.sidebar.rss}</a>
      </section>
    </>
  );
}
