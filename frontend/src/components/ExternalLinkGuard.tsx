"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";

/** The overlay's own "go" links. */
const OWN_LINKS = new WeakSet<Element>();

/** An http(s) link to another site, or null for this site's own links, anchors and mailto:. */
export function externalUrl(a: HTMLAnchorElement, origin: string): string | null {
  const href = a.getAttribute("href");
  if (!href || a.hasAttribute("download")) return null;
  let url: URL;
  try { url = new URL(href, origin); } catch { return null; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url.origin === origin ? null : url.href;
}

/**
 * Every link that leaves the site stops at an overlay naming where it goes, and opens in a new tab
 * from there. Listens on the document after React's handlers, so links whose click a component
 * already took over (the editor's, which never navigate) are left alone.
 */
export function ExternalLinkGuard() {
  const { m } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const go = useRef<HTMLAnchorElement>(null);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || (e.type === "auxclick" && e.button !== 1)) return;
      const a = (e.target as Element | null)?.closest?.("a");
      // Links in editable text (the editor) never navigate on a click.
      // Its own "go" link (the element itself — remembered even once React has unmounted it during
      // this click — not an attribute a page could also carry).
      if (!a || OWN_LINKS.has(a) || a.isContentEditable || a.closest("[contenteditable='true']")) return;
      const target = externalUrl(a, location.origin);
      if (!target) return;
      e.preventDefault();
      setUrl(target);
    };
    document.addEventListener("click", onClick);
    document.addEventListener("auxclick", onClick);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("auxclick", onClick);
    };
  }, []);

  useEffect(() => {
    const d = dialog.current;
    if (!url || !d) return;
    if (!d.open) d.showModal();
    go.current?.focus();
  }, [url]);

  const close = () => { setUrl(null); dialog.current?.close(); };

  return (
    <dialog
      ref={dialog}
      className="confirm-dialog external-dialog"
      aria-labelledby="external-dialog-message"
      onCancel={(e) => { e.preventDefault(); close(); }}
      onClick={(e) => { if (e.target === dialog.current) close(); }}
    >
      {url && (
        <>
          <p id="external-dialog-message">{m.common.external.message}</p>
          <p className="external-url">{url}</p>
          <div className="actions">
            <button type="button" className="secondary" onClick={close}>{m.common.cancel}</button>
            {/* A real link, so the new tab is the browser's own and never a blocked popup. */}
            <a ref={(el) => { go.current = el; if (el) OWN_LINKS.add(el); }} href={url} target="_blank" rel="noopener noreferrer" className="button" onClick={close}>
              {m.common.external.go}
            </a>
          </div>
        </>
      )}
    </dialog>
  );
}
