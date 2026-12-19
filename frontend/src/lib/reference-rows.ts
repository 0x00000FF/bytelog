import type { ReferenceInput, ReferenceKind } from "./types";

/**
 * References as the old separate reference list kept them (in drafts from before the block
 * editor, and on replies, which keep theirs unchanged): one editable row of strings each.
 */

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
