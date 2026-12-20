import { refHref, refKind, type Ref } from "@/lib/doc/schema";

/** Joins the present parts with ", ". */
function Parts({ parts }: { parts: React.ReactNode[] }) {
  const present = parts.filter((p) => p !== null && p !== undefined && p !== false && p !== "");
  return <>{present.map((p, i) => <span key={i}>{i > 0 && ", "}{p}</span>)}</>;
}

const external = { rel: "noopener noreferrer nofollow ugc", target: "_blank" } as const;

/**
 * A reference as cited, by its kind (its note is shown by the caller):
 *   web:         저자, 제목 (linked to its URL)
 *   publication: 저자, 일자, 제목, 출판사, 권(호), 시작쪽–끝쪽, DOI or URL
 *   entry:       the post's title as written, linked to the post
 */
export function RefText({ r }: { r: Ref }) {
  const kind = refKind(r);
  const href = refHref(r);
  if (kind === "entry") {
    return href ? <a href={href} className="doc-ref-main">{r.title || href}</a> : <span className="doc-ref-main">{r.title}</span>;
  }
  if (kind === "web") {
    const text = r.title || r.url || "";
    const main = href ? <a href={href} className="doc-ref-main" {...external}>{text}</a> : <span className="doc-ref-main">{text}</span>;
    return <Parts parts={[r.authors, main]} />;
  }
  const volumeIssue = r.volume ? (r.issue ? `${r.volume}(${r.issue})` : r.volume) : r.issue ? `(${r.issue})` : null;
  const pages = r.pageStart ? (r.pageEnd ? `${r.pageStart}–${r.pageEnd}` : r.pageStart) : null;
  const locator = href && <a href={href} {...external}>{r.doi ? `doi:${r.doi}` : href}</a>;
  return <Parts parts={[r.authors, r.date, r.title && <cite className="doc-ref-main">{r.title}</cite>, r.publisher, volumeIssue, pages, locator]} />;
}
