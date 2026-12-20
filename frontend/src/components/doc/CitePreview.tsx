"use client";

import { useEffect, useRef, useState } from "react";
import { Icon, faArrowDown, faXmark } from "../icons";
import "@/styles/cite-preview.css";
import type { LightboxModel } from "./DocInteractive";

/** What a reference says, read from the rendered list (#ref-<n>) so the server stays the source. */
export interface RefPreview { n: number; title: string; url: string | null; note: string | null; host: string | null }

export function readRef(root: HTMLElement, n: number): RefPreview | null {
  const li = root.querySelector<HTMLElement>(`#ref-${n}`);
  if (!li) return null;
  const a = li.querySelector<HTMLAnchorElement>(".doc-ref-body > a");
  const href = a?.getAttribute("href") ?? null;
  const url = href && /^https?:\/\//i.test(href) ? href : null;
  const note = li.querySelector(".doc-ref-note")?.textContent?.trim() || null;
  const body = li.querySelector<HTMLElement>(".doc-ref-body");
  const title = (a?.textContent ?? body?.firstChild?.textContent ?? "").trim();
  let host: string | null = null;
  try { host = url ? new URL(url).host : null; } catch { host = null; }
  return { n, title, url, note, host };
}

function Body({ r }: { r: RefPreview }) {
  return (
    <>
      <span className="doc-citeprev-n">[{r.n}]</span>
      <span className="doc-citeprev-text">
        {r.url ? <a href={r.url} rel="noopener noreferrer nofollow ugc" target="_blank">{r.title || r.url}</a> : <strong>{r.title}</strong>}
        {r.note && <span className="doc-citeprev-note">{r.note}</span>}
        {r.host && <span className="doc-citeprev-host">{r.host}</span>}
      </span>
    </>
  );
}

/** Pointer devices: a small card above what it explains, while that is hovered or focused. */
function Tooltip({ id, anchor, onEnter, onLeave, className, children }: {
  id: string; anchor: DOMRect; onEnter: () => void; onLeave: () => void; className?: string; children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight, margin = 10;
    const left = Math.min(Math.max(margin, anchor.left + anchor.width / 2 - w / 2), window.innerWidth - w - margin);
    const below = anchor.top - h - 8 < margin;
    setPos({ left, top: below ? anchor.bottom + 8 : anchor.top - h - 8, below });
  }, [anchor, id]);
  return (
    <div ref={ref} role="tooltip" id={id} className={`doc-citeprev doc-citeprev-tip${className ? ` ${className}` : ""}${pos?.below ? " below" : ""}`}
      style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden", left: 0, top: 0 }}
      onMouseEnter={onEnter} onMouseLeave={onLeave}>
      {children}
    </div>
  );
}

export function CiteTooltip({ r, anchor, onEnter, onLeave }: {
  r: RefPreview; anchor: DOMRect; onEnter: () => void; onLeave: () => void;
}) {
  return <Tooltip id={`citeprev-${r.n}`} anchor={anchor} onEnter={onEnter} onLeave={onLeave}><Body r={r} /></Tooltip>;
}

/** A side note's text on hover (the span's tooltip id is noteprev). */
export function NoteTooltip({ text, anchor, onEnter, onLeave }: {
  text: string; anchor: DOMRect; onEnter: () => void; onLeave: () => void;
}) {
  return (
    <Tooltip id="noteprev" anchor={anchor} onEnter={onEnter} onLeave={onLeave} className="doc-noteprev">
      <span className="doc-noteprev-text">{text}</span>
    </Tooltip>
  );
}

/** Touch devices: a sheet over a backdrop. */
function Sheet({ title, labelId, model, onClose, children }: {
  title: string; labelId: string; model: LightboxModel; onClose: () => void; children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog ref={dialog} className="doc-citeprev-sheet" aria-labelledby={labelId}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === dialog.current) onClose(); }}>
      <div className="doc-citeprev doc-citeprev-card">
        <div className="doc-citeprev-head">
          <span id={labelId}>{title}</span>
          <button type="button" className="icon-button" aria-label={model.t.close} onClick={onClose}><Icon icon={faXmark} /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

/** Touch devices: a citation's reference, with the way to the reference list. */
export function CiteSheet({ r, model, onClose, onGoto }: {
  r: RefPreview; model: LightboxModel; onClose: () => void; onGoto: () => void;
}) {
  return (
    <Sheet title={model.t.references} labelId={`citesheet-${r.n}`} model={model} onClose={onClose}>
      <div className="doc-citeprev-row"><Body r={r} /></div>
      <button type="button" className="secondary doc-citeprev-goto" onClick={onGoto}>
        <Icon icon={faArrowDown} /> {model.t.goToReference}
      </button>
    </Sheet>
  );
}

/** Touch devices: a side note's text. */
export function NoteSheet({ text, model, onClose }: { text: string; model: LightboxModel; onClose: () => void }) {
  return (
    <Sheet title={model.t.note} labelId="notesheet" model={model} onClose={onClose}>
      <p className="doc-citeprev-row doc-noteprev-text">{text}</p>
    </Sheet>
  );
}
