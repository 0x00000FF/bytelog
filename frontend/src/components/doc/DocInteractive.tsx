"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ImageBlock, Ref } from "@/lib/doc/schema";
import { CiteSheet, CiteTooltip, NoteSheet, NoteTooltip, readRef, type RefPreview } from "./CitePreview";
import { flash } from "./flash";
import { Lightbox } from "./Lightbox";
import type { DocModel } from "./model";

/** The serializable part of the model the lightbox needs (it crosses from server to client). */
/** What the page's interactive parts need of a post: its messages, numbering and references. */
export type LightboxModel = Pick<DocModel, "t" | "locale" | "captions" | "refs"> & { sources: Ref[] };

const LightboxCtx = createContext<((imageId: string, from: HTMLElement | null) => void) | null>(null);

/** Opens the lightbox at an image of this document (from DocImage). */
export const useOpenLightbox = () => useContext(LightboxCtx);

export { flash };

/** The element a #ref-<n>, #cite-<n>-<k> or #h-<block> link points at (the citation's superscript for the second). */
function targetOf(hash: string): HTMLElement | null {
  let id: string;
  try { id = decodeURIComponent(hash.replace(/^#/, "")); } catch { return null; }
  if (!/^(ref-\d+|cite-\d+-\d+|h-[A-Za-z0-9_-]{1,64})$/.test(id)) return null;
  return document.getElementById(id);
}

/** Headings land at the top (below the sticky bars); references and citations in the middle. */
const land = (el: HTMLElement): ScrollLogicalPosition => (el.id.startsWith("h-") ? "start" : "center");

/**
 * A heading's # link: the address gets the heading's hash, the link to it is copied, and the
 * heading lights up where it is (it is already in view).
 */
function copyHeadingLink(a: HTMLAnchorElement, heading: HTMLElement, hash: string, t: LightboxModel["t"]) {
  window.history.replaceState(null, "", hash);
  flash(heading, false);
  const url = window.location.href;
  void navigator.clipboard?.writeText(url).then(() => {
    a.dataset.copied = "";
    a.setAttribute("aria-label", t.linkCopied);
    window.setTimeout(() => { delete a.dataset.copied; a.setAttribute("aria-label", t.headingLink); }, 1600);
  }, () => {});
}

/** Touch screens (no hover): citations and side notes open a sheet instead of a tooltip (citations don't jump). */
const touchOnly = () => typeof window !== "undefined" && window.matchMedia("(hover: none), (pointer: coarse)").matches;

type Tip =
  | { kind: "cite"; r: RefPreview; anchor: DOMRect }
  | { kind: "note"; text: string; anchor: DOMRect };
type Sheet =
  | { kind: "cite"; r: RefPreview; from: HTMLElement }
  | { kind: "note"; text: string; from: HTMLElement };

/** The line of a (maybe wrapped) span the pointer is on; its first line otherwise. */
function lineRect(el: HTMLElement, x?: number, y?: number): DOMRect {
  const rects = [...el.getClientRects()];
  if (x !== undefined && y !== undefined) {
    const hit = rects.find((r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1);
    if (hit) return hit;
  }
  return rects[0] ?? el.getBoundingClientRect();
}

/**
 * The interactive parts of a document around its (server-rendered) markup: citations and side
 * notes show what they say (a tooltip on hover with a mouse, a sheet on touch screens), citations
 * jump to their reference when
 * clicked, back links return to the cited spot, both highlighted (also for #ref-n deep links);
 * #h- deep links land on their heading, whose # link copies the link to it; images open in the
 * lightbox.
 */
export function DocInteractive({ images, model, children }: {
  images: ImageBlock[]; model: LightboxModel; children: React.ReactNode;
}) {
  const [open, setOpen] = useState<{ index: number; from: HTMLElement | null } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const hideTimer = useRef<number | undefined>(undefined);

  const showTip = (el: HTMLElement, x?: number, y?: number) => {
    if (touchOnly() || !root.current) return;
    if (el.dataset.note !== undefined) {
      const text = el.dataset.note;
      if (!text) return;
      window.clearTimeout(hideTimer.current);
      el.setAttribute("aria-describedby", "noteprev");
      const anchor = lineRect(el, x, y);
      // Moving within the same line keeps the card where it is.
      setTip((t) => (t?.kind === "note" && t.text === text && t.anchor.top === anchor.top && t.anchor.left === anchor.left ? t : { kind: "note", text, anchor }));
      return;
    }
    const r = readRef(model, Number(el.dataset.cite));
    if (!r) return;
    window.clearTimeout(hideTimer.current);
    el.setAttribute("aria-describedby", `citeprev-${r.n}`);
    setTip({ kind: "cite", r, anchor: el.getBoundingClientRect() });
  };
  // A short grace period lets the pointer move from the number onto the card (to click its link).
  const hideTip = () => { window.clearTimeout(hideTimer.current); hideTimer.current = window.setTimeout(() => setTip(null), 160); };
  /** A citation, or a side note's span (a citation inside a note is the citation). */
  const tipOf = (t: EventTarget) => (t as HTMLElement).closest?.<HTMLElement>("a[data-cite], .doc-note[data-note]") ?? null;

  useEffect(() => {
    if (!tip) return;
    const away = () => setTip(null);
    window.addEventListener("scroll", away, { passive: true });
    window.addEventListener("resize", away);
    return () => { window.removeEventListener("scroll", away); window.removeEventListener("resize", away); };
  }, [tip]);

  const openAt = useCallback((imageId: string, from: HTMLElement | null) => {
    const index = images.findIndex((i) => i.id === imageId);
    if (index >= 0) setOpen({ index, from });
  }, [images]);

  useEffect(() => {
    let gone = false;
    const onHash = () => {
      const el = targetOf(window.location.hash);
      if (el && root.current?.contains(el)) flash(el, true, land(el));
    };
    // Deep links: the browser has jumped already (or will); highlight once the page has settled,
    // the web fonts included: until they arrive the text is set in a fallback face of another
    // height, and a smooth scroll started then ends far from its target.
    const t = window.setTimeout(() => { void document.fonts.ready.then(() => { if (!gone) onHash(); }); }, 50);
    window.addEventListener("hashchange", onHash);
    return () => { gone = true; window.clearTimeout(t); window.removeEventListener("hashchange", onHash); };
  }, []);

  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const note = (e.target as HTMLElement).closest<HTMLElement>(".doc-note[data-note]");
    // A link or citation inside a note is itself; a tap anywhere else in it opens the note.
    if (note && touchOnly() && note.dataset.note && root.current?.contains(note) && !(e.target as HTMLElement).closest("a")) {
      e.preventDefault();
      setSheet({ kind: "note", text: note.dataset.note, from: note });
      return;
    }
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[data-cite], a[data-back], a[data-anchor]");
    if (!a || !root.current?.contains(a)) return;
    const hash = a.getAttribute("href") ?? "";
    const el = targetOf(hash);
    if (!el) return;
    e.preventDefault();
    if (a.dataset.anchor !== undefined) { copyHeadingLink(a, el, hash, model.t); return; }
    if (a.dataset.cite && touchOnly()) {
      const r = readRef(model, Number(a.dataset.cite));
      if (r) { setSheet({ kind: "cite", r, from: a }); return; }
    }
    setTip(null);
    window.history.replaceState(null, "", hash);
    flash(el);
  };

  return (
    <LightboxCtx.Provider value={openAt}>
      { }
      <div ref={root} className="doc-root" onClick={onClick}
        onMouseOver={(e) => { const el = tipOf(e.target); if (el) showTip(el, e.clientX, e.clientY); }}
        onMouseOut={(e) => { if (tipOf(e.target)) hideTip(); }}
        onFocus={(e) => { const el = tipOf(e.target); if (el) showTip(el); }}
        onBlur={(e) => { if (tipOf(e.target)) hideTip(); }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && tip) { setTip(null); return; }
          // A focused note opens with Enter or Space on touch screens (no hover there).
          const el = e.target as HTMLElement;
          if ((e.key === "Enter" || e.key === " ") && el.matches(".doc-note[data-note]") && el.dataset.note && touchOnly()) {
            e.preventDefault();
            setSheet({ kind: "note", text: el.dataset.note, from: el });
          }
        }}>
        {children}
      </div>
      {tip?.kind === "cite" && <CiteTooltip r={tip.r} anchor={tip.anchor} onEnter={() => window.clearTimeout(hideTimer.current)} onLeave={hideTip} />}
      {tip?.kind === "note" && <NoteTooltip text={tip.text} anchor={tip.anchor} onEnter={() => window.clearTimeout(hideTimer.current)} onLeave={hideTip} />}
      {sheet?.kind === "note" && (
        <NoteSheet text={sheet.text} model={model}
          onClose={() => { const from = sheet.from; setSheet(null); window.setTimeout(() => from.focus({ preventScroll: true }), 0); }} />
      )}
      {sheet?.kind === "cite" && (
        <CiteSheet r={sheet.r} model={model}
          onClose={() => { const from = sheet.from; setSheet(null); window.setTimeout(() => from.focus({ preventScroll: true }), 0); }}
          onGoto={() => {
            const el = document.getElementById(`ref-${sheet.r.n}`);
            setSheet(null);
            if (el) { window.history.replaceState(null, "", `#ref-${sheet.r.n}`); window.setTimeout(() => flash(el), 0); }
          }} />
      )}
      {open && (
        <Lightbox images={images} start={open.index} model={model}
          onClose={() => {
            const from = open.from;
            setOpen(null);
            // Focus goes back to the image that opened it.
            window.setTimeout(() => from?.focus({ preventScroll: true }), 0);
          }} />
      )}
    </LightboxCtx.Provider>
  );
}
