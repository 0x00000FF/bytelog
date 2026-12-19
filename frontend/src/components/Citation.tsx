"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/client";
import { entryHref } from "@/lib/format";
import { safeHttpUrl } from "@/lib/protected-crypto";
import type { CitationFields, ReferenceKind } from "@/lib/types";
import { Icon, faArrowUpRightFromSquare } from "./icons";

export interface CitationProps extends CitationFields {
  kind: ReferenceKind;
  entryId?: string | null;
  label?: string | null;
  unavailable?: boolean;
  deleted?: boolean;
}

function ExternalLink({ url, children }: { url: string; children?: React.ReactNode }) {
  const safe = safeHttpUrl(url);
  if (!safe) return <span>{url}</span>;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer nofollow ugc" className="citation-link">
      {children ?? safe} <Icon icon={faArrowUpRightFromSquare} />
    </a>
  );
}

/** Joins the present parts with ", ". */
function Parts({ parts }: { parts: React.ReactNode[] }) {
  const present = parts.filter((p) => p !== null && p !== undefined && p !== false && p !== "");
  return <>{present.map((p, i) => <span key={i}>{i > 0 && ", "}{p}</span>)}</>;
}

/**
 * publication: 저자, 일자, 제목, 출판사, 권(호), 시작쪽–끝쪽, DOI 또는 URL
 * web:         저자, 제목, URL
 * entry:       a link to the entry
 */
export function Citation(r: CitationProps) {
  const { m } = useI18n();
  if (r.kind === "entry") {
    if (r.unavailable || !r.entryId) return <span className="muted">{r.label ? `${r.label} — ` : ""}{r.deleted ? m.entry.deleted : m.entry.unavailable}</span>;
    return (
      <Link href={entryHref(r.entryId)}>
        {r.label ?? r.title ?? r.entryId}
        {r.label && r.title && <span className="muted"> · {r.title}</span>}
      </Link>
    );
  }

  if (r.kind === "web") {
    return <Parts parts={[r.authors, r.title && <cite>{r.title}</cite>, r.url && <ExternalLink url={r.url} />]} />;
  }

  const volumeIssue = r.volume ? (r.issue ? `${r.volume}(${r.issue})` : r.volume) : r.issue ? `(${r.issue})` : null;
  const pages = r.pageStart ? (r.pageEnd ? `${r.pageStart}–${r.pageEnd}` : r.pageStart) : null;
  const locator = r.doi
    ? <ExternalLink url={`https://doi.org/${encodeURI(r.doi)}`}>{`https://doi.org/${r.doi}`}</ExternalLink>
    : r.url && <ExternalLink url={r.url} />;
  return <Parts parts={[r.authors, r.date, r.title && <cite>{r.title}</cite>, r.publisher, volumeIssue, pages, locator]} />;
}
