"use client";

import type { Node as PMNode } from "prosemirror-model";
import { NodeSelection } from "prosemirror-state";
import type { EditorView, NodeView } from "prosemirror-view";
import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/i18n/client";
import { MAX_IMAGE_SIZE, MIN_IMAGE_SIZE, cleanImageSize, type CodeSource, type FileRef, type ImageExif, type VideoPoster, type VideoSource } from "@/lib/doc/schema";
import { FileCard } from "../doc/FileCard";
import { VideoPlayer } from "../doc/VideoPlayer";
import { LANGUAGES, languageName } from "../doc/highlight";
import { embedUrl } from "../doc/DocView";
import type { EmbedPolicy } from "@/lib/doc/embeds";
import { usePlugins } from "../PluginRuntime";
import { mountPluginElement, type PluginElement } from "@/lib/plugin-runtime";
import { labelIn } from "@/lib/plugins";
import "@/styles/plugin-block.css";
import { Icon, faPuzzlePiece, faArrowsRotate, faCamera, faCheck, faImage, faLink, faPen, faTrash, faUpDown, faVimeo, faXmark, faYoutube } from "../icons";
import { frameOf } from "./poster";
import { Select } from "../Select";
import { MathEditor } from "./MathEditor";
import type { RefNumber } from "./inline";
import { TableEditor, type TableEditorHandle } from "./table/TableEditor";
import type { TableData } from "./table/model";
import { videoEmbedUrl } from "./files";

/**
 * Blocks with their own controls (image, video, code, table, equation, file, link card) are
 * ProseMirror node views whose controls are React, rendered through portals inside the editor's
 * React tree (so they have the page's language and dialogs). Their editable text (captions, code)
 * stays ProseMirror's: the view's `contentDOM`.
 */

export interface BlockHost {
  view: () => EditorView | null;
  focusers: Map<string, (at: "start" | "end") => void>;
  refNumber: RefNumber;
  equationNumber: (blockId: string) => number | undefined;
  /** Bytes of a file (plain fetch or decrypted). */
  openFile: (file: FileRef) => Promise<Blob>;
  /** Something to show an image or play a video from (plain URL or a blob URL). */
  fileUrl: (file: FileRef) => Promise<string>;
  /** Updates one block's attributes; `history: false` for facts read from the file (sizes). */
  setAttrs: (blockId: string, attrs: Record<string, unknown>, history?: boolean) => void;
  undo: () => void;
  redo: () => void;
  focusSibling: (blockId: string, dir: -1 | 1) => void;
  newBlockAfter: (blockId: string) => void;
  deleteBlock: (blockId: string) => void;
  refreshLink: (blockId: string) => void;
  /** Sets a video's poster from a frame or an image (uploaded like any file). */
  uploadPoster: (blockId: string, image: Blob) => Promise<void>;
  /** Embedded code: pick other lines, fetch again (from a new URL), or turn into ordinary code. */
  embed: { changeRange: (blockId: string) => void; refetch: (blockId: string) => void; detach: (blockId: string) => void };
  /** The players the page may frame, those the admin allowed from here, and allowing one. */
  embeds: EmbedPolicy;
  allowedNow: Partial<Record<"youtube" | "vimeo", boolean>>;
  isAdmin: boolean;
  allowEmbed: (provider: "youtube" | "vimeo") => Promise<void>;
  /** Bumped when citation/equation numbers change. */
  infoVersion: number;
  /** A protected post's editor: its plugin blocks' data never goes to plugin code. */
  sealed: boolean;
}
export const BlockHostContext = createContext<BlockHost | null>(null);
const useHost = () => useContext(BlockHostContext)!;

// ---- the bridge ---------------------------------------------------------------------------------

interface Entry {
  key: number;
  node: PMNode;
  selected: boolean;
  mount: HTMLElement;
}

