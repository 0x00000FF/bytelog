"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ImageBlock } from "@/lib/doc/schema";
import { CiteSheet, CiteTooltip, readRef, type RefPreview } from "./CitePreview";
import { Lightbox } from "./Lightbox";
import type { DocModel } from "./model";

/** The serializable part of the model the lightbox needs (it crosses from server to client). */
export type LightboxModel = Pick<DocModel, "t" | "locale" | "captions" | "refs">;

const LightboxCtx = createContext<((imageId: string, from: HTMLElement | null) => void) | null>(null);

/** Opens the lightbox at an image of this document (from DocImage). */
export const useOpenLightbox = () => useContext(LightboxCtx);

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Scrolls an element into view and highlights it for a moment. */
export function flash(el: HTMLElement, scroll = true) {
  if (scroll) el.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "center" });
  el.classList.remove("doc-flash");
  void el.offsetWidth;   // restart the animation
  el.classList.add("doc-flash");
  window.setTimeout(() => el.classList.remove("doc-flash"), 2000);
}

/** The element a #ref-<n> or #cite-<n>-<k> link points at (the citation's superscript for the latter). */
function targetOf(hash: string): HTMLElement | null {
  const id = decodeURIComponent(hash.replace(/^#/, ""));
  if (!/^(ref-\d+|cite-\d+-\d+)$/.test(id)) return null;
  return document.getElementById(id);
}

/** Touch screens (no hover): citations open a sheet instead of a tooltip, and don't jump. */
const touchOnly = () => typeof window !== "undefined" && window.matchMedia("(hover: none), (pointer: coarse)").matches;

/**
 * The interactive parts of a document around its (server-rendered) markup: citations show their
 * reference (a tooltip on hover with a mouse, a sheet on touch screens) and jump to it when
 * clicked, back links return to the cited spot, both highlighted (also for #ref-n deep links);
 * images open in the lightbox.
 */
export function DocInteractive({ images, model, children }: {
  images: ImageBlock[]; model: LightboxModel; children: React.ReactNode;
}) {
  const [open, setOpen] = useState<{ index: number; from: HTMLElement | null } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ r: RefPreview; anchor: DOMRect; el: HTMLElement } | null>(null);
  const [sheet, setSheet] = useState<{ r: RefPreview; from: HTMLElement } | null>(null);
  const hideTimer = useRef<number | undefined>(undefined);

  const showTip = (a: HTMLAnchorElement) => {
    if (touchOnly() || !root.current) return;
    const r = readRef(root.current, Number(a.dataset.cite));
    if (!r) return;
    window.clearTimeout(hideTimer.current);
    a.setAttribute("aria-describedby", `citeprev-${r.n}`);
    setTip({ r, anchor: a.getBoundingClientRect(), el: a });
  };
  // A short grace period lets the pointer move from the number onto the card (to click its link).
  const hideTip = () => { window.clearTimeout(hideTimer.current); hideTimer.current = window.setTimeout(() => setTip(null), 160); };
  const citeOf = (t: EventTarget) => (t as HTMLElement).closest?.<HTMLAnchorElement>("a[data-cite]") ?? null;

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
    const onHash = () => {
      const el = targetOf(window.location.hash);
      if (el && root.current?.contains(el)) flash(el);
    };
    // Deep links: the browser has jumped already (or will); highlight once the page has settled.
    const t = window.setTimeout(onHash, 50);
    window.addEventListener("hashchange", onHash);
    return () => { window.clearTimeout(t); window.removeEventListener("hashchange", onHash); };
  }, []);

  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[data-cite], a[data-back]");
    if (!a || !root.current?.contains(a)) return;
    const hash = a.getAttribute("href") ?? "";
    const el = targetOf(hash);
    if (!el) return;
    e.preventDefault();
    if (a.dataset.cite && touchOnly() && root.current) {
      const r = readRef(root.current, Number(a.dataset.cite));
      if (r) { setSheet({ r, from: a }); return; }
    }
    setTip(null);
    window.history.replaceState(window.history.state, "", hash);
    flash(el);
  };

  return (
    <LightboxCtx.Provider value={openAt}>
      { }
      <div ref={root} className="doc-root" onClick={onClick}
        onMouseOver={(e) => { const a = citeOf(e.target); if (a) showTip(a); }}
        onMouseOut={(e) => { if (citeOf(e.target)) hideTip(); }}
        onFocus={(e) => { const a = citeOf(e.target); if (a) showTip(a); }}
        onBlur={(e) => { if (citeOf(e.target)) hideTip(); }}
        onKeyDown={(e) => { if (e.key === "Escape" && tip) setTip(null); }}>
        {children}
      </div>
      {tip && <CiteTooltip r={tip.r} anchor={tip.anchor} onEnter={() => window.clearTimeout(hideTimer.current)} onLeave={hideTip} />}
      {sheet && (
        <CiteSheet r={sheet.r} model={model}
          onClose={() => { const from = sheet.from; setSheet(null); window.setTimeout(() => from.focus({ preventScroll: true }), 0); }}
          onGoto={() => {
            const el = document.getElementById(`ref-${sheet.r.n}`);
            setSheet(null);
            if (el) { window.history.replaceState(window.history.state, "", `#ref-${sheet.r.n}`); window.setTimeout(() => flash(el), 0); }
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
