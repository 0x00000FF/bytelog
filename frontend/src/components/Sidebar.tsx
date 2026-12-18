import Link from "next/link";
import { apiGet } from "@/lib/api-server";
import { Icon, faTag } from "./icons";

interface TagCount { name: string; count: number }

export async function Sidebar() {
  const tags = (await apiGet<TagCount[]>("/api/tags")) ?? [];
  return (
    <>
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
