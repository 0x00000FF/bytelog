"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { MAX_NOTE_LENGTH, cleanNote, type Ref } from "@/lib/doc/schema";
import { Icon, faCheck, faPlus, faXmark } from "../icons";
import { safeHref } from "./schema";

/**
 * A form inside the composer's own form (forms can't nest): Enter in a field or a click on a
 * `data-submit` button submits it, and never the composer.
 */
export function SubForm({ onSubmit, children, className, style, onKeyDown, divRef, ...rest }: {
  onSubmit: () => void;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  divRef?: React.Ref<HTMLDivElement>;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "onSubmit" | "onKeyDown">) {
  return (
    <div {...rest} ref={divRef} role={rest.role ?? "form"} className={className} style={style}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.defaultPrevented) return;
        const el = e.target as HTMLElement;
        if (e.key === "Enter" && el.tagName === "INPUT" && !e.nativeEvent.isComposing) { e.preventDefault(); onSubmit(); }
      }}
      onClick={(e) => {
        const b = (e.target as HTMLElement).closest("button[data-submit]");
        if (b && !(b as HTMLButtonElement).disabled && e.currentTarget.contains(b)) { e.preventDefault(); onSubmit(); }
      }}>
      {children}
    </div>
  );
}

/** Where a popover sits, relative to the editor's frame. */
export interface Anchor { left: number; top: number }

/** Closes on Escape or a click outside (the toolbar and popovers keep the main editor's selection). */
function useDismiss(ref: React.RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(() => {
    const away = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [ref, onClose]);
}

export interface MenuItem {
  key: string;
  label: string;
  icon?: Parameters<typeof Icon>[0]["icon"];
  disabled?: boolean;
  danger?: boolean;
  /** Shown as checked (the block's current kind). */
  checked?: boolean;
  onSelect: () => void;
}

/** A keyboard-driven menu (arrows, Home/End, Enter, Escape, letters). */
export function Menu({ items, onClose, anchor, label, className }: {
  items: (MenuItem | "separator")[];
  onClose: () => void;
  anchor: Anchor;
  label: string;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const choosable = items.filter((x): x is MenuItem => x !== "separator" && !x.disabled);
  const [active, setActive] = useState(0);
  useDismiss(root, onClose);
  useEffect(() => { root.current?.focus(); }, []);
  useEffect(() => { root.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" }); }, [active]);
  const pick = (item: MenuItem) => { onClose(); item.onSelect(); };
  return (
    <div ref={root} role="menu" aria-label={label} tabIndex={-1} className={`ed-menu ed-keep-focus${className ? ` ${className}` : ""}`}
      style={{ left: anchor.left, top: anchor.top }}
      onKeyDown={(e) => {
        const last = choosable.length - 1;
        if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(last, a + 1)); }
        else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
        else if (e.key === "Home") { e.preventDefault(); setActive(0); }
        else if (e.key === "End") { e.preventDefault(); setActive(last); }
        else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (choosable[active]) pick(choosable[active]); }
        else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); onClose(); }
        else if (e.key.length === 1 && /\S/.test(e.key)) {
          const k = e.key.toLowerCase();
          const hit = choosable.findIndex((x, i) => i > active && x.label.toLowerCase().startsWith(k));
          const any = hit >= 0 ? hit : choosable.findIndex((x) => x.label.toLowerCase().startsWith(k));
          if (any >= 0) setActive(any);
        }
      }}>
      {items.map((item, i) => {
        if (item === "separator") return <div key={`s${i}`} className="ed-menu-sep" role="separator" />;
        const index = choosable.indexOf(item);
        return (
          <button key={item.key} type="button" role="menuitem" tabIndex={-1} disabled={item.disabled}
            data-key={item.key}
            className={`ed-menu-item${index === active ? " active" : ""}${item.danger ? " danger" : ""}`}
            onPointerEnter={() => index >= 0 && setActive(index)}
            onClick={() => pick(item)}>
            {item.icon ? <Icon icon={item.icon} fixedWidth /> : <span className="ed-menu-noicon" />}
            <span>{item.label}</span>
            {item.checked && <Icon icon={faCheck} className="ed-menu-check" />}
          </button>
        );
      })}
    </div>
  );
}

// ---- link ------------------------------------------------------------------------------------------