export class ViewStore {
  private entries = new Map<number, Entry>();
  private listeners = new Set<() => void>();
  private snapshot: Entry[] = [];
  private next = 1;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getSnapshot = () => this.snapshot;
  private emit() { this.snapshot = [...this.entries.values()]; for (const fn of this.listeners) fn(); }
  add(node: PMNode, mount: HTMLElement) { const key = this.next++; this.entries.set(key, { key, node, selected: false, mount }); this.emit(); return key; }
  update(key: number, patch: Partial<Entry>) {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.set(key, { ...e, ...patch });
    this.emit();
  }
  remove(key: number) { this.entries.delete(key); this.emit(); }
}

const CONTENT_KINDS = new Set(["image", "video", "code_block", "table"]);

class ReactBlockView implements NodeView {
  dom: HTMLElement;
  contentDOM?: HTMLElement;
  private mount: HTMLElement;
  private key: number;
  constructor(private node: PMNode, private store: ViewStore) {
    const kind = node.type.name;
    this.dom = document.createElement(kind === "image" || kind === "video" ? "figure" : "div");
    this.dom.className = `ed-block ed-${kind.replace("_", "-")}`;
    this.dom.setAttribute("data-block", node.attrs.id as string);
    this.mount = document.createElement("div");
    this.mount.className = "ed-nv";
    this.mount.contentEditable = "false";
    this.dom.appendChild(this.mount);
    if (CONTENT_KINDS.has(kind)) {
      this.contentDOM = document.createElement("div");
      this.contentDOM.className = "ed-nv-content";
      this.dom.appendChild(this.contentDOM);
    }
    this.key = store.add(node, this.mount);
    // A table's caption sits above it: its toolbar floats above the caption, not over it.
    if (kind === "table" && this.contentDOM && typeof ResizeObserver !== "undefined") {
      const content = this.contentDOM;
      this.observer = new ResizeObserver(() => this.dom.style.setProperty("--ed-caption-h", `${Math.round(content.getBoundingClientRect().height)}px`));
      this.observer.observe(content);
    }
  }
  private observer?: ResizeObserver;
  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    if (node.attrs.id !== this.node.attrs.id) this.dom.setAttribute("data-block", node.attrs.id as string);
    const same = node.attrs === this.node.attrs || JSON.stringify(node.attrs) === JSON.stringify(this.node.attrs);
    this.node = node;
    if (!same) this.store.update(this.key, { node });
    return true;
  }
  selectNode() { this.dom.classList.add("ProseMirror-selectednode"); this.store.update(this.key, { selected: true }); }
  deselectNode() { this.dom.classList.remove("ProseMirror-selectednode"); this.store.update(this.key, { selected: false }); }
  stopEvent(e: Event) { return this.mount.contains(e.target as Node); }
  ignoreMutation(m: MutationRecord | { type: "selection"; target: Node }) {
    if (!this.contentDOM) return true;
    if (m.target === this.dom && m.type === "attributes") return true;
    return !this.contentDOM.contains(m.target);
  }
  destroy() { this.observer?.disconnect(); this.store.remove(this.key); }
}

export function nodeViews(store: ViewStore) {
  const make = (node: PMNode) => new ReactBlockView(node, store);
  return { image: make, video: make, code_block: make, table: make, math: make, file: make, link_card: make, plugin: make };
}

/** Renders every block view into its node view's DOM. */
const NO_ENTRIES: Entry[] = [];
export function BlockViews({ store }: { store: ViewStore }) {
  const entries = useSyncExternalStore(store.subscribe, store.getSnapshot, () => NO_ENTRIES);
  return <>{entries.map((e) => createPortal(<BlockView node={e.node} selected={e.selected} />, e.mount, String(e.key)))}</>;
}

const BlockView = memo(function BlockView({ node, selected }: { node: PMNode; selected: boolean }) {
  switch (node.type.name) {
    case "image": return <ImageControls node={node} />;
    case "video": return <VideoControls node={node} />;
    case "code_block": return <CodeHeader node={node} />;
    case "table": return <TableControls node={node} />;
    case "math": return <MathControls node={node} />;
    case "file": return <FileControls node={node} selected={selected} />;
    case "link_card": return <LinkControls node={node} />;
    case "plugin": return <PluginControls node={node} />;
    default: return null;
  }
});

