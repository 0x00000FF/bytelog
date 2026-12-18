"use client";

import type { ReferenceInput, ReferenceKind } from "@/lib/types";
import { Icon, faPlus, faXmark } from "./icons";

/** Editable form of one reference; every field is a string while editing. */
export interface ReferenceRow {
  kind: ReferenceKind;
  entry: string;
  label: string;
  authors: string;
  title: string;
  date: string;
  publisher: string;
  volume: string;
  issue: string;
  pageStart: string;
  pageEnd: string;
  /** publication: DOI or URL; web: URL */
  locator: string;
}

const KINDS: { kind: ReferenceKind; label: string }[] = [
  { kind: "publication", label: "논문·도서" },
  { kind: "web", label: "웹" },
  { kind: "entry", label: "글" },
];

const emptyRow = (kind: ReferenceKind): ReferenceRow => ({
  kind, entry: "", label: "", authors: "", title: "", date: "", publisher: "", volume: "", issue: "", pageStart: "", pageEnd: "", locator: "",
});

export function toRow(r: ReferenceInput): ReferenceRow {
  return {
    ...emptyRow(r.kind),
    entry: r.entryId ?? "",
    label: r.label ?? "",
    authors: r.authors ?? "",
    title: r.title ?? "",
    date: r.date ?? "",
    publisher: r.publisher ?? "",
    volume: r.volume ?? "",
    issue: r.issue ?? "",
    pageStart: r.pageStart ?? "",
    pageEnd: r.pageEnd ?? "",
    locator: r.doi ?? r.url ?? "",
  };
}

const ENTRY_ID = /^[A-Za-z0-9]{12}$/;

/** "AbCdEfGh1234", "/e/AbCdEfGh1234" or this site's permalink → the entry id. */
function parseEntry(raw: string): string | null {
  const t = raw.trim();
  if (ENTRY_ID.test(t)) return t;
  try {
    const u = new URL(t, window.location.origin);
    const m = u.pathname.match(/^\/e\/([A-Za-z0-9]{12})\/?$/);
    return m && u.origin === window.location.origin ? m[1] : null;
  } catch {
    return null;
  }
}

const isDoi = (s: string) => /^(doi:|https?:\/\/(dx\.)?doi\.org\/)?10\.\d{4,9}\//i.test(s.trim());

/** Builds the API shape; empty rows are dropped, anything else is left for the server to validate. */
export function toInput(r: ReferenceRow): ReferenceInput | null {
  const v = (s: string) => (s.trim() ? s.trim() : undefined);
  if (r.kind === "entry") {
    if (!r.entry.trim()) return null;
    return { kind: "entry", entryId: parseEntry(r.entry) ?? r.entry.trim(), label: v(r.label) };
  }
  if (r.kind === "web") {
    if (![r.authors, r.title, r.locator].some((x) => x.trim())) return null;
    return { kind: "web", authors: v(r.authors), title: v(r.title), url: v(r.locator) };
  }
  const fields = [r.authors, r.date, r.title, r.publisher, r.volume, r.issue, r.pageStart, r.pageEnd, r.locator];
  if (!fields.some((x) => x.trim())) return null;
  const locator = v(r.locator);
  return {
    kind: "publication",
    authors: v(r.authors), date: v(r.date), title: v(r.title), publisher: v(r.publisher),
    volume: v(r.volume), issue: v(r.issue), pageStart: v(r.pageStart), pageEnd: v(r.pageEnd),
    ...(locator ? (isDoi(locator) ? { doi: locator } : { url: locator }) : {}),
  };
}

export function ReferenceEditor({ rows, onChange }: { rows: ReferenceRow[]; onChange: (rows: ReferenceRow[]) => void }) {
  const set = (i: number, patch: Partial<ReferenceRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const field = (i: number, key: keyof ReferenceRow, placeholder: string, className = "") => (
    <input
      className={className}
      placeholder={placeholder}
      aria-label={placeholder}
      value={rows[i][key]}
      onChange={(e) => set(i, { [key]: e.target.value })}
    />
  );

  return (
    <div className="refs-editor">
      {rows.map((r, i) => (
        <fieldset key={i} className="ref-card">
          <div className="ref-card-head">
            <div className="segmented" role="radiogroup" aria-label="레퍼런스 종류">
              {KINDS.map((k) => (
                <button key={k.kind} type="button" role="radio" aria-checked={r.kind === k.kind}
                  className={r.kind === k.kind ? "selected" : ""} onClick={() => set(i, { kind: k.kind })}>
                  {k.label}
                </button>
              ))}
            </div>
            <button type="button" className="icon-button" aria-label="레퍼런스 삭제" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
              <Icon icon={faXmark} />
            </button>
          </div>

          {r.kind === "publication" && (
            <div className="ref-grid publication">
              {field(i, "authors", "저자", "span-2")}
              {field(i, "date", "일자 (YYYY-MM-DD)")}
              {field(i, "title", "제목", "span-3")}
              {field(i, "publisher", "출판사·학술지", "span-3")}
              {field(i, "volume", "권")}
              {field(i, "issue", "호")}
              <div className="pages">
                {field(i, "pageStart", "시작쪽")}<span>–</span>{field(i, "pageEnd", "끝쪽")}
              </div>
              {field(i, "locator", "DOI 또는 URL", "span-3")}
            </div>
          )}
          {r.kind === "web" && (
            <div className="ref-grid web">
              {field(i, "authors", "저자")}
              {field(i, "title", "제목")}
              {field(i, "locator", "URL")}
            </div>
          )}
          {r.kind === "entry" && (
            <div className="ref-grid web">
              {field(i, "entry", "글 링크 또는 ID")}
              {field(i, "label", "설명")}
            </div>
          )}
        </fieldset>
      ))}
      <button type="button" className="link-button" onClick={() => onChange([...rows, emptyRow("publication")])}>
        <Icon icon={faPlus} /> 레퍼런스 추가
      </button>
    </div>
  );
}
