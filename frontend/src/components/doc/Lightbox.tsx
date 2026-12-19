"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ImageBlock } from "@/lib/doc/schema";
import { Icon, faChevronLeft, faChevronRight, faXmark } from "../icons";
import { Caption } from "./Caption";
import type { LightboxModel } from "./DocInteractive";
import { Exif } from "./exif";
import { useFileUrl } from "./useFileUrl";

interface View { scale: number; x: number; y: number }
interface Size { w: number; h: number }

const ZOOM_STEP = 1.25;
const PAN_STEP = 80;

/**
 * An image of the post over a dark backdrop. Zoom with the wheel or a trackpad pinch, two-finger
 * pinch on touch screens, double-click (or double-tap) to toggle, +/−/0 on the keyboard; pan by
 * dragging or with the arrow keys while zoomed. Previous/next step through the post's images.
 * Esc or a click on the backdrop closes it; focus stays inside while it is open.
 */
export function Lightbox({ images, start, model, onClose }: {
  images: ImageBlock[]; start: number; model: LightboxModel; onClose: () => void;
}) {
  const t = model.t;
  const [index, setIndex] = useState(start);
  const image = images[index];
  const { url } = useFileUrl(image.file);
  const dialog = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [natural, setNatural] = useState<Size | null>(image.width && image.height ? { w: image.width, h: image.height } : null);
  const [box, setBox] = useState<Size>({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const [animate, setAnimate] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fitted = useRef(false);

  const fit = natural && box.w && box.h ? Math.min(box.w / natural.w, box.h / natural.h, 1) : 1;
  const maxScale = Math.max(fit * 8, 4);
  const zoomed = view.scale > fit * 1.001;

  /** Keeps the image from leaving the stage: centred on an axis where it is smaller than the stage. */
  const clamp = useCallback((v: View): View => {
    if (!natural) return v;
    const mx = Math.max(0, (natural.w * v.scale - box.w) / 2);
    const my = Math.max(0, (natural.h * v.scale - box.h) / 2);
    return { scale: v.scale, x: Math.min(mx, Math.max(-mx, v.x)), y: Math.min(my, Math.max(-my, v.y)) };
  }, [natural, box]);

  /** Zoom to `scale` keeping the stage point (px, py) — relative to the stage centre — where it is. */
  const zoomTo = useCallback((scale: number, px = 0, py = 0, smooth = false) => {
    setAnimate(smooth);
    setView((v) => {
      const s = Math.min(maxScale, Math.max(fit, scale));
      const k = s / v.scale;
      return clamp({ scale: s, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
    });
  }, [clamp, fit, maxScale]);

  const reset = useCallback((smooth = true) => { setAnimate(smooth); setView({ scale: fit, x: 0, y: 0 }); }, [fit]);

  // The stage's size, and the image fitted into it once both are known.
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!natural || !box.w || fitted.current) return;
    fitted.current = true;
     
    setView({ scale: fit, x: 0, y: 0 });
  }, [natural, box, fit]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the stage resized: stay inside it
    setView((v) => clamp({ ...v, scale: Math.max(v.scale, fit) }));
  }, [box, fit, clamp]);

  const go = useCallback((d: number) => {
    const next = index + d;
    if (next < 0 || next >= images.length) return;
    fitted.current = false;
    const img = images[next];
    setNatural(img.width && img.height ? { w: img.width, h: img.height } : null);
    setAnimate(false);
    setIndex(next);
  }, [index, images]);

  // Keep the page still underneath; focus the dialog.
  useEffect(() => {
    const html = document.documentElement;
    const before = html.style.overflow;
    html.style.overflow = "hidden";
    closeButton.current?.focus({ preventScroll: true });
    return () => { html.style.overflow = before; };
  }, []);

  // The wheel needs a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left - r.width / 2;
      const py = e.clientY - r.top - r.height / 2;
      // A trackpad pinch arrives as a wheel event with ctrlKey.
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      setView((v) => {
        const s = Math.min(maxScale, Math.max(fit, v.scale * factor));
        const k = s / v.scale;
        return clamp({ scale: s, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
      });
      setAnimate(false);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [clamp, fit, maxScale]);

  // Pointers: one drags, two pinch; a quick second tap toggles zoom; a click off the image closes.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ moved: boolean; startX: number; startY: number; view: View; dist?: number; mid?: { x: number; y: number } } | null>(null);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  /** Touch double-taps are handled from pointer events; the dblclick a browser may add is skipped. */
  const lastPointer = useRef<string>("mouse");

  const local = (e: { clientX: number; clientY: number }) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
  };

  const toggleAt = (px: number, py: number) => {
    if (zoomed) reset(true);
    else zoomTo(Math.max(fit * 2.5, Math.min(1, maxScale)), px, py, true);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    stage.current?.setPointerCapture(e.pointerId);
    lastPointer.current = e.pointerType;
    if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus({ preventScroll: true });
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setAnimate(false);
    const pts = [...pointers.current.values()];
    if (pts.length === 2) {
      const [a, b] = pts;
      const mid = local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
      gesture.current = { moved: true, startX: 0, startY: 0, view, dist: Math.hypot(a.x - b.x, a.y - b.y), mid };
    } else {
      gesture.current = { moved: false, startX: e.clientX, startY: e.clientY, view };
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    const pts = [...pointers.current.values()];
    if (pts.length >= 2 && g.dist && g.mid) {
      const [a, b] = pts;
      const s = Math.min(maxScale, Math.max(fit, g.view.scale * (Math.hypot(a.x - b.x, a.y - b.y) / g.dist)));
      const k = s / g.view.scale;
      const mid = local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
      setView(clamp({ scale: s, x: mid.x - (g.mid.x - g.view.x) * k, y: mid.y - (g.mid.y - g.view.y) * k }));
      return;
    }
    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (!g.moved && Math.hypot(dx, dy) > 4) { g.moved = true; setDragging(true); }
    if (g.moved) setView(clamp({ scale: g.view.scale, x: g.view.x + dx, y: g.view.y + dy }));
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    setDragging(false);
    if (pointers.current.size > 0) {
      // One finger left after a pinch: carry on dragging from here.
      const [p] = [...pointers.current.values()];
      gesture.current = { moved: true, startX: p.x, startY: p.y, view };
      return;
    }
    gesture.current = null;
    if (!g || g.moved) return;
    const p = local(e);
    if (e.pointerType !== "mouse") {
      const now = performance.now();
      const last = lastTap.current;
      if (last && now - last.at < 320 && Math.hypot(last.x - p.x, last.y - p.y) < 30) {
        lastTap.current = null;
        toggleAt(p.x, p.y);
        return;
      }
      lastTap.current = { at: now, x: p.x, y: p.y };
    }
    // A click on the backdrop around the image closes.
    if (natural) {
      const hw = (natural.w * view.scale) / 2;
      const hh = (natural.h * view.scale) / 2;
      const inside = Math.abs(p.x - view.x) <= hw && Math.abs(p.y - view.y) <= hh;
      if (!inside && e.pointerType === "mouse") onClose();
    }
  };

  // Keys work wherever focus is while the lightbox is open (a click on the stage leaves it on <body>).
  const onKeyDown = (e: KeyboardEvent) => {
    switch (e.key) {
      case "Escape": e.preventDefault(); onClose(); return;
      case "+": case "=": e.preventDefault(); zoomTo(view.scale * ZOOM_STEP, 0, 0, true); return;
      case "-": case "_": e.preventDefault(); zoomTo(view.scale / ZOOM_STEP, 0, 0, true); return;
      case "0": e.preventDefault(); reset(true); return;
      case "ArrowLeft": case "ArrowRight": case "ArrowUp": case "ArrowDown": {
        if (!zoomed) {
          if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
          if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
          return;
        }
        e.preventDefault();
        const dx = e.key === "ArrowLeft" ? PAN_STEP : e.key === "ArrowRight" ? -PAN_STEP : 0;
        const dy = e.key === "ArrowUp" ? PAN_STEP : e.key === "ArrowDown" ? -PAN_STEP : 0;
        setAnimate(true);
        setView((v) => clamp({ ...v, x: v.x + dx, y: v.y + dy }));
        return;
      }
      case "Tab": {
        // Focus stays in the dialog.
        const items = [...(dialog.current?.querySelectorAll<HTMLElement>("button:not([disabled]), a[href]") ?? [])];
        if (items.length === 0) return;
        const i = items.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i < 0 || i === items.length - 1 ? 0 : i + 1);
        e.preventDefault();
        items[next].focus();
        return;
      }
    }
  };

  const keys = useRef(onKeyDown);
  useEffect(() => { keys.current = onKeyDown; });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const caption = model.captions.get(image.id);
  const w = natural?.w ?? 0;
  const h = natural?.h ?? 0;
  const transform = `translate(${view.x - (w * view.scale) / 2}px, ${view.y - (h * view.scale) / 2}px) scale(${view.scale})`;

  return createPortal(
    <div ref={dialog} className="doc-lightbox" role="dialog" aria-modal="true" aria-label={image.alt || t.openImage} tabIndex={-1}>
      <div className="doc-lightbox-backdrop" aria-hidden="true" />
      <div className="doc-lightbox-bar top">
        {images.length > 1 && <span className="doc-lightbox-count">{t.imageCount.replace("{n}", String(index + 1)).replace("{total}", String(images.length))}</span>}
        <button type="button" onClick={() => zoomTo(view.scale / ZOOM_STEP, 0, 0, true)} aria-label={t.zoomOut} title={t.zoomOut}>−</button>
        <span className="doc-lightbox-zoom" aria-live="polite">{Math.round(view.scale * 100)}%</span>
        <button type="button" onClick={() => zoomTo(view.scale * ZOOM_STEP, 0, 0, true)} aria-label={t.zoomIn} title={t.zoomIn}>+</button>
        <button type="button" onClick={() => reset(true)} aria-label={t.zoomReset} title={t.zoomReset}>1:1</button>
        <button ref={closeButton} type="button" onClick={onClose} aria-label={t.close} title={t.close}><Icon icon={faXmark} /></button>
      </div>
      <div ref={stage} className={`doc-lightbox-stage${zoomed ? " zoomed" : ""}${dragging ? " dragging" : ""}`}
        data-scale={view.scale.toFixed(3)} data-fit={fit.toFixed(3)}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onDoubleClick={(e) => { if (lastPointer.current !== "mouse") return; const p = local(e); toggleAt(p.x, p.y); }}>
        {url && (
          // eslint-disable-next-line @next/next/no-img-element -- served by the API (or decrypted here)
          <img key={image.id} src={url} alt={image.alt} draggable={false}
            className={`doc-lightbox-img${animate ? " animate" : ""}`}
            style={{ width: w || undefined, height: h || undefined, transform, visibility: natural ? "visible" : "hidden" }}
            onLoad={(e) => {
              const el = e.currentTarget;
              if (el.naturalWidth && (!natural || natural.w !== el.naturalWidth)) {
                fitted.current = false;
                setNatural({ w: el.naturalWidth, h: el.naturalHeight });
              }
            }} />
        )}
        {images.length > 1 && (
          <>
            <button type="button" className="doc-lightbox-nav prev" onClick={() => go(-1)} disabled={index === 0}
              onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()} aria-label={t.previous} title={t.previous}>
              <Icon icon={faChevronLeft} />
            </button>
            <button type="button" className="doc-lightbox-nav next" onClick={() => go(1)} disabled={index === images.length - 1}
              onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()} aria-label={t.next} title={t.next}>
              <Icon icon={faChevronRight} />
            </button>
          </>
        )}
      </div>
      {(caption || image.exif) && (
        <Caption as="div" className="doc-lightbox-caption" kind="figure" n={caption?.n} runs={caption ? image.caption : undefined} model={model}>
          {image.exif && <Exif exif={image.exif} locale={model.locale} />}
        </Caption>
      )}
    </div>,
    document.body,
  );
}