// ---- helpers -------------------------------------------------------------------------------------------

/** A URL to show a file from; plain files directly, encrypted ones decrypted into a blob URL. */
function useFileUrl(file: FileRef | null): string | null {
  const host = useHost();
  const [url, setUrl] = useState<{ id: string; url: string } | null>(null);
  useEffect(() => {
    if (!file) return;
    let live = true;
    host.fileUrl(file).then((u) => { if (live) setUrl({ id: file.id, url: u }); }).catch(() => {});
    return () => { live = false; };
    // The file's id and key decide where it comes from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.id, file?.key]);
  return file && url?.id === file.id ? url.url : null;
}

const blockId = (node: PMNode) => node.attrs.id as string;

/** Selects the block in the main editor when its controls take the focus (so the toolbar acts on it). */
function selectOnFocus(host: BlockHost, id: string) {
  const view = host.view();
  if (!view) return;
  const doc = view.state.doc;
  let pos = -1;
  doc.forEach((row, rowPos) => row.forEach((b, off) => { if (b.attrs.id === id) pos = rowPos + 1 + off; }));
  if (pos < 0) return;
  const sel = view.state.selection;
  if (sel instanceof NodeSelection && sel.from === pos) return;
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(doc, pos)));
}

export function exifParts(exif: ImageExif, locale: string): string[] {
  const out: string[] = [];
  const camera = [exif.make, exif.model].filter(Boolean) as string[];
  if (camera.length === 2 && camera[1].toLowerCase().startsWith(camera[0].toLowerCase())) camera.shift();
  if (camera.length) out.push(camera.join(" "));
  if (exif.lens) out.push(exif.lens);
  if (exif.focalLength) out.push(`${Math.round(exif.focalLength * 10) / 10}mm`);
  if (exif.fNumber) out.push(`f/${Math.round(exif.fNumber * 10) / 10}`);
  if (exif.exposureTime) out.push(exif.exposureTime < 1 ? `1/${Math.round(1 / exif.exposureTime)}s` : `${Math.round(exif.exposureTime * 10) / 10}s`);
  if (exif.iso) out.push(`ISO ${exif.iso}`);
  if (exif.takenAt) {
    const d = new Date(exif.takenAt);
    if (!Number.isNaN(d.getTime())) out.push(new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(d));
  }
  return out;
}

// ---- image ---------------------------------------------------------------------------------------------

/** Sizes a dragged edge sticks to when it comes within 2% of one. */
const SIZE_SNAPS = [25, 33, 50, 67, 75, 100];
const clampSize = (n: number) => Math.min(MAX_IMAGE_SIZE, Math.max(MIN_IMAGE_SIZE, Math.round(n)));
const snapSize = (n: number) => SIZE_SNAPS.find((p) => Math.abs(p - n) <= 2) ?? n;

