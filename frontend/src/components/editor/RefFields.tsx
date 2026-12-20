"use client";

import { useEffect, useRef } from "react";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { REF_KINDS, REF_LIMITS, parseDoi, parseEntryId, refKind, type Ref, type RefKind } from "@/lib/doc/schema";

type Field = Exclude<keyof Ref, "id" | "kind">;

/**
 * A reference's kind and that kind's fields: the same form wherever a source is written (a new
 * one, the first one, or one opened from its citation). A post of this site is named by its
 * address; its title is filled in when it can be read and none was written.
 */
export function RefFields({ value, onChange, invalid, autoFocus }: {
  value: Ref;
  onChange: (patch: Partial<Ref>) => void;
  /** The field to mark (the first that is wrong). */
  invalid?: Field | null;
  autoFocus?: boolean;
}) {
  const { m } = useI18n();
  const t = m.editor.cite;
  const kind = refKind(value);
  const first = useRef<HTMLInputElement>(null);
  const titled = useRef(!!value.title?.trim());
  useEffect(() => { titled.current = !!value.title?.trim(); });

  // A post of this site: fill in its title once its address is whole.
  const entryId = kind === "entry" ? value.entryId : undefined;
  const changeRef = useRef(onChange);
  useEffect(() => { changeRef.current = onChange; });
  useEffect(() => {
    if (!entryId || !/^[A-Za-z0-9]{12}$/.test(entryId) || titled.current) return;
    let live = true;
    api<{ entry: { title: string | null } }>(`/api/entries/${encodeURIComponent(entryId)}`)
      .then((r) => { if (live && !titled.current && r.entry.title) changeRef.current({ title: r.entry.title }); })
      .catch(() => {});
    return () => { live = false; };
  }, [entryId]);

  const input = (f: Field, label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input key={f} placeholder={label} aria-label={label} value={value[f] ?? ""} maxLength={REF_LIMITS[f]} data-field={f}
      className={invalid === f ? "invalid" : undefined} aria-invalid={invalid === f || undefined}
      onChange={(e) => onChange({ [f]: e.target.value })} {...extra} />
  );

  const setKind = (k: RefKind) => {
    if (k === kind) return;
    onChange({ kind: k === "web" ? undefined : k });
    requestAnimationFrame(() => first.current?.focus());
  };

  /** One box for a publication's DOI or URL: whichever it looks like. */
  const locator = value.doi ?? value.url ?? "";
  const setLocator = (raw: string) => {
    const doiLike = /^\s*(doi:|https?:\/\/(dx\.)?doi\.org\/|10\.)/i.test(raw);
    onChange(doiLike ? { doi: parseDoi(raw) ?? raw, url: undefined } : { url: raw, doi: undefined });
  };

  return (
    <>
      <div className="segmented ed-ref-kinds" role="group" aria-label={t.kind}>
        {REF_KINDS.map((k) => (
          <button key={k} type="button" className={k === kind ? "selected" : undefined} aria-pressed={k === kind}
            onMouseDown={(e) => e.preventDefault()} onClick={() => setKind(k)}>{t.kinds[k]}</button>
        ))}
      </div>
      {kind === "entry" && (
        <>
          <input ref={first} autoFocus={autoFocus} placeholder={t.fields.entry} aria-label={t.fields.entry} data-field="entryId"
            value={value.entryId ?? ""} maxLength={2048} spellCheck={false}
            className={invalid === "entryId" ? "invalid" : undefined} aria-invalid={invalid === "entryId" || undefined}
            onChange={(e) => onChange({ entryId: parseEntryId(e.target.value, window.location.origin) ?? e.target.value })} />
          {input("title", t.fields.title)}
        </>
      )}
      {kind === "web" && (
        <>
          <input ref={first} autoFocus={autoFocus} placeholder={t.fields.title} aria-label={t.fields.title} data-field="title"
            value={value.title ?? ""} maxLength={REF_LIMITS.title}
            className={invalid === "title" ? "invalid" : undefined} aria-invalid={invalid === "title" || undefined}
            onChange={(e) => onChange({ title: e.target.value })} />
          {input("url", t.fields.url, { spellCheck: false })}
          {input("authors", t.fields.authors)}
        </>
      )}
      {kind === "publication" && (
        <>
          <input ref={first} autoFocus={autoFocus} placeholder={t.fields.title} aria-label={t.fields.title} data-field="title"
            value={value.title ?? ""} maxLength={REF_LIMITS.title}
            className={invalid === "title" ? "invalid" : undefined} aria-invalid={invalid === "title" || undefined}
            onChange={(e) => onChange({ title: e.target.value })} />
          {input("authors", t.fields.authors)}
          <div className="ed-ref-row">
            {input("date", t.fields.date, { inputMode: "numeric" })}
            {input("publisher", t.fields.publisher)}
          </div>
          <div className="ed-ref-row ed-ref-row-small">
            {input("volume", t.fields.volume)}
            {input("issue", t.fields.issue)}
            {input("pageStart", t.fields.pageStart)}
            {input("pageEnd", t.fields.pageEnd)}
          </div>
          <input placeholder={t.fields.locator} aria-label={t.fields.locator} value={locator} maxLength={REF_LIMITS.url} spellCheck={false}
            data-field="locator" className={invalid === "doi" || invalid === "url" ? "invalid" : undefined}
            aria-invalid={invalid === "doi" || invalid === "url" || undefined}
            onChange={(e) => setLocator(e.target.value)} />
        </>
      )}
      <textarea placeholder={t.fields.note} aria-label={t.fields.note} value={value.note ?? ""} rows={2} maxLength={REF_LIMITS.note}
        data-field="note" onChange={(e) => onChange({ note: e.target.value })} />
    </>
  );
}