export function LinkPopover({ anchor, initial, onApply, onRemove, onClose }: {
  anchor: Anchor;
  initial: string;
  onApply: (href: string) => void;
  onRemove?: () => void;
  onClose: () => void;
}) {
  const { m } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState(initial);
  const [bad, setBad] = useState(false);
  useDismiss(root, onClose);
  return (
    <SubForm divRef={root} className="ed-popover ed-keep-focus" style={{ left: anchor.left, top: anchor.top }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } }}
      onSubmit={() => {
        const raw = url.trim();
        const href = safeHref(raw) ?? (/^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(raw) ? safeHref(`https://${raw}`) : null)
          ?? (/^[^\s@]+@[^\s@]+$/.test(raw) ? safeHref(`mailto:${raw}`) : null);
        if (!href) { setBad(true); return; }
        onApply(href);
      }}>
      <input autoFocus className={bad ? "invalid" : undefined} aria-invalid={bad || undefined} placeholder={m.editor.link.url} aria-label={m.editor.link.url}
        value={url} onChange={(e) => { setUrl(e.target.value); setBad(false); }} />
      <button type="button" data-submit>{m.editor.link.apply}</button>
      {onRemove && <button type="button" className="secondary" onClick={onRemove}>{m.editor.link.remove}</button>}
    </SubForm>
  );
}

// ---- side note -------------------------------------------------------------------------------------------

/** A side note's text (one line; Enter applies, Shift+Enter too since lines are joined anyway). */
export function NotePopover({ anchor, initial, onApply, onRemove, onClose }: {
  anchor: Anchor;
  initial: string;
  onApply: (text: string) => void;
  onRemove?: () => void;
  onClose: () => void;
}) {
  const { m } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(initial);
  const [bad, setBad] = useState(false);
  useDismiss(root, onClose);
  const apply = () => {
    const note = cleanNote(text);
    if (!note) { setBad(true); return; }
    onApply(note);
  };
  return (
    <SubForm divRef={root} className="ed-popover ed-note-popover ed-keep-focus" style={{ left: anchor.left, top: anchor.top }}
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
        if (e.key === "Enter" && (e.target as HTMLElement).tagName === "TEXTAREA" && !e.nativeEvent.isComposing) { e.preventDefault(); apply(); }
      }}
      onSubmit={apply}>
      <textarea autoFocus rows={3} maxLength={MAX_NOTE_LENGTH} className={bad ? "invalid" : undefined} aria-invalid={bad || undefined}
        placeholder={m.editor.note.text} aria-label={m.editor.note.text}
        value={text} onChange={(e) => { setText(e.target.value); setBad(false); }} />
      <div className="ed-note-popover-actions">
        <button type="button" data-submit>{m.editor.note.apply}</button>
        {onRemove && <button type="button" className="secondary" onClick={onRemove}>{m.editor.note.remove}</button>}
      </div>
    </SubForm>
  );
}

// ---- URL (video embed, link card) ---------------------------------------------------------------------------

export function UrlPopover({ anchor, placeholder, submitLabel, validate, onSubmit, onClose, extra, initial = "", error }: {
  anchor: Anchor;
  initial?: string;
  /** A problem with the last submit (shown under the field). */
  error?: string | null;
  placeholder: string;
  submitLabel: string;
  validate: (url: string) => boolean;
  onSubmit: (url: string) => void;
  onClose: () => void;
  extra?: React.ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState(initial);
  const [bad, setBad] = useState(false);
  useDismiss(root, onClose);
  return (
    <SubForm divRef={root} className={`ed-popover ed-keep-focus${error ? " has-error" : ""}`} style={{ left: anchor.left, top: anchor.top }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } }}
      onSubmit={() => { if (!validate(url)) { setBad(true); return; } onSubmit(url.trim()); }}>
      <input autoFocus className={bad ? "invalid" : undefined} aria-invalid={bad || undefined} placeholder={placeholder} aria-label={placeholder}
        value={url} onChange={(e) => { setUrl(e.target.value); setBad(false); }} />
      <button type="button" data-submit>{submitLabel}</button>
      {extra}
      {error && <p className="error ed-popover-error">{error}</p>}
    </SubForm>
  );
}

// ---- citation ------------------------------------------------------------------------------------------