function ImageControls({ node }: { node: PMNode }) {
  const host = useHost();
  const { m, locale } = useI18n();
  const file = node.attrs.file as FileRef;
  const url = useFileUrl(file);
  const id = blockId(node);
  const exif = node.attrs.exif as ImageExif | null;
  const alt = node.attrs.alt as string;
  const size = cleanImageSize(node.attrs.size) ?? null;
  /** The size while an edge is being dragged (saved when it is let go). */
  const [live, setLive] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const view = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const shown = live ?? size;

  /** The image's width now as a share of its column (also when it has no size of its own). */
  const current = () => {
    const col = view.current?.getBoundingClientRect().width, w = frame.current?.getBoundingClientRect().width;
    return col && w ? clampSize((w / col) * 100) : MAX_IMAGE_SIZE;
  };
  const save = (next: number | null) => { if (next !== size) host.setAttrs(id, { size: next }); };

  /** Either edge: the image stays centred, so it grows by twice what the edge moves. */
  const drag = (e: React.PointerEvent<HTMLSpanElement>, side: -1 | 1) => {
    if (e.button !== 0 || !view.current || !frame.current) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const col = view.current.getBoundingClientRect().width;
    const start = frame.current.getBoundingClientRect().width;
    const x0 = e.clientX;
    let next = clampSize((start / col) * 100), moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      moved = true;
      next = snapSize(clampSize(((start + side * 2 * (ev.clientX - x0)) / col) * 100));
      setLive(next);
    };
    const stop = (ev: Event) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      window.removeEventListener("keydown", cancel, true);
      setLive(null);
      if (ev.type === "pointerup" && moved) save(next);
    };
    const cancel = (ev: KeyboardEvent) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); moved = false; stop(ev); } };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
    window.addEventListener("keydown", cancel, true);
  };

  /** The right edge is also a slider: arrows by 5% (Shift: 1%), Home/End, Delete for its own size. */
  const keys = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 1 : 5;
    const by: Record<string, number> = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step };
    if (e.key in by && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); save(clampSize((size ?? current()) + by[e.key])); return; }
    if (e.key === "Home") { e.preventDefault(); save(MIN_IMAGE_SIZE); return; }
    if (e.key === "End") { e.preventDefault(); save(MAX_IMAGE_SIZE); return; }
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); save(null); return; }
    fieldKeys(e, host, id);
  };

  return (
    <div ref={view} className="ed-image-view" onFocus={() => selectOnFocus(host, id)}>
      {url
        ? (
          <div ref={frame} className={`ed-image-frame${live !== null ? " resizing" : ""}`} data-size={shown ?? undefined}
            style={shown ? ({ "--image-size": `${shown}%` } as React.CSSProperties) : undefined}>
            {/* eslint-disable-next-line @next/next/no-img-element -- an uploaded (possibly decrypted) image */}
            <img src={url} alt={alt} draggable={false}
              onLoad={(e) => {
                const img = e.currentTarget;
                if (!node.attrs.width && img.naturalWidth) host.setAttrs(id, { width: img.naturalWidth, height: img.naturalHeight }, false);
              }} />
            <span className="ed-resize ed-resize-start" aria-hidden="true" onPointerDown={(e) => drag(e, -1)} onDoubleClick={() => save(null)} />
            <span className="ed-resize ed-resize-end" role="slider" tabIndex={0} aria-label={m.editor.image.size}
              aria-valuemin={MIN_IMAGE_SIZE} aria-valuemax={MAX_IMAGE_SIZE} aria-valuenow={shown ?? undefined}
              aria-valuetext={shown ? `${shown}%` : m.editor.image.natural}
              onPointerDown={(e) => drag(e, 1)} onDoubleClick={() => save(null)} onKeyDown={keys}
              onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} />
            {(live !== null || focused) && <span className="ed-size-badge">{shown ? `${shown}%` : m.editor.image.natural}</span>}
          </div>
        )
        : <div className="ed-image-loading"><span className="ed-upload-spinner" /></div>}
      {exif && (
        <div className="doc-exif">
          {exifParts(exif, locale).map((p, i) => <span key={i} className="doc-exif-item">{p}</span>)}
        </div>
      )}
      <input className="ed-alt" placeholder={m.editor.image.alt} aria-label={m.editor.image.alt} value={alt} maxLength={500}
        onChange={(e) => host.setAttrs(id, { alt: e.target.value })}
        onKeyDown={(e) => fieldKeys(e, host, id)} />
    </div>
  );
}

/** Keys in a block's own fields: undo/redo go to the editor, Ctrl+↑/↓ leave the block. */
function fieldKeys(e: React.KeyboardEvent, host: BlockHost, id: string) {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) host.redo(); else host.undo(); return; }
  if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); host.redo(); return; }
  if (mod && e.key === "ArrowUp") { e.preventDefault(); host.focusSibling(id, -1); return; }
  if (mod && e.key === "ArrowDown") { e.preventDefault(); host.focusSibling(id, 1); return; }
  if (mod && e.key === "Enter") { e.preventDefault(); host.newBlockAfter(id); }
}

