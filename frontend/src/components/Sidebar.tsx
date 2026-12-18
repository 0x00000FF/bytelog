import Link from "next/link";
import { apiGet } from "@/lib/api-server";
import { categoryHref } from "@/lib/format";
import type { Category } from "@/lib/types";
import { Icon, faFolder, faTag } from "./icons";

interface TagCount { name: string; count: number }

export async function Sidebar() {
  const [categories, tags] = await Promise.all([
    apiGet<Category[]>("/api/categories").then((c) => c ?? []),
    apiGet<TagCount[]>("/api/tags").then((t) => t ?? []),
  ]);
  return (
    <>
      {categories.length > 0 && (
        <section className="side-section">
          <h2 className="side-title"><Icon icon={faFolder} /> 카테고리</h2>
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
          <h2 className="side-title"><Icon icon={faTag} /> 태그</h2>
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
    </>
  );
}