/** Pick a reference already in the post, or write a new one; either is cited at the caret. */
export function CitePopover({ anchor, refs, numbers, onCite, onClose }: {
  anchor: Anchor;
  refs: Ref[];
  numbers: Map<string, number>;
  onCite: (ref: Ref, isNew: boolean) => void;
  onClose: () => void;
}) {
  const { m } = useI18n();
  const t = m.editor.cite;
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(refs.length === 0);
  const [draft, setDraft] = useState({ title: "", url: "", note: "" });
  const [bad, setBad] = useState(false);
  const [active, setActive] = useState(0);
  useDismiss(root, onClose);
  const sorted = useMemo(() => [...refs].sort((a, b) => (numbers.get(a.id) ?? 0) - (numbers.get(b.id) ?? 0)), [refs, numbers]);
  const q = query.trim().toLowerCase();
  const shown = q ? sorted.filter((r) => [r.title, r.url, r.note].some((x) => x?.toLowerCase().includes(q))) : sorted;

  const create = () => {
    const url = draft.url.trim();
    if (url && !/^https?:\/\//i.test(safeHref(url) ?? "")) { setBad(true); return; }
    if (!draft.title.trim() && !url) { setBad(true); return; }
    onCite({ id: "", title: draft.title.trim() || undefined, url: url ? safeHref(url)! : undefined, note: draft.note.trim() || undefined }, true);
  };

  return (
    <div ref={root} className="ed-popover ed-cite-popover ed-keep-focus" style={{ left: anchor.left, top: anchor.top }}
      role="dialog" aria-label={t.title}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } }}>
      {!creating ? (
        <>
          <input autoFocus placeholder={t.search} aria-label={t.search} value={query}
            aria-controls={`${id}-list`}
            onChange={(e) => { setQuery(e.target.value); setActive(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(shown.length - 1, a + 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
              else if (e.key === "Enter") { e.preventDefault(); if (shown[active]) onCite(shown[active], false); else setCreating(true); }
            }} />
          <ul id={`${id}-list`} className="ed-cite-list" role="listbox" aria-label={t.title}>
            {shown.map((r, i) => (
              <li key={r.id} role="option" aria-selected={i === active} className={i === active ? "active" : undefined}
                onPointerEnter={() => setActive(i)} onClick={() => onCite(r, false)}>
                <span className="ed-cite-n">{numbers.get(r.id)}</span>
                <span className="ed-cite-text">{r.title || r.url || r.note}</span>
              </li>
            ))}
          </ul>
          <button type="button" className="link-button" onClick={() => setCreating(true)}><Icon icon={faPlus} /> {t.new}</button>
        </>
      ) : (
        <SubForm className="ed-cite-form" onSubmit={create}>
          <input autoFocus placeholder={t.fields.title} aria-label={t.fields.title} value={draft.title} maxLength={500}
            onChange={(e) => { setDraft({ ...draft, title: e.target.value }); setBad(false); }} />
          <input placeholder={t.fields.url} aria-label={t.fields.url} value={draft.url} maxLength={2048}
            className={bad ? "invalid" : undefined} aria-invalid={bad || undefined}
            onChange={(e) => { setDraft({ ...draft, url: e.target.value }); setBad(false); }} />
          <textarea placeholder={t.fields.note} aria-label={t.fields.note} value={draft.note} rows={2} maxLength={2000}
            onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
          <div className="ed-popover-actions">
            {refs.length > 0 && (
              <button type="button" className="secondary" onClick={() => setCreating(false)}><Icon icon={faXmark} /> {m.common.cancel}</button>
            )}
            <button type="button" data-submit>{t.insert}</button>
          </div>
        </SubForm>
      )}
    </div>
  );
}

// ---- a citation's source -----------------------------------------------------------------------------

/** Opened from a citation in the text: its source, edited in place, or this citation taken out. */
export function RefPopover({ anchor, value, number, onChange, onRemoveCitation, onClose }: {
  anchor: Anchor;
  value: Ref;
  number?: number;
  onChange: (patch: Partial<Ref>) => void;
  onRemoveCitation: () => void;
  onClose: () => void;
}) {
  const { m } = useI18n();
  const t = m.editor.cite;
  const root = useRef<HTMLDivElement>(null);
  useDismiss(root, onClose);
  const badUrl = !!value.url?.trim() && !/^https?:/i.test(safeHref(value.url) ?? "");
  return (
    <div ref={root} role="dialog" aria-label={t.title} className="ed-popover ed-cite-popover ed-ref-popover ed-keep-focus"
      style={{ left: anchor.left, top: anchor.top }}
      onKeyDown={(e) => { if (e.key === "Escape" || (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT")) { e.preventDefault(); onClose(); } }}>
      <div className="ed-ref-popover-head"><span className="ed-cite-n">[{number ?? "?"}]</span> {t.title}</div>
      <input autoFocus placeholder={t.fields.title} aria-label={t.fields.title} value={value.title ?? ""} maxLength={500}
        onChange={(e) => onChange({ title: e.target.value })} />
      <input placeholder={t.fields.url} aria-label={t.fields.url} value={value.url ?? ""} maxLength={2048} spellCheck={false}
        className={badUrl ? "invalid" : undefined} aria-invalid={badUrl || undefined}
        onChange={(e) => onChange({ url: e.target.value })} />
      <textarea placeholder={t.fields.note} aria-label={t.fields.note} value={value.note ?? ""} rows={2} maxLength={2000}
        onChange={(e) => onChange({ note: e.target.value })} />
      <div className="ed-popover-actions">
        <button type="button" className="secondary danger-text" onClick={onRemoveCitation}>{t.removeCitation}</button>
        <button type="button" onClick={onClose}>{m.common.close}</button>
      </div>
    </div>
  );
}