// ---- video ---------------------------------------------------------------------------------------------

function VideoControls({ node }: { node: PMNode }) {
  const host = useHost();
  const { m, fmt } = useI18n();
  const id = blockId(node);
  const source = node.attrs.source as VideoSource;
  const poster = node.attrs.poster as VideoPoster | null;
  const file = "file" in source ? source.file : null;
  const url = useFileUrl(file);
  const posterUrl = useFileUrl(poster?.file ?? null);
  const video = useRef<HTMLVideoElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [panel, setPanel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [allowing, setAllowing] = useState(false);
  if ("embed" in source) {
    const href = videoEmbedUrl(source.embed);
    const provider = source.embed.provider;
    const name = provider === "youtube" ? "YouTube" : "Vimeo";
    if (host.embeds[provider]) {
      return (
        <div className="ed-embed-player">
          <div className="doc-video-frame">
            <iframe src={embedUrl(provider, source.embed.id)} title={name} loading="lazy"
              allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />
          </div>
        </div>
      );
    }
    return (
      <div className="ed-embed-card">
        {poster?.preview
          // eslint-disable-next-line @next/next/no-img-element -- this site's copy of the provider's thumbnail
          ? <img className="ed-embed-poster" src={`/api/link-previews/${encodeURIComponent(poster.preview.id)}/image`} alt="" />
          : <Icon icon={source.embed.provider === "youtube" ? faYoutube : faVimeo} className="ed-embed-icon" />}
        <div className="ed-embed-body">
          <strong><Icon icon={source.embed.provider === "youtube" ? faYoutube : faVimeo} /> {source.embed.provider === "youtube" ? "YouTube" : "Vimeo"}</strong>
          <a className="doc-video-link" href={href} target="_blank" rel="noopener noreferrer">{href}</a>
          {host.isAdmin && (host.allowedNow[provider]
            ? <span className="ed-embed-allowed"><Icon icon={faCheck} /> {fmt(m.editor.video.allowed, { name })}</span>
            : (
              <button type="button" className="secondary ed-embed-allow" disabled={allowing}
                onClick={() => { setAllowing(true); void host.allowEmbed(provider).finally(() => setAllowing(false)); }}>
                {fmt(m.editor.video.allow, { name })}
              </button>
            ))}
        </div>
      </div>
    );
  }
  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); setPanel(false); } catch { /* the editor reports upload errors */ } finally { setBusy(false); } };
  return (
    <div className="ed-video-view" onFocus={() => selectOnFocus(host, id)} onKeyDown={(e) => fieldKeys(e, host, id)}>
      <VideoPlayer className="ed-video-player" src={url} poster={posterUrl} title={file?.name ?? m.editor.kinds.video} downloadName={file?.name} />
      <div className="ed-video-tools">
        <button type="button" className="link-button" aria-expanded={panel} onClick={() => setPanel(!panel)}>
          <Icon icon={faCamera} /> {m.editor.video.poster}
        </button>
        {panel && (
          <div className="ed-poster-panel">
            {/* Its own frame to pick from, apart from the player. */}
            {url && (
              <video ref={video} className="ed-poster-frame" src={url} muted playsInline preload="auto" aria-label={m.editor.video.scrub}
                onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
                onLoadedMetadata={(e) => setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)} />
            )}
            <input type="range" min={0} max={duration} step={0.04} value={time} aria-label={m.editor.video.scrub}
              onChange={(e) => { const v = video.current; if (v) { v.pause(); v.currentTime = Number(e.target.value); setTime(v.currentTime); } }} />
            <button type="button" className="secondary" disabled={busy || !duration}
              onClick={() => run(async () => { await host.uploadPoster(id, await frameOf(video.current!)); })}>
              {m.editor.video.useFrame}
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={() => picker.current?.click()}>
              <Icon icon={faImage} /> {m.editor.video.posterImage}
            </button>
            {busy && <span className="ed-upload-spinner" />}
            <input ref={picker} type="file" hidden accept="image/png,image/jpeg,image/webp"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void run(() => host.uploadPoster(id, f)); }} />
          </div>
        )}
      </div>
    </div>
  );
}

