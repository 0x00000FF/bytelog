"use client";

import { forwardRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { Icon, faCheck, faCode, faCopy, faLink, faLinkSlash, faPen, faSpinner, faVideo } from "../icons";
import type { Anchor } from "./popovers";

/** "example.com/a/very/long/…/path" */
export function shortUrl(href: string): string {
  try {
    const u = new URL(href);
    if (u.protocol === "mailto:") return href.slice(7);
    let path = u.pathname === "/" ? "" : u.pathname;
    if (path.length > 32) path = `${path.slice(0, 14)}…${path.slice(-14)}`;
    return `${u.host.replace(/^www\./, "")}${path}${u.search ? "?…" : ""}`;
  } catch {
    return href;
  }
}

export type LinkAction = "card" | "video" | "code";

/**
 * Under a link in the text (the caret in it, or a click): where it goes, and what it can become —
 * a link card, a video (YouTube/Vimeo), embedded code (a file on GitHub/GitLab) — plus edit,
 * remove and copy. It never takes the focus itself; Tab from the text goes into it.
 */
export const LinkBar = forwardRef<HTMLDivElement, {
  anchor: Anchor;
  href: string;
  canVideo: boolean;
  canCode: boolean;
  /** A link card may be made here. */
  canCard?: boolean;
  busy: LinkAction | null;
  error: string | null;
  onAction: (a: LinkAction) => void;
  onEdit: () => void;
  onRemove: () => void;
  onBack: () => void;
  onClose: () => void;
}>(function LinkBar({ anchor, href, canVideo, canCode, canCard = true, busy, error, onAction, onEdit, onRemove, onBack, onClose }, ref) {
  const { m } = useI18n();
  const t = m.editor.linkbar;
  const [copied, setCopied] = useState(false);
  const web = /^https?:/i.test(href);
  const action = (a: LinkAction, icon: Parameters<typeof Icon>[0]["icon"], label: string) => (
    <button type="button" className="ed-linkbar-action" data-action={a} disabled={!!busy} onClick={() => onAction(a)}>
      <Icon icon={busy === a ? faSpinner : icon} spin={busy === a} fixedWidth /> {label}
    </button>
  );
  return (
    <div ref={ref} className="ed-linkbar ed-keep-focus" role="toolbar" aria-label={t.label} style={{ left: anchor.left, top: anchor.top }}
      onMouseDown={(e) => { if ((e.target as Element).closest("button")) e.preventDefault(); }}
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
        if (e.key === "Tab" && e.shiftKey && e.currentTarget.querySelector("a, button") === e.target) { e.preventDefault(); onBack(); }
      }}>
      <a className="ed-linkbar-url" href={href} target="_blank" rel="noopener noreferrer" title={href}>
        <Icon icon={faLink} /> {shortUrl(href)}
      </a>
      <span className="ed-linkbar-sep" />
      {web && canCard && action("card", faLink, t.card)}
      {canVideo && action("video", faVideo, t.video)}
      {canCode && action("code", faCode, t.code)}
      <span className="ed-linkbar-sep" />
      <button type="button" className="icon-button" aria-label={t.edit} title={t.edit} onClick={onEdit}><Icon icon={faPen} /></button>
      <button type="button" className="icon-button" aria-label={t.remove} title={t.remove} onClick={onRemove}><Icon icon={faLinkSlash} /></button>
      <button type="button" className="icon-button" aria-label={t.copy} title={copied ? t.copied : t.copy}
        onClick={() => { void navigator.clipboard?.writeText(href).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}>
        <Icon icon={copied ? faCheck : faCopy} />
      </button>
      {error && <p className="error ed-linkbar-error" role="alert">{error}</p>}
    </div>
  );
});
