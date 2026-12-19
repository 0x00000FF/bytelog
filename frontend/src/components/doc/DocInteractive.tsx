"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ImageBlock } from "@/lib/doc/schema";
import { CiteSheet, CiteTooltip, readRef, type RefPreview } from "./CitePreview";
import { flash } from "./flash";
import { Lightbox } from "./Lightbox";
import type { DocModel } from "./model";

/** The serializable part of the model the lightbox needs (it crosses from server to client). */
export type LightboxModel = Pick<DocModel, "t" | "locale" | "captions" | "refs">;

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

/** Touch screens (no hover): citations open a sheet instead of a tooltip, and don't jump. */
const touchOnly = () => typeof window !== "undefined" && window.matchMedia("(hover: none), (pointer: coarse)").matches;

/**
 * The interactive parts of a document around its (server-rendered) markup: citations show their
 * reference (a tooltip on hover with a mouse, a sheet on touch screens) and jump to it when
 * clicked, back links return to the cited spot, both highlighted (also for #ref-n deep links);
 * #h- deep links land on their heading, whose # link copies the link to it; images open in the
 * lightbox.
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
      if (el && root.current?.contains(el)) flash(el, true, land(el));
    };
    // Deep links: the browser has jumped already (or will); highlight once the page has settled.
    const t = window.setTimeout(onHash, 50);
    window.addEventListener("hashchange", onHash);
    return () => { window.clearTimeout(t); window.removeEventListener("hashchange", onHash); };
  }, []);

  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[data-cite], a[data-back], a[data-anchor]");
    if (!a || !root.current?.contains(a)) return;
    const hash = a.getAttribute("href") ?? "";
    const el = targetOf(hash);
    if (!el) return;
    e.preventDefault();
    if (a.dataset.anchor !== undefined) { copyHeadingLink(a, el, hash, model.t); return; }
    if (a.dataset.cite && touchOnly() && root.current) {
      const r = readRef(root.current, Number(a.dataset.cite));
      if (r) { setSheet({ r, from: a }); return; }
    }
    setTip(null);
    window.history.replaceState(null, "", hash);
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