// ---- code ----------------------------------------------------------------------------------------------

const languageOptions = LANGUAGES.map((l) => ({ value: l, label: languageName(l), text: languageName(l) }));

function CodeHeader({ node }: { node: PMNode }) {
  const host = useHost();
  const { m, fmt } = useI18n();
  const id = blockId(node);
  const filename = node.attrs.filename as string;
  const language = node.attrs.language as string;
  const source = node.attrs.source as CodeSource | null;
  const lines = node.attrs.lines as { start: number; end: number } | null;
  const options = useMemo(() => (LANGUAGES.includes(language) ? languageOptions : [...languageOptions, { value: language, label: language, text: language }]), [language]);
  const langSelect = (
    <Select className="ed-code-lang" variant="plain" label={m.editor.code.language} value={language} options={options}
      onChange={(v) => { host.setAttrs(id, { language: v }); host.view()?.focus(); }} />
  );
  if (source) {
    const range = lines ? fmt(m.editor.embed.lines, { start: lines.start, end: lines.end }) : null;
    const parts = source.kind === "git"
      ? [source.repo, source.path, range, source.commit ? `@${source.commit.slice(0, 7)}` : null]
      : [source.file.name, range];
    const label = parts.filter(Boolean).join(" · ");
    return (
      <div className="doc-code-bar ed-code-bar ed-embed-bar" onFocus={() => selectOnFocus(host, id)}>
        {source.kind === "git"
          ? <a className="ed-embed-source doc-code-file" href={source.url} target="_blank" rel="noopener noreferrer nofollow" title={source.url}>{label}</a>
          : <span className="ed-embed-source doc-code-file" title={source.file.name}>{label}</span>}
        {source.kind === "git" && !source.commit && <span className="ed-embed-unpinned">{m.editor.embed.unpinned}</span>}
        {langSelect}
        <button type="button" className="icon-button" title={m.editor.embed.changeRange} aria-label={m.editor.embed.changeRange} onClick={() => host.embed.changeRange(id)}>
          <Icon icon={faUpDown} />
        </button>
        <button type="button" className="icon-button" title={m.editor.embed.refetch} aria-label={m.editor.embed.refetch} onClick={() => host.embed.refetch(id)}>
          <Icon icon={faArrowsRotate} />
        </button>
        <button type="button" className="icon-button" title={m.editor.embed.detach} aria-label={m.editor.embed.detach} onClick={() => host.embed.detach(id)}>
          <Icon icon={faPen} />
        </button>
      </div>
    );
  }
  return (
    <div className="doc-code-bar ed-code-bar" onFocus={() => selectOnFocus(host, id)}>
      <input className="ed-code-file doc-code-file" placeholder={m.editor.code.filename} aria-label={m.editor.code.filename}
        value={filename} maxLength={200} spellCheck={false}
        onChange={(e) => host.setAttrs(id, { filename: e.target.value })}
        onKeyDown={(e) => fieldKeys(e, host, id)} />
      {langSelect}
    </div>
  );
}

// ---- table ---------------------------------------------------------------------------------------------

function TableControls({ node }: { node: PMNode }) {
  const host = useHost();
  const id = blockId(node);
  const handle = useRef<TableEditorHandle>(null);
  useEffect(() => {
    host.focusers.set(id, (at) => handle.current?.focus(at));
    return () => { host.focusers.delete(id); };
  }, [host, id]);
  const tableHost = useMemo(() => ({
    undo: host.undo, redo: host.redo,
    focusPrev: () => host.focusSibling(id, -1), focusNext: () => host.focusSibling(id, 1),
    newBlockAfter: () => host.newBlockAfter(id), deleteBlock: () => host.deleteBlock(id),
  }), [host, id]);
  return (
    <div onFocus={() => selectOnFocus(host, id)}>
      <TableEditor value={node.attrs.table as TableData} onChange={(t) => host.setAttrs(id, { table: t })}
        refNumber={host.refNumber} host={tableHost} handleRef={handle} />
    </div>
  );
}

