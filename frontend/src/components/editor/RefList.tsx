"use client";

import { useI18n } from "@/i18n/client";
import { refHref, refKind, refProblem, type Ref } from "@/lib/doc/schema";

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

/**
 * The post's references, made from its citations: numbered as they are first cited (uncited ones,
 * from older posts, follow), each with links back to where it is cited. Read-only: a source is
 * edited from its citation in the text.
 */
export function RefList({ refs, numbers, sites, onJump }: {
  refs: Ref[];
  numbers: Map<string, number>;
  /** How many places cite each reference (in reading order). */
  sites: Map<string, number>;
  onJump: (refId: string, index: number) => void;
}) {
  const { m, fmt } = useI18n();
  const t = m.editor.cite;
  if (!refs.length) return null;
  const sorted = [...refs].sort((a, b) => (numbers.get(a.id) ?? 0) - (numbers.get(b.id) ?? 0));
  return (
    <section className="ed-refs" aria-label={t.heading}>
      <h2 className="ed-refs-title">{t.heading}</h2>
      <ol className="ed-refs-list">
        {sorted.map((r) => {
          const n = numbers.get(r.id);
          const count = sites.get(r.id) ?? 0;
          const problem = refProblem(r);
          const bad = problem !== null && problem !== "title";
          const kind = refKind(r);
          const href = refHref(r);
          const volumeIssue = r.volume ? (r.issue ? `${r.volume}(${r.issue})` : r.volume) : r.issue ? `(${r.issue})` : "";
          const pages = r.pageStart ? (r.pageEnd ? `${r.pageStart}–${r.pageEnd}` : r.pageStart) : "";
          // Fields of another kind (left from switching kinds) are dropped on save; not shown either.
          const meta = kind === "entry" ? (r.entryId ? `/e/${r.entryId}` : "")
            : kind === "web" ? r.authors ?? ""
              : [r.authors, r.date, r.publisher, volumeIssue, pages].filter(Boolean).join(", ");
          return (
            <li key={r.id} className={`ed-ref${count ? "" : " uncited"}`} data-ref={r.id}>
              <span className="ed-ref-n">{n}</span>
              <span className="ed-ref-body">
                {count > 0 && (
                  <span className="ed-ref-back">
                    {Array.from({ length: count }, (_, i) => (
                      <button key={i} type="button" className="link-button" title={t.jump} aria-label={`${t.jump} ${count > 1 ? LETTERS[i % 26] : ""}`.trim()}
                        onClick={() => onJump(r.id, i)}>
                        {count > 1 ? `^${LETTERS[i % 26]}` : "^"}
                      </button>
                    ))}
                  </span>
                )}
                <span className="ed-ref-kind" data-kind={kind}>{t.kinds[kind]}</span>
                {r.title && <span className="ed-ref-title">{r.title}</span>}
                {meta && <span className="ed-ref-meta">{meta}</span>}
                {!bad && href && kind !== "entry" && (
                  <a className="ed-ref-url" href={href} target="_blank" rel="noopener noreferrer nofollow">{r.doi ? `doi:${r.doi}` : href}</a>
                )}
                {bad && <span className="ed-ref-url invalid" title={t.badUrl}>{r.url ?? r.doi ?? r.entryId ?? r.date}</span>}
                {r.note && <span className="ed-ref-note">{r.note}</span>}
                {!r.title && !meta && !href && !r.note && <span className="muted">{fmt(t.untitled, { n: n ?? "" })}</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
