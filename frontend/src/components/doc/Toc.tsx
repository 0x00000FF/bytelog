"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "@/i18n/client";
import { headingId, type TocItem } from "@/lib/doc/toc";
import { Icon, faListUl, faXmark } from "../icons";
import { flash } from "./flash";
import "@/styles/toc.css";

// ---- the page's table of contents: one store, filled by the post shown -------------------------

interface TocState { items: TocItem[]; active: string | null }
const EMPTY: TocState = { items: [], active: null };
let state: TocState = EMPTY;
let owner = 0;
const listeners = new Set<() => void>();
const set = (next: TocState) => { state = next; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const setActive = (active: string | null) => { if (state.active !== active) set({ ...state, active }); };

/** The table of contents of the post on the page (none on the server, nor before a protected post opens). */
export const useToc = () => useSyncExternalStore(subscribe, () => state, () => EMPTY);

/** Where the reading line is: headings above it have been reached. */
const readingLine = () => window.innerHeight * 0.3;

/**
 * Puts a post's headings in the page's table of contents while it is shown, and follows the
 * reading position (the last heading above the reading line is the current one).
 */
export function TocSource({ items }: { items: TocItem[] }) {
  const key = JSON.stringify(items);
  useEffect(() => {
    const list: TocItem[] = JSON.parse(key);
    if (list.length === 0) return;
    const me = ++owner;
    const els = list.map((i) => document.getElementById(headingId(i.id))).filter((el): el is HTMLElement => !!el);
    const update = () => {
      if (owner !== me) return;
      const line = readingLine();
      let current: string | null = null;
      for (const el of els) {
        if (el.getBoundingClientRect().top <= line) current = el.id.slice(2);
        else break;
      }
      setActive(current);
    };
    set({ items: list, active: null });
    update();
    // Crossing the band's lower edge (30% down) is what changes the current heading.
    const io = new IntersectionObserver(update, { rootMargin: "0px 0px -70% 0px" });
    els.forEach((el) => io.observe(el));
    window.addEventListener("resize", update);
    return () => {
      io.disconnect();
      window.removeEventListener("resize", update);
      if (owner === me) set(EMPTY);
    };
  }, [key]);
  return null;
}

/** Scrolls to a heading (below the sticky bars), puts it in the address, highlights and focuses it. */
export function goToHeading(id: string) {
  const el = document.getElementById(headingId(id));
  if (!el) return;
  window.history.replaceState(null, "", `#${headingId(id)}`);
  setActive(id);
  flash(el, true, "start");
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
}

/** Plain left clicks are handled here; the others open the link as the browser would. */
const plainClick = (e: React.MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

function TocList({ items, active, onPick, listRef }: {
  items: TocItem[]; active: string | null; onPick: (id: string) => void; listRef?: React.Ref<HTMLOListElement>;
}) {
  return (
    <ol className="toc-list" ref={listRef}>
      {items.map((i) => (
        <li key={i.id} data-depth={i.depth}>
          <a href={`#${headingId(i.id)}`} data-toc={i.id} aria-current={active === i.id ? "location" : undefined}
            onClick={(e) => { if (!plainClick(e)) return; e.preventDefault(); onPick(i.id); }}>
            {i.text}
          </a>
        </li>
      ))}
    </ol>
  );
}

/** Keeps the current entry in view inside a list that scrolls on its own (never the page). */
function keepInView(list: HTMLElement | null, id: string | null) {
  if (!list || !id) return;
  const a = list.querySelector<HTMLElement>(`[data-toc="${CSS.escape(id)}"]`);
  if (!a) return;
  const top = a.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
  const bottom = top + a.offsetHeight, pad = 24;
  if (top - pad < list.scrollTop) list.scrollTop = Math.max(0, top - pad);
  else if (bottom + pad > list.scrollTop + list.clientHeight) list.scrollTop = bottom + pad - list.clientHeight;
}

/** Wide screens: the table of contents at the top of the sidebar, sticky, following the reading position. */
export function SidebarToc() {
  const { m } = useI18n();
  const { items, active } = useToc();
  const list = useRef<HTMLOListElement>(null);
  const title = useId();
  useEffect(() => keepInView(list.current, active), [active, items]);
  if (items.length === 0) return null;
  return (
    <nav className="side-section side-toc" aria-labelledby={title}>
      <h2 className="side-title" id={title}><Icon icon={faListUl} /> {m.doc.toc}</h2>
      <TocList items={items} active={active} onPick={goToHeading} listRef={list} />
    </nav>
  );
}

/**
 * Narrow screens: a button in the sticky bar that opens the table of contents (a dropdown under the
 * bar; a sheet from the bottom on phones). Picking an entry closes it and goes there.
 */
export function TocButton({ hidden }: { hidden: boolean }) {
  const { m } = useI18n();
  const { items, active } = useToc();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // The bar slid away (back at the title) or the post changed: nothing to open from.
  const gone = hidden || items.length === 0;
  const [wasGone, setWasGone] = useState(gone);
  if (gone !== wasGone) {
    setWasGone(gone);
    if (gone) setOpen(false);
  }
  if (items.length === 0) return null;
  const close = (focusButton = true) => {
    setOpen(false);
    if (focusButton) window.setTimeout(() => button.current?.focus({ preventScroll: true }), 0);
  };
  return (
    <>
      <button ref={button} type="button" className="sticky-post-toc" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <Icon icon={faListUl} /> <span>{m.doc.toc}</span>
      </button>
      {open && (
        <TocSheet items={items} active={active} title={m.doc.toc} closeLabel={m.doc.close} onClose={() => close()}
          onPick={(id) => { close(false); window.setTimeout(() => goToHeading(id), 0); }} />
      )}
    </>
  );
}

function TocSheet({ items, active, title, closeLabel, onClose, onPick }: {
  items: TocItem[]; active: string | null; title: string; closeLabel: string; onClose: () => void; onPick: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    d.showModal();
    keepInView(list.current, active);
    // Focus starts on where the reader is (or the first entry).
    const current = (active && list.current?.querySelector<HTMLElement>(`[data-toc="${CSS.escape(active)}"]`)) || list.current?.querySelector<HTMLElement>("a");
    current?.focus({ preventScroll: true });
    return () => d.close();
    // Opened once; the current entry is read when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <dialog ref={dialog} className="toc-sheet" aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === dialog.current) onClose(); }}>
      <div className="toc-sheet-card">
        <div className="toc-sheet-head">
          <span id={titleId}><Icon icon={faListUl} /> {title}</span>
          <button type="button" className="icon-button" aria-label={closeLabel} onClick={onClose}><Icon icon={faXmark} /></button>
        </div>
        <TocList items={items} active={active} onPick={onPick} listRef={list} />
      </div>
    </dialog>
  );
}