// ---- equation ------------------------------------------------------------------------------------------

function MathControls({ node }: { node: PMNode }) {
  const host = useHost();
  const id = blockId(node);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    host.focusers.set(id, (at) => {
      const ta = root.current?.querySelector("textarea");
      if (!ta) return;
      ta.focus();
      const p = at === "start" ? 0 : ta.value.length;
      ta.setSelectionRange(p, p);
    });
    return () => { host.focusers.delete(id); };
  }, [host, id]);
  const mathHost = useMemo(() => ({
    undo: host.undo, redo: host.redo,
    focusPrev: () => host.focusSibling(id, -1), focusNext: () => host.focusSibling(id, 1),
    newBlockAfter: () => host.newBlockAfter(id), deleteBlock: () => host.deleteBlock(id),
  }), [host, id]);
  return (
    <div ref={root} onFocus={() => selectOnFocus(host, id)}>
      <MathEditor tex={node.attrs.tex as string} numbered={!!node.attrs.numbered} number={host.equationNumber(id)}
        onChange={(p) => host.setAttrs(id, p)} host={mathHost} autoFocus={!node.attrs.tex} />
    </div>
  );
}

// ---- file ------------------------------------------------------------------------------------------------

function FileControls({ node }: { node: PMNode; selected: boolean }) {
  const host = useHost();
  const { m } = useI18n();
  const id = blockId(node);
  const file = node.attrs.file as FileRef;
  return (
    <div onFocus={() => selectOnFocus(host, id)} onKeyDown={(e) => fieldKeys(e, host, id)}>
      <FileCard file={file} archive={node.attrs.archive ?? undefined} open={host.openFile}
        href={file.key ? undefined : `/api/files/${encodeURIComponent(file.id)}`}
        actions={(
          <button type="button" className="icon-button" aria-label={m.editor.menu.delete} title={m.editor.menu.delete}
            onClick={() => host.deleteBlock(id)}>
            <Icon icon={faTrash} />
          </button>
        )} />
    </div>
  );
}

// ---- plugin block ------------------------------------------------------------------------------------------

/**
 * A plugin's block: its editor element in a shadow root (the plugin's style stays inside), its
 * changes saved as the block's data and text. Where the plugin isn't running, the block's text.
 */
