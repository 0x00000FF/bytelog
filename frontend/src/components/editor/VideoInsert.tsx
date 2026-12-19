"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { ApiError, api } from "@/lib/api-client";
import { embedUrl } from "../doc/DocView";
import { Icon, faArrowLeft, faMagnifyingGlass, faSpinner, faVideo } from "../icons";
import { parseVideoUrl } from "./files";
import { SubForm, type Anchor } from "./popovers";

/** One result of GET /api/youtube/search. */
export interface YouTubeHit {
  id: string;
  title: string;
  channel: string;
  publishedAt: string;
  /** seconds */
  duration: number | null;
  views: number | null;
  thumb: { id: string; width: number; height: number } | null;
}
interface SearchPage { items: YouTubeHit[]; nextPageToken: string | null }

type Tab = "search" | "url";
const COLUMNS = 3;

const clock = (s: number | null) => {
  if (s === null || !Number.isFinite(s)) return "";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};

/**
 * Adding a video: search YouTube (through this site's API, thumbnails from this site), paste a
 * YouTube/Vimeo address, or upload a file.
 */
export function VideoInsert({ anchor, canPlay, isAdmin, onEmbed, onUpload, onClose }: {
  anchor: Anchor;
  /** The page's CSP lets it frame YouTube: the preview plays. */
  canPlay: boolean;
  isAdmin: boolean;
  onEmbed: (embed: { provider: "youtube" | "vimeo"; id: string }, preview?: YouTubeHit["thumb"]) => void;
  onUpload: () => void;
  onClose: () => void;
}) {
  const { m, locale, errorText } = useI18n();
  const t = m.editor.youtube;
  const root = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<Tab>("search");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<YouTubeHit[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [searched, setSearched] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ code: string; text: string } | null>(null);
  const [active, setActive] = useState(0);
  const [picked, setPicked] = useState<YouTubeHit | null>(null);
  const [url, setUrl] = useState("");
  const [badUrl, setBadUrl] = useState(false);
  const seq = useRef(0);
  /** Whether the site has a YouTube API key (null while asking). */
  const [configured, setConfigured] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    api<{ configured: boolean }>("/api/youtube/status").then((r) => { if (live) setConfigured(r.configured); }, () => { if (live) setConfigured(true); });
    return () => { live = false; };
  }, []);
  const noKey = configured === false || error?.code === "youtube.not_configured";

  useEffect(() => {
    const away = (e: PointerEvent) => { if (root.current && !root.current.contains(e.target as Node)) onClose(); };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [onClose]);

  async function search(q: string, pageToken?: string) {
    const term = q.trim();
    if (!term) return;
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ q: term, ...(pageToken ? { pageToken } : {}) });
      const page = await api<SearchPage>(`/api/youtube/search?${qs}`);
      if (mine !== seq.current) return;
      setItems((old) => (pageToken ? [...old, ...page.items] : page.items));
      setNext(page.nextPageToken);
      setSearched(term);
      if (!pageToken) setActive(0);
    } catch (err) {
      if (mine !== seq.current) return;
      const code = err instanceof ApiError ? Object.values(err.problem.errors ?? {}).flat()[0] ?? err.problem.title ?? "" : "";
      setError({ code: code.split("|")[0], text: errorText(err, m.common.requestFailed)[0] });
      if (!pageToken) setItems([]);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }

  // Search as the query settles (300 ms); Enter searches at once.
  useEffect(() => {
    if (tab !== "search" || noKey || !query.trim() || query.trim() === searched) return;
    const id = setTimeout(() => void search(query), 300);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, tab]);

  useEffect(() => {
    root.current?.querySelector(`.ed-yt-item[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const views = (n: number | null) => (n === null ? "" : new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(n));
  const thumbUrl = (h: YouTubeHit) => (h.thumb ? `/api/link-previews/${encodeURIComponent(h.thumb.id)}/image` : null);
  const insert = (h: YouTubeHit) => onEmbed({ provider: "youtube", id: h.id }, h.thumb);

  const resultKeys = (e: React.KeyboardEvent) => {
    if (!items.length) return;
    const last = items.length - 1;
    const move: Record<string, number> = {
      ArrowRight: Math.min(last, active + 1), ArrowLeft: Math.max(0, active - 1),
      ArrowDown: Math.min(last, active + COLUMNS), ArrowUp: Math.max(0, active - COLUMNS), Home: 0, End: last,
    };
    if (e.key in move) { e.preventDefault(); setActive(move[e.key]); }
    else if (e.key === "Enter") { e.preventDefault(); setPicked(items[active]); }
  };

  return (
    <div ref={root} className="ed-popover ed-video-insert ed-keep-focus" role="dialog" aria-label={m.editor.kinds.video}
      style={{ left: anchor.left, top: anchor.top }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        if (picked) setPicked(null); else onClose();
      }}>
      <div className="ed-tabs" role="tablist" aria-label={m.editor.kinds.video}>
        <button type="button" role="tab" aria-selected={tab === "search"} className={tab === "search" ? "selected" : ""}
          onClick={() => setTab("search")}>{t.tab}</button>
        <button type="button" role="tab" aria-selected={tab === "url"} className={tab === "url" ? "selected" : ""}
          onClick={() => setTab("url")}>{t.url}</button>
        <button type="button" className="ed-tab-action" onClick={onUpload}><Icon icon={faVideo} /> {m.editor.video.upload}</button>
      </div>

      {tab === "url" && (
        <SubForm className="ed-video-url" onSubmit={() => {
          const e = parseVideoUrl(url);
          if (!e) { setBadUrl(true); return; }
          onEmbed(e);
        }}>
          <input autoFocus className={badUrl ? "invalid" : undefined} aria-invalid={badUrl || undefined} placeholder={m.editor.video.url}
            aria-label={m.editor.video.url} value={url} onChange={(e) => { setUrl(e.target.value); setBadUrl(false); }} />
          <button type="button" data-submit>{m.editor.video.embed}</button>
        </SubForm>
      )}

      {tab === "search" && !picked && (
        <div className="ed-yt">
          <SubForm className="ed-yt-bar" onSubmit={() => void search(query)}>
            <Icon icon={faMagnifyingGlass} className="muted" />
            <input autoFocus type="search" placeholder={t.search} aria-label={t.search} value={query} disabled={noKey}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === "ArrowDown" && items.length) { e.preventDefault(); root.current?.querySelector<HTMLElement>(".ed-yt-results")?.focus(); } }} />
            {loading && <Icon icon={faSpinner} spin className="muted" />}
          </SubForm>

          {noKey ? (
            <p className="ed-yt-note ed-yt-nokey">
              {t.keyNeeded}
              {isAdmin && <> · <Link href="/admin/integrations" target="_blank">{t.settings}</Link></>}
            </p>
          ) : error && <p className="error ed-yt-note">{error.text}</p>}

          {items.length > 0 && (
            <ul className="ed-yt-results" role="listbox" aria-label={t.search} tabIndex={0}
              aria-activedescendant={`ed-yt-${active}`} onKeyDown={resultKeys}>
              {items.map((h, i) => (
                <li key={`${h.id}-${i}`} id={`ed-yt-${i}`} role="option" aria-selected={i === active} data-index={i} data-id={h.id}
                  className={`ed-yt-item${i === active ? " active" : ""}`}
                  onPointerEnter={() => setActive(i)} onClick={() => setPicked(h)}>
                  <span className="ed-yt-thumb">
                    {/* eslint-disable-next-line @next/next/no-img-element -- this site's copy of the thumbnail */}
                    {thumbUrl(h) && <img src={thumbUrl(h)!} alt="" loading="lazy" />}
                    {h.duration !== null && <span className="ed-yt-duration">{clock(h.duration)}</span>}
                  </span>
                  <span className="ed-yt-title">{h.title}</span>
                  <span className="ed-yt-meta">
                    {h.channel}
                    {h.views !== null && <> · {fmtViews(t.views, views(h.views))}</>}
                    {h.publishedAt && <> · {day(h.publishedAt, locale)}</>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {searched && !loading && !error && items.length === 0 && <p className="muted ed-yt-note">{t.noResults}</p>}
          {next && items.length > 0 && (
            <button type="button" className="link-button ed-yt-more" disabled={loading} onClick={() => void search(searched ?? query, next)}>
              {t.more}
            </button>
          )}
        </div>
      )}

      {tab === "search" && picked && (
        <div className="ed-yt-preview">
          <div className="ed-yt-frame">
            {canPlay
              ? <iframe src={embedUrl("youtube", picked.id)} title={picked.title} allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin" />
              // eslint-disable-next-line @next/next/no-img-element -- this site's copy of the thumbnail
              : thumbUrl(picked) && <img src={thumbUrl(picked)!} alt="" />}
          </div>
          <div className="ed-yt-title">{picked.title}</div>
          <div className="ed-yt-meta">{picked.channel}{picked.duration !== null && <> · {clock(picked.duration)}</>}</div>
          <div className="ed-popover-actions">
            <button type="button" className="secondary" onClick={() => setPicked(null)}><Icon icon={faArrowLeft} /> {t.back}</button>
            <button type="button" autoFocus className="ed-yt-insert" onClick={() => insert(picked)}>{t.insert}</button>
          </div>
        </div>
      )}
    </div>
  );
}

const fmtViews = (template: string, n: string) => template.replace("{n}", n);
const day = (iso: string, locale: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(d);
};