function PluginControls({ node }: { node: PMNode }) {
  const host = useHost();
  const { m, locale } = useI18n();
  const id = blockId(node);
  const a = node.attrs as { plugin: string; block: string; data: Record<string, unknown>; fallback: string; stale: boolean };
  // Data the server found stale, or any in a protected post (never checked by the server), stays away from plugin code.
  const runs = !a.stale && !host.sealed;
  const info = usePlugins().find((p) => p.id === a.plugin)?.blocks.find((b) => b.name === a.block);
  const label = info ? labelIn(info.label, locale, a.block) : `${a.plugin} · ${a.block}`;
  const frame = useRef<HTMLDivElement>(null);
  const el = useRef<PluginElement | null>(null);
  // The data last sent by the plugin: echoing it back would re-render the plugin as it is typed in.
  const sent = useRef<string | null>(null);
  const [failed, setFailed] = useState(false);
  const off = failed || !runs;
  const latest = useRef({ data: a.data, fallback: a.fallback });
  useEffect(() => { latest.current = { data: a.data, fallback: a.fallback }; }, [a.data, a.fallback]);

  useEffect(() => {
    const box = frame.current;
    if (!box || !runs) return;
    const root = box.shadowRoot ?? box.attachShadow({ mode: "open" });
    let live = true;
    const onChange = (e: Event) => {
      const d = (e as CustomEvent).detail as { data?: unknown; fallback?: unknown } | null;
      if (!d || !d.data || typeof d.data !== "object" || Array.isArray(d.data)) return;
      const json = JSON.stringify(d.data);
      if (json.length > 64 * 1024) return;
      sent.current = json;
      host.setAttrs(id, { data: JSON.parse(json), fallback: typeof d.fallback === "string" ? d.fallback.slice(0, 2000) : latest.current.fallback });
    };
    void mountPluginElement(root, a.plugin, a.block, "editor", latest.current.data).then((x) => {
      if (!live) return;
      if (!x) { setFailed(true); return; }
      el.current = x;
      x.addEventListener("bytelog-change", onChange);
    });
    return () => {
      live = false;
      el.current?.removeEventListener("bytelog-change", onChange);
      el.current = null;
      root.replaceChildren();
    };
  }, [host, id, a.plugin, a.block, runs]);

  // Undo, redo, another change from outside: the plugin gets the data again.
  useEffect(() => {
    const json = JSON.stringify(a.data);
    if (!el.current || json === sent.current) return;
    sent.current = json;
    el.current.data = structuredClone(a.data);
  }, [a.data]);

  return (
    <div className="ed-plugin-view" onFocus={() => selectOnFocus(host, id)}>
      <div className="ed-plugin-bar">
        <span className="ed-plugin-label"><Icon icon={faPuzzlePiece} /> {label}</span>
        <button type="button" className="icon-button" aria-label={m.editor.menu.delete} title={m.editor.menu.delete} onClick={() => host.deleteBlock(id)}>
          <Icon icon={faTrash} />
        </button>
      </div>
      <div ref={frame} className="ed-plugin-frame" hidden={off} />
      {off && <p className="ed-plugin-fallback">{a.fallback || label}</p>}
    </div>
  );
}

// ---- link card ---------------------------------------------------------------------------------------------

function LinkControls({ node }: { node: PMNode }) {
  const host = useHost();
  const { m } = useI18n();
  const id = blockId(node);
  const a = node.attrs as { url: string; title: string | null; description: string | null; siteName: string | null; image: { id: string } | null; pending: boolean };
  let hostName = a.url;
  try { hostName = new URL(a.url).hostname; } catch { /* keep */ }
  return (
    <div className="ed-link-view" onFocus={() => selectOnFocus(host, id)} onKeyDown={(e) => fieldKeys(e, host, id)}>
      <a className="doc-link-card" href={a.url} target="_blank" rel="noopener noreferrer nofollow" onClick={(e) => { if (!e.ctrlKey && !e.metaKey) e.preventDefault(); }}>
        {a.pending
          ? <span className="doc-link-body ed-link-pending"><span className="ed-upload-spinner" /> {a.url}</span>
          : (
            <>
              {a.image && (
                <span className="doc-link-thumb">
                  {/* eslint-disable-next-line @next/next/no-img-element -- this site's thumbnail of the page's image */}
                  <img src={`/api/link-previews/${encodeURIComponent(a.image.id)}/image`} alt="" />
                </span>
              )}
              <span className="doc-link-body">
                <span className="doc-link-title">{a.title || a.url}</span>
                {a.description && <span className="doc-link-desc">{a.description}</span>}
                <span className="doc-link-site">{a.siteName || hostName}</span>
              </span>
            </>
          )}
      </a>
      <div className="ed-link-actions">
        <button type="button" className="icon-button" aria-label={m.editor.link.refresh} title={m.editor.link.refresh} disabled={a.pending}
          onClick={() => host.refreshLink(id)}>
          <Icon icon={faArrowsRotate} />
        </button>
        {a.image && (
          <button type="button" className="icon-button" aria-label={m.editor.link.removeImage} title={m.editor.link.removeImage}
            onClick={() => host.setAttrs(id, { image: null })}>
            <Icon icon={faImage} /><Icon icon={faXmark} className="ed-icon-badge" />
          </button>
        )}
        <a className="icon-button" href={a.url} target="_blank" rel="noopener noreferrer nofollow" aria-label={m.editor.link.open} title={m.editor.link.open}>
          <Icon icon={faLink} />
        </a>
      </div>
    </div>
  );
}
