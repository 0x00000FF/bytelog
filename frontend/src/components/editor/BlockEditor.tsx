"use client";

import { closeHistory, history, redo, undo, undoDepth, redoDepth } from "prosemirror-history";
import { InputRule, inputRules } from "prosemirror-inputrules";
import { Fragment, Slice, type MarkType, type Node as PMNode } from "prosemirror-model";
import { EditorState, NodeSelection, TextSelection, type Transaction } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { MAX_REFS, newId, type Block, type CodeSource, type Doc, type FileRef, type ImageExif, type Ref } from "@/lib/doc/schema";
import { openFile as openShared } from "@/lib/doc/files";
import {
  Icon, faBold, faBook, faCode, faCommentDots, faGripVertical, faImage, faItalic, faLink, faMinus, faPaperclip, faPlus,
  faRotateLeft, faRotateRight, faCodeBranch, faPuzzlePiece, faSquareRootVariable, faStrikethrough, faTable, faUnderline, faUpDown, faVideo,
} from "../icons";
import { Select } from "../Select";
import {
  allBlocks, besidePrevious, blockById, currentBlock, deleteBlock, duplicateBlock, focusSibling, insertBlock, insertedRows,
  kindOf, layoutValid, moveBlock, movedRows, moveVertical, newBlock, newBlockBelow, newPluginBlock, ownRow, selectBlockById, setRows,
  spanChange, spanOf, turnInto, type BlockLoc, type InsertKind, type Target, type TurnKind,
} from "./commands";
import { docToNode, inlineNodes, reparseBlock, sanitizeInlines } from "./convert";
import { archiveFormatOf, readArchive } from "./archive";
import {
  IMAGE_ACCEPT, VIDEO_ACCEPT, browserJpeg, isImageFile, isVideoFile, needsConversion, parseVideoUrl, prepareUpload, sha256Hex, singleUrl,
  type UploadKind,
} from "./files";
import { InlineHostContext, type InlineHost } from "./inline";
import { editorKeymap } from "./keymap";
import { groupsOf } from "./layout";
import { LoremPopover } from "./LoremPopover";
import { usePlugins } from "../PluginRuntime";
import { labelIn } from "@/lib/plugins";
import { BlockHostContext, BlockViews, nodeViews, ViewStore, type BlockHost } from "./nodeviews";
import { activeKey, activePlugin, decorationsPlugin, docInfo, embedGuard, fixPlugin, infoPlugin, refPrunePlugin, type Labels } from "./plugins";
import { CodeEmbedPicker } from "./CodeEmbedPicker";
import { codeLines } from "./convert";
import { captureFrame } from "./poster";
import { isLanguage, languageOfFile } from "../doc/highlight";
import { ApiError } from "@/lib/api-client";
import { CitePopover, LinkPopover, Menu, NotePopover, RefPopover, UrlPopover, type Anchor, type MenuItem } from "./popovers";
import { RefList } from "./RefList";
import { VideoInsert } from "./VideoInsert";
import { LinkBar, type LinkAction } from "./LinkBar";
import { useEmbedPolicy } from "../doc/EmbedPolicy";
import { useEditorEnv } from "./EditorEnv";
import { DIRECTIVES, type Directive } from "@/app/[lang]/admin/csp/shared";
import { PRESETS, withPreset } from "@/app/[lang]/admin/csp/presets";
import { newTable } from "./table/model";
import { TableSizePicker } from "./table/TableSizePicker";
import { schema, safeHref, TEXT_BLOCKS } from "./schema";
import { featureGuard } from "./features-guard";
import { DEFAULT_FEATURES, anyInline, type Features } from "@/lib/editor-features";
import "prosemirror-view/style/prosemirror.css";
import "@/styles/doc.css";
import "@/styles/editor.css";

const n = schema.nodes;

/**
 * An upload: its id (and key/iv when encrypted). Plain uploads also say what the server stored —
 * an HEIC is kept as a JPEG, GPS removed — so the block records those bytes, not the ones sent.
 */
export interface UploadResult {
  id: string; key?: string; iv?: string;
  sha256?: string; size?: number; type?: string; name?: string; exif?: ImageExif;
}

export interface BlockEditorProps {
  /** Read once; give the component a new key to load another document. */
  initial: Doc;
  /** Every change; `silent` for facts filled in by the editor itself (file hashes, image sizes). */
  onChange: (doc: Doc, meta?: { silent?: boolean }) => void;
  /** Uploads one file (encrypted when the post is protected). */
  upload: (file: File) => Promise<UploadResult>;
  /** Uploads are encrypted (a protected post): the server can't convert images, the browser does what it can. */
  encrypted?: boolean;
  /** Uploads and other work in flight; publishing waits for zero. */
  onBusy?: (count: number) => void;
  /** The post's language: the default for placeholder text. */
  lang?: string;
  /** Problems the server found, by block id. */
  flagged?: Map<string, string>;
  /** Where it writes: a post (which alone may pick a thumbnail), a comment or the guestbook. */
  variant?: "post" | "comment" | "guestbook";
  /**
   * What it may make here (lib/editor-features; the admin's choice for this place): its toolbar,
   * menus, keys and paste offer nothing else, and features-guard.ts removes what slips in. Read
   * once, like `initial`. Every feature when left out.
   */
  features?: Features;
  /** Pictures may be put in (guests write text only). */
  allowImages?: boolean;
}

type Popover =
  | { kind: "link"; anchor: Anchor; view: EditorView }
  | { kind: "note"; anchor: Anchor; view: EditorView }
  | { kind: "cite"; anchor: Anchor; view: EditorView }
  | { kind: "video" | "linkcard" | "lorem" | "tablesize"; anchor: Anchor; target?: Target }
  | { kind: "embed"; anchor: Anchor; target?: Target; initial?: string; replace?: string; error?: string | null }
  | { kind: "insert"; anchor: Anchor; target?: Target }
  | { kind: "block"; anchor: Anchor; id: string }
  | { kind: "ref"; anchor: Anchor; refId: string; pos: number; view: EditorView };

interface DropHint { left: number; top: number; width: number; height: number; vertical: boolean }

const INSERT_KINDS = ["paragraph", "heading2", "heading3", "heading4", "bullet", "ordered", "quote", "divider", "code", "embed", "table", "math", "image", "video", "file", "link", "lorem"] as const;
type AnyKind = (typeof INSERT_KINDS)[number];
/** A plugin's block in the insert menus: "plugin:<id>:<block>". */
type PluginKey = `plugin:${string}`;
type SlashKey = AnyKind | PluginKey;
const isPluginKey = (k: string): k is PluginKey => k.startsWith("plugin:");
const TURN_KINDS: TurnKind[] = ["paragraph", "heading2", "heading3", "heading4", "bullet", "ordered", "quote", "code"];
/** The feature each kind of block needs (lib/editor-features); paragraphs need none. */
const KIND_FEATURE: Record<AnyKind, string | null> = {
  paragraph: null, heading2: "heading", heading3: "heading", heading4: "heading", bullet: "list", ordered: "list", quote: "quote",
  divider: "divider", code: "code", embed: "embed", table: "table", math: "math", image: "image", video: "video", file: "file",
  link: "linkCard", lorem: "heading",
};
/** Kinds with their own toolbar button (the + menu holds the rest). */
const TOOLBAR_KINDS: AnyKind[] = ["image", "video", "file", "table", "code", "math"];

/** Extra words the slash menu matches, in every language. */
const SLASH_WORDS: Record<AnyKind, string> = {
  paragraph: "paragraph text p 문단 본문 段落", heading2: "heading h2 title 제목 見出し", heading3: "heading h3 제목 見出し",
  heading4: "heading h4 제목 見出し", bullet: "list bullet ul 목록 リスト", ordered: "numbered ordered ol 번호 순서 番号",
  quote: "quote blockquote 인용 引用", divider: "divider hr line 구분선 区切り", code: "code snippet 코드 コード",
  table: "table grid 표 테이블 表", math: "math equation tex latex formula 수식 방정식 数式", image: "image picture photo 이미지 그림 사진 画像",
  video: "video youtube vimeo 영상 동영상 動画", file: "file attachment upload 파일 첨부 ファイル", link: "link card url bookmark 링크 リンク",
  lorem: "lorem ipsum placeholder dummy 로렘 더미 ダミー",
  embed: "embed github gitlab gitea snippet 임베딩 임베드 埋め込み",
};

/** A file in a GitHub, GitLab or Gitea repository (the address of one file, maybe with #L lines). */
const isGitFileUrl = (url: string) => {
  try {
    const u = new URL(url);
    return /\/[^/]+\/[^/]+\/(-\/)?blob\/[^/]+\/.+/.test(u.pathname) || /\/[^/]+\/[^/]+\/src\/(branch|commit|tag)\/[^/]+\/.+/.test(u.pathname)
      || (u.hostname === "raw.githubusercontent.com");
  } catch { return false; }
};

const ICONS: Partial<Record<AnyKind, Parameters<typeof Icon>[0]["icon"]>> = {
  embed: faCodeBranch,
  image: faImage, video: faVideo, file: faPaperclip, table: faTable, code: faCode, math: faSquareRootVariable, divider: faMinus, link: faLink,
};

/** The paragraph text "/query" at the caret, for the slash menu. */
function slashQuery(state: EditorState): { query: string; loc: BlockLoc } | null {
  const sel = state.selection;
  if (!sel.empty) return null;
  const loc = currentBlock(state);
  if (!loc || loc.block.type !== n.paragraph || loc.block.childCount !== 1 || !loc.block.firstChild!.isText) return null;
  const text = loc.block.textContent;
  if (!text.startsWith("/") || text.length > 24 || /\s/.test(text) || sel.from !== loc.blockPos + 1 + text.length) return null;
  return { query: text.slice(1).toLowerCase(), loc };
}

/** Markdown-ish shortcuts at the start of an empty paragraph: "## ", "- ", "1. ", "> ", "```", "$$", "---". */
function shortcuts(f: Features) {
  const at = (re: RegExp, make: (m: RegExpMatchArray) => PMNode) => new InputRule(re, (state, match, start, end) => {
    const $s = state.doc.resolve(start);
    if ($s.depth !== 2 || $s.parent.type !== n.paragraph || $s.parentOffset !== 0 || $s.parent.content.size !== end - start - (match[0].length - (end - start)) && $s.parent.textContent.length + 1 !== match[0].length) return null;
    const loc = currentBlock(state);
    if (!loc) return null;
    const id = loc.block.attrs.id as string;
    const node = make(match);
    const keep = node.type === n.paragraph ? null : node;
    if (!keep) return null;
    const next = keep.type.create({ ...keep.attrs, id }, keep.content);
    const tr = state.tr.replaceWith(loc.blockPos, loc.blockPos + loc.block.nodeSize, next);
    return selectBlockById(tr, id, "start");
  });
  const rules: [string, InputRule][] = [
    ["heading", at(/^(#{2,4})\s$/, (m) => newBlock(`heading${m[1].length}` as InsertKind))],
    ["list", at(/^[-*]\s$/, () => newBlock("bullet"))],
    ["list", at(/^1[.)]\s$/, () => newBlock("ordered"))],
    ["quote", at(/^>\s$/, () => newBlock("quote"))],
    ["code", at(/^```$/, () => newBlock("code"))],
    ["math", at(/^\$\$$/, () => newBlock("math"))],
    ["divider", at(/^---$/, () => newBlock("divider"))],
  ];
  return inputRules({ rules: rules.filter(([k]) => f.has(k)).map(([, r]) => r) });
}

const markActive = (state: EditorState, type: MarkType) => {
  const { from, to, empty, $from } = state.selection;
  return empty ? !!type.isInSet(state.storedMarks ?? $from.marks()) : state.doc.rangeHasMark(from, to, type);
};

export function BlockEditor({
  initial, onChange, upload, onBusy, lang, flagged, encrypted = false, variant = "post", allowImages = true, features,
}: BlockEditorProps) {
  const f = useMemo(() => features ?? DEFAULT_FEATURES.post, [features]);
  const columns = f.has("columns");
  /** A kind of block this place may hold. */
  const kindAllowed = (k: AnyKind) => { const need = KIND_FEATURE[k]; return need === null || (f.has(need) && (k !== "image" || allowImages)); };
  /** Pasted HTML is worth reading only where it can keep some of its formatting. */
  const plainPaste = !anyInline(f) && !["heading", "list", "quote", "code", "table", "math"].some((k) => f.has(k));
  const { m, fmt, errorText, locale } = useI18n();
  const plugins = usePlugins();
  /** The plugins' blocks, for the insert menus. */
  // A protected post's plugin blocks never run (the server can't check their data): none are offered there.
  const pluginKinds = useMemo(() => new Map(plugins.filter((p) => !encrypted && (features ?? DEFAULT_FEATURES.post).has(`plugin:${p.id}`)).flatMap((p) => p.blocks.map((b) => [
    `plugin:${p.id}:${b.name}` as PluginKey,
    { plugin: p.id, block: b.name, initial: b.initial, label: labelIn(b.label, locale, b.name), words: [p.id, p.name.toLowerCase(), b.name] },
  ] as const))), [plugins, locale, features, encrypted]);
  const t = m.editor;
  const confirm = useConfirm();
  const frame = useRef<HTMLDivElement>(null);
  const mount = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const store = useMemo(() => new ViewStore(), []);
  const focusers = useMemo(() => new Map<string, (at: "start" | "end") => void>(), []);
  const [state, setState] = useState<EditorState | null>(null);
  const [inlineView, setInlineView] = useState<EditorView | null>(null);
  const [popover, setPopover] = useState<Popover | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [chrome, setChrome] = useState<{ id: string; left: number; top: number; width: number; height: number } | null>(null);
  const [drop, setDrop] = useState<DropHint | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(0);
  const [slashPick, setSlashPick] = useState<{ query: string; index: number }>({ query: "", index: 0 });
  const [slashClosed, setSlashClosed] = useState<{ id: string; query: string } | null>(null);
  const [infoVersion, setInfoVersion] = useState(0);
  // The link bar under a link at the caret: hidden after typing or Esc, back on the next caret move.
  const [linkHidden, setLinkHidden] = useState(false);
  const [linkBusy, setLinkBusy] = useState<LinkAction | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [inlineTick, setInlineTick] = useState(0);
  const linkBar = useRef<HTMLDivElement>(null);
  const linkVisible = useRef(false);
  const localFiles = useRef(new Map<string, File>());
  const urls = useRef(new Map<string, Promise<string>>());
  const pickTarget = useRef<{ kind: UploadKind | "code"; target?: Target; replace?: string }>({ kind: "file" });
  const pickers = {
    image: useRef<HTMLInputElement>(null), video: useRef<HTMLInputElement>(null), file: useRef<HTMLInputElement>(null), code: useRef<HTMLInputElement>(null),
  };
  const latest = useRef({ onChange, upload, onBusy, m, flagged, errorText, encrypted, f, allowImages, variant });
  useEffect(() => { latest.current = { onChange, upload, onBusy, m, flagged, errorText, encrypted, f, allowImages, variant }; });

  const labels = useRef<Labels>(null!);
  labels.current = {
    caption: (kind, num) => `${m.doc[kind]} ${num}.`,
    placeholder: { empty: t.placeholder.empty, caption: t.placeholder.caption, heading: t.placeholder.heading, list: t.placeholder.list, quote: t.placeholder.quote },
    thumbnail: { chosen: t.thumbnail.chosen, auto: t.thumbnail.auto },
  };

  const view = () => viewRef.current;

  // ---- the block being worked on is highlighted while the editor has the focus ----------------------------
  const setFocused = useCallback((focused: boolean) => {
    const v = viewRef.current;
    if (v && activeKey.getState(v.state)?.focused !== focused) v.dispatch(v.state.tr.setMeta(activeKey, { focused }));
  }, []);
  useEffect(() => {
    const v = viewRef.current;
    if (v) v.dispatch(v.state.tr.setMeta(activeKey, { dragging: !!dragging }));
  }, [dragging]);

  // ---- busy count -----------------------------------------------------------------------------------
  const busyRef = useRef(0);
  const work = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    busyRef.current++; setBusy(busyRef.current); latest.current.onBusy?.(busyRef.current);
    try { return await fn(); } finally { busyRef.current--; setBusy(busyRef.current); latest.current.onBusy?.(busyRef.current); }
  }, []);

  // ---- files ------------------------------------------------------------------------------------------
  const openFile = useCallback(async (file: FileRef): Promise<Blob> => {
    const local = localFiles.current.get(file.id);
    if (local) return local;
    const blob = await openShared(file);
    return blob.type === file.type ? blob : new Blob([blob], { type: file.type });
  }, []);
  const fileUrl = useCallback((file: FileRef): Promise<string> => {
    const local = localFiles.current.get(file.id);
    if (!file.key && !local) return Promise.resolve(`/api/files/${encodeURIComponent(file.id)}`);
    let p = urls.current.get(file.id);
    if (!p) { p = openFile(file).then((b) => URL.createObjectURL(b)); urls.current.set(file.id, p); p.catch(() => urls.current.delete(file.id)); }
    return p;
  }, [openFile]);
  useEffect(() => () => { for (const p of urls.current.values()) p.then((u) => URL.revokeObjectURL(u)).catch(() => {}); }, []);

  /** Sets attributes of a block found by id (it may have moved since). */
  const setAttrs = useCallback((id: string, attrs: Record<string, unknown>, inHistory = true) => {
    const v = viewRef.current;
    if (!v) return;
    const loc = blockById(v.state.doc, id);
    if (!loc) return;
    const tr = v.state.tr;
    for (const [k, val] of Object.entries(attrs)) tr.setNodeAttribute(loc.blockPos, k, val);
    if (!inHistory) tr.setMeta("addToHistory", false).setMeta("silent", true);
    v.dispatch(tr);
  }, []);

  const replaceBlock = useCallback((id: string, node: PMNode | null) => {
    const v = viewRef.current;
    if (!v) return;
    const loc = blockById(v.state.doc, id);
    if (!loc) return;
    let tr = v.state.tr.setMeta("addToHistory", false);
    if (node) tr.replaceWith(loc.blockPos, loc.blockPos + loc.block.nodeSize, node);
    else {
      const rows: PMNode[] = [];
      v.state.doc.forEach((r) => rows.push(r));
      if (loc.row.childCount === 1 && rows.length === 1) tr.replaceWith(loc.blockPos, loc.blockPos + loc.block.nodeSize, n.paragraph.create({ id: newId() }));
      else deleteBlock(v.state, (x) => { tr = x.setMeta("addToHistory", false); }, loc);
    }
    v.dispatch(tr);
  }, []);

  // ---- video players the page may frame (the CSP); the admin can allow one from here -------------------
  const pageEmbeds = useEmbedPolicy();
  const { isAdmin } = useEditorEnv();
  /** Allowed from this editor: the CSP has it now, the page plays it once it is loaded again. */
  const [allowedNow, setAllowedNow] = useState<Partial<Record<"youtube" | "vimeo", boolean>>>({});
  const allowEmbed = useCallback(async (provider: "youtube" | "vimeo") => {
    const preset = PRESETS.find((p) => p.key === provider);
    if (!preset) return;
    try {
      const s = await api<{ mode: "enforce" | "report"; sources: Partial<Record<Directive, string[]>> }>("/api/admin/settings/csp");
      const sources = Object.fromEntries(DIRECTIVES.map((d) => [d, s.sources?.[d] ?? []])) as Record<Directive, string[]>;
      await api("/api/admin/settings/csp", { method: "PUT", json: { mode: s.mode, sources: withPreset(preset, sources) } });
      setAllowedNow((a) => ({ ...a, [provider]: true }));
    } catch (err) {
      setErrors((e) => [...e, ...latest.current.errorText(err, latest.current.m.common.saveFailed)]);
    }
  }, []);

  // ---- video posters ------------------------------------------------------------------------------------
  const uploadPoster = useCallback((id: string, image: Blob, inHistory = true) => work(async () => {
    try {
      const file = image instanceof File ? image : new File([image], "poster.jpg", { type: "image/jpeg" });
      const prepared = await prepareUpload(file, "image");
      const up = await latest.current.upload(prepared.file);
      localFiles.current.set(up.id, prepared.file);
      const ref: FileRef = {
        id: up.id, name: file.name.slice(0, 200), type: file.type || "image/jpeg", size: prepared.file.size, sha256: prepared.sha256,
        ...(up.key && up.iv ? { key: up.key, iv: up.iv } : {}),
      };
      const v = viewRef.current;
      const old = v ? blockById(v.state.doc, id)?.block.attrs.poster as { preview?: unknown } | null : null;
      setAttrs(id, { poster: { ...(old?.preview ? { preview: old.preview } : {}), file: ref } }, inHistory);
    } catch {
      setErrors((e) => [...e, fmt(latest.current.m.editor.upload.failed, { name: image instanceof File ? image.name : "poster.jpg" })]);
    }
  }), [work, setAttrs, fmt]);

  /** The provider's thumbnail for an embedded video, kept on this site. */
  const fetchVideoPoster = useCallback((id: string, embed: { provider: "youtube" | "vimeo"; id: string }) => work(async () => {
    try {
      const p = await api<{ id: string; width: number; height: number }>("/api/link-previews/video", { method: "POST", json: embed });
      if (p?.id) setAttrs(id, { poster: { preview: { id: p.id, width: p.width ?? 0, height: p.height ?? 0 } } }, false);
    } catch { /* no poster: the card shows the provider's mark */ }
  }), [work, setAttrs]);

  /** Uploads files into blocks: a placeholder at once, the block when the upload is done. */
  const uploadFiles = useCallback(async (given: File[], kind: UploadKind | "auto", target?: Target) => {
    const v = viewRef.current;
    // Only the kinds of file this place takes (and pictures never from guests).
    const { f: has, allowImages: pictures } = latest.current;
    const images = has.has("image") && pictures;
    const fits = (file: File) => (isImageFile(file) ? images || has.has("file") : isVideoFile(file) ? has.has("video") || has.has("file") : has.has("file"));
    const files = given.filter(fits);
    if (files.length < given.length) {
      setErrors((e) => [...e, images && !has.has("file") && !has.has("video") ? latest.current.m.editor.upload.imagesOnly : latest.current.m.editor.upload.notHere]);
    }
    const kindFor = (file: File): UploadKind => (isImageFile(file) && images ? "image" : isVideoFile(file) && has.has("video") ? "video" : "file");
    if (!v || !files.length) return;
    const jobs: { id: string; file: File; kind: UploadKind }[] = [];
    let t = target;
    for (const file of files) {
      const k: UploadKind = kind === "auto" ? kindFor(file)
        : kind === "image" && !isImageFile(file) ? "file" : kind === "video" && !isVideoFile(file) ? "file" : kind;
      const id = newId();
      const placeholder = n.upload.create({ id, name: file.name });
      insertBlock(v.state, (tr) => v.dispatch(tr), placeholder, t);
      // The next file goes after this one.
      const loc = blockById(v.state.doc, id);
      t = loc ? { kind: "row", index: groupsOf(rowShapes(v.state.doc)).find((g) => loc.rowIndex >= g.start && loc.rowIndex < g.end)!.end } : undefined;
      jobs.push({ id, file, kind: k });
    }
    await Promise.all(jobs.map((job) => work(async () => {
      try {
        let source = job.file;
        let kind = job.kind;
        // HEIC/JPEG XL: the server converts plain uploads; a protected post's can only be converted here.
        if (kind === "image" && needsConversion(source) && latest.current.encrypted) {
          const jpeg = await browserJpeg(source);
          if (jpeg) source = jpeg; else kind = "file";
        }
        const prepared = await prepareUpload(source, kind);
        const up = await latest.current.upload(prepared.file);
        // An image the server converted is shown from its copy; the original stays the local preview otherwise.
        if (!up.type || up.type === prepared.file.type) localFiles.current.set(up.id, prepared.file);
        const ref: FileRef = {
          id: up.id, name: (up.name ?? source.name).slice(0, 200), type: up.type ?? (source.type || "application/octet-stream"),
          size: up.size ?? prepared.file.size, sha256: up.sha256 ?? prepared.sha256, ...(up.key && up.iv ? { key: up.key, iv: up.iv } : {}),
        };
        const cap = () => n.caption.create();
        const exif = up.exif ?? prepared.exif ?? null;
        const node = kind === "image" ? n.image.create({ id: job.id, file: ref, alt: "", exif }, cap())
          : kind === "video" ? n.video.create({ id: job.id, source: { file: ref } }, cap())
            : n.file.create({ id: job.id, file: ref, archive: prepared.archive ?? null });
        replaceBlock(job.id, node);
        if (kind === "video") {
          // A poster from a frame about a second in.
          await captureFrame(prepared.file).then((frame) => uploadPoster(job.id, frame, false)).catch(() => {});
        }
      } catch {
        replaceBlock(job.id, null);
        setErrors((e) => [...e, fmt(latest.current.m.editor.upload.failed, { name: job.file.name })]);
      }
    })));
  }, [work, replaceBlock, fmt, uploadPoster]);

  const fetchPreview = useCallback((id: string, url: string) => work(async () => {
    try {
      const p = await api<{ url: string; title?: string | null; description?: string | null; siteName?: string | null; image?: { id: string; width: number; height: number } | null; fetchedAt?: string }>(
        "/api/link-previews", { method: "POST", json: { url } });
      setAttrs(id, {
        url: safeHref(p.url) ?? url, title: p.title ?? null, description: p.description ?? null, siteName: p.siteName ?? null,
        image: p.image ?? null, fetchedAt: p.fetchedAt ?? null, pending: false,
      }, false);
    } catch {
      setAttrs(id, { pending: false }, false);
    }
  }), [work, setAttrs]);

  const insertLinkCard = useCallback((url: string, target?: Target, replace = true) => {
    const v = viewRef.current;
    if (!v) return;
    const id = newId();
    insertBlock(v.state, (tr) => v.dispatch(tr), n.link_card.create({ id, url, pending: true }), target, replace);
    void fetchPreview(id, url);
  }, [fetchPreview]);

  const insertEmbed = useCallback((embed: { provider: "youtube" | "vimeo"; id: string }, target?: Target, replace = true,
    preview?: { id: string; width: number; height: number } | null) => {
    const v = viewRef.current;
    if (!v) return;
    const id = newId();
    // A search result brings its thumbnail (already on this site); else ask for the provider's.
    const poster = preview ? { preview } : null;
    insertBlock(v.state, (tr) => v.dispatch(tr), n.video.create({ id, source: { embed }, poster }, n.caption.create()), target, replace);
    if (!preview) void fetchVideoPoster(id, embed);
  }, [fetchVideoPoster]);

  /** Blocks (pasted, generated) as new rows below the current block, or in place of an empty paragraph: one undo step. */
  const insertBlocks = useCallback((blocks: PMNode[]) => {
    const v = viewRef.current;
    if (!v || !blocks.length) return;
    const state = v.state;
    const rows: PMNode[] = [];
    state.doc.forEach((r) => rows.push(r));
    const loc = currentBlock(state);
    const newRows = blocks.map((b) => n.row.create({ id: newId() }, [b]));
    let at = rows.length;
    if (loc) {
      const g = groupsOf(rowShapes(state.doc)).find((x) => loc.rowIndex >= x.start && loc.rowIndex < x.end)!;
      at = g.end;
      if (loc.row.childCount === 1 && g.end - g.start === 1 && loc.block.type === n.paragraph && loc.block.content.size === 0) {
        rows.splice(loc.rowIndex, 1);
        at = loc.rowIndex;
      }
    }
    rows.splice(at, 0, ...newRows);
    // Its own undo step.
    const tr = closeHistory(setRows(state.tr, rows));
    v.dispatch(selectBlockById(tr, blocks[blocks.length - 1].attrs.id as string, "end"));
    v.focus();
  }, []);

  // ---- code embedding ------------------------------------------------------------------------------------
  type GitSource = Extract<CodeSource, { kind: "git" }>;
  interface Fetched { provider: GitSource["provider"]; host: string; repo: string; path: string; ref?: string | null; commit: string; url: string; language: string; lines: { start: number; end: number } | null; totalLines: number; code: string }
  const wholeCode = useRef(new Map<string, { code: string; language: string }>());
  const [picker, setPicker] = useState<{ code: string; language: string; title: string; initial?: { start: number; end: number }; submitLabel?: string; onPick: (l: { start: number; end: number }) => void } | null>(null);
  const sourceKey = (src: CodeSource) => (src.kind === "git" ? `git:${src.host}/${src.repo}@${src.commit}:${src.path}` : `file:${src.file.id}`);

  const embedError = (err: unknown) => {
    if (err instanceof ApiError) for (const raw of err.messages) {
      const text = (t.embed.errors as Record<string, string>)[raw.split("|")[0]];
      if (text) return text;
    }
    return t.embed.errors["code.fetch"];
  };

  /** The source's address pointing at these lines. */
  const permalink = (src: GitSource, l: { start: number; end: number }) => {
    const base = src.url.replace(/#.*$/, "");
    if (src.provider === "gitlab") return `${base}#L${l.start}-${l.end}`;
    if (src.provider === "github" || src.provider === "gitea") return `${base}#L${l.start}-L${l.end}`;
    return base;
  };

  /** An embedded code block showing lines `l` of `whole` (the caption kept from `old`). */
  const embedNode = (id: string, src: CodeSource, whole: string, language: string, l: { start: number; end: number }, old?: PMNode | null) => {
    const code = codeLines(whole).slice(l.start - 1, l.end).join("\n");
    const source = src.kind === "git" ? { ...src, url: permalink(src, l) } : src;
    const filename = src.kind === "git" ? src.path.split("/").pop() ?? src.path : src.file.name;
    const caption = old?.lastChild?.type === n.caption ? old.lastChild : n.caption.create();
    return n.code_block.create({ id, language, filename, lines: l, source }, [n.code_text.create(null, code ? schema.text(code) : null), caption]);
  };

  /** Puts an embedded block in place of the block `replace`, or inserts it. */
  const placeEmbed = (node: PMNode, target?: Target, replace?: string) => {
    const v = viewRef.current;
    if (!v) return;
    const loc = replace ? blockById(v.state.doc, replace) : null;
    if (loc) {
      const tr = v.state.tr.replaceWith(loc.blockPos, loc.blockPos + loc.block.nodeSize, node).setMeta("embed", true);
      v.dispatch(selectBlockById(tr, node.attrs.id as string));
    } else insertBlock(v.state, (tr) => v.dispatch(tr.setMeta("embed", true)), node, target);
    v.focus();
  };

  const defaultRange = (code: string, l?: { start: number; end: number } | null) => {
    const total = codeLines(code).length;
    return l && l.start >= 1 && l.end <= total && l.start <= l.end ? l : { start: 1, end: total <= 200 ? total : Math.min(total, 50) };
  };

  const embedFromUrl = useCallback((url: string, target?: Target, replace?: string) => work(async () => {
    let r: Fetched;
    try { r = await api<Fetched>("/api/code-embeds", { method: "POST", json: { url } }); }
    catch (err) { setPopover((p) => (p?.kind === "embed" ? { ...p, error: embedError(err) } : p)); return; }
    setPopover(null);
    const code = r.code.replace(/\r\n?/g, "\n");
    const src: GitSource = { kind: "git", provider: r.provider, host: r.host, repo: r.repo, path: r.path, commit: r.commit ?? "", url: r.url, ...(r.ref ? { ref: r.ref } : {}) };
    const language = isLanguage(r.language) ? r.language : languageOfFile(r.path);
    wholeCode.current.set(sourceKey(src), { code, language });
    const old = replace && viewRef.current ? blockById(viewRef.current.state.doc, replace)?.block : null;
    setPicker({
      code, language, title: `${r.repo} · ${r.path}`, initial: defaultRange(code, r.lines),
      onPick: (l) => { setPicker(null); placeEmbed(embedNode(replace ?? newId(), src, code, language, l, old), target, replace); },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [work]);

  const embedFromFile = useCallback(async (file: File, target?: Target, replace?: string) => {
    const code = (await file.text()).replace(/\r\n?/g, "\n");
    const language = languageOfFile(file.name);
    const old = replace && viewRef.current ? blockById(viewRef.current.state.doc, replace)?.block : null;
    setPicker({
      code, language, title: file.name, initial: defaultRange(code),
      onPick: (l) => {
        setPicker(null);
        void work(async () => {
          try {
            const prepared = await prepareUpload(file, "file");
            const up = await latest.current.upload(prepared.file);
            localFiles.current.set(up.id, prepared.file);
            const ref: FileRef = {
              id: up.id, name: file.name.slice(0, 200), type: file.type || "text/plain", size: prepared.file.size, sha256: prepared.sha256,
              ...(up.key && up.iv ? { key: up.key, iv: up.iv } : {}),
            };
            const src: CodeSource = { kind: "file", file: ref };
            wholeCode.current.set(sourceKey(src), { code, language });
            placeEmbed(embedNode(replace ?? newId(), src, code, language, l, old), target, replace);
          } catch {
            setErrors((e) => [...e, fmt(latest.current.m.editor.upload.failed, { name: file.name })]);
          }
        });
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [work, fmt]);

  const embedActions = useMemo(() => ({
    changeRange: (id: string) => {
      const v = viewRef.current;
      const loc = v ? blockById(v.state.doc, id) : null;
      const src = loc?.block.attrs.source as CodeSource | null;
      if (!loc || !src) return;
      const show = (code: string, language: string) => setPicker({
        code, language, title: src.kind === "git" ? `${src.repo} · ${src.path}` : src.file.name,
        initial: defaultRange(code, loc.block.attrs.lines), submitLabel: t.embed.apply,
        onPick: (l) => {
          setPicker(null);
          const here = blockById(viewRef.current!.state.doc, id);
          if (here) placeEmbed(embedNode(id, here.block.attrs.source as CodeSource, code, here.block.attrs.language as string, l, here.block), undefined, id);
        },
      });
      const cached = wholeCode.current.get(sourceKey(src));
      if (cached) { show(cached.code, loc.block.attrs.language as string); return; }
      void work(async () => {
        try {
          const code = src.kind === "git"
            ? (await api<Fetched>("/api/code-embeds", { method: "POST", json: { url: src.url } })).code
            : await (await openFile(src.file)).text();
          const norm = code.replace(/\r\n?/g, "\n");
          wholeCode.current.set(sourceKey(src), { code: norm, language: loc.block.attrs.language as string });
          show(norm, loc.block.attrs.language as string);
        } catch (err) { setErrors((e) => [...e, embedError(err)]); }
      });
    },
    refetch: (id: string) => {
      const v = viewRef.current;
      const loc = v ? blockById(v.state.doc, id) : null;
      const src = loc?.block.attrs.source as CodeSource | null;
      if (!v || !loc || !src) return;
      if (src.kind === "file") { pickTarget.current = { kind: "code", replace: id }; pickers.code.current?.click(); return; }
      const el = mount.current?.querySelector(`.ed-row > [data-block="${CSS.escape(id)}"]`);
      setPopover({ kind: "embed", anchor: el ? anchorAt(el.getBoundingClientRect()) : caretAnchor(v), initial: src.url, replace: id });
    },
    detach: async (id: string) => {
      if (!(await confirm({ message: t.embed.detachConfirm, confirmLabel: t.embed.detach }))) return;
      setAttrs(id, { source: null, lines: null });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [work, confirm, setAttrs, t]);

  // ---- references -------------------------------------------------------------------------------------
  const refsOf = (s: EditorState) => (s.doc.attrs.refs as Ref[]) ?? [];

  const cite = useCallback((target: EditorView, ref: Ref, isNew: boolean) => {
    const main = viewRef.current;
    if (!main) return;
    let id = ref.id;
    if (isNew) {
      if (refsOf(main.state).length >= MAX_REFS) return;
      id = newId();
      const tr = main.state.tr.setDocAttribute("refs", [...refsOf(main.state), { ...ref, id }]);
      if (target === main) {
        tr.replaceSelectionWith(n.citation.create({ ref: id }), false);
        main.dispatch(tr.scrollIntoView());
        main.focus();
        return;
      }
      main.dispatch(tr);
    }
    target.dispatch(target.state.tr.replaceSelectionWith(n.citation.create({ ref: id }), false).scrollIntoView());
    target.focus();
  }, []);

  const changeRef = useCallback((id: string, patch: Partial<Ref>) => {
    const v = viewRef.current;
    if (!v) return;
    v.dispatch(v.state.tr.setDocAttribute("refs", refsOf(v.state).map((r) => (r.id === id ? { ...r, ...patch } : r))));
  }, []);

  /** Where each reference is cited, in reading order: citation positions, or the table holding one. */
  const citeSites = (doc: PMNode) => {
    const out = new Map<string, number[]>();
    const add = (id: string, pos: number) => { const l = out.get(id) ?? []; l.push(pos); out.set(id, l); };
    doc.descendants((node, pos) => {
      if (node.type === n.citation) add(node.attrs.ref as string, pos);
      if (node.type === n.table) for (const mm of JSON.stringify(node.attrs.table ?? {}).matchAll(/"ref":"([^"]+)"/g)) add(mm[1], pos);
      return true;
    });
    return out;
  };

  const jumpTo = useCallback((refId: string, index: number) => {
    const v = viewRef.current;
    if (!v) return;
    const pos = citeSites(v.state.doc).get(refId)?.[index];
    if (pos === undefined) return;
    const node = v.state.doc.nodeAt(pos);
    if (node?.type === n.table) {
      const loc = blockById(v.state.doc, node.attrs.id as string);
      if (loc) focusBlockById(v, loc);
      return;
    }
    v.focus();
    v.dispatch(v.state.tr.setSelection(NodeSelection.create(v.state.doc, pos)).scrollIntoView());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const focusBlockById = (v: EditorView, loc: BlockLoc) => {
    const f = focusers.get(loc.block.attrs.id as string);
    v.dispatch(v.state.tr.setSelection(NodeSelection.create(v.state.doc, loc.blockPos)).scrollIntoView());
    if (f) f("start"); else v.focus();
  };

  /** A citation clicked (or Enter on it): its source in a popover. */
  const openRef = useCallback((v: EditorView, pos: number) => {
    const node = v.state.doc.nodeAt(pos);
    if (node?.type !== n.citation || !frame.current) return;
    const el = v.nodeDOM(pos) as HTMLElement | null;
    const rect = el?.getBoundingClientRect() ?? v.coordsAtPos(pos);
    setPopover({ kind: "ref", anchor: anchorAt({ left: rect.left, bottom: rect.bottom }), refId: node.attrs.ref as string, pos, view: v });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const openRefRef = useRef(openRef);
  useEffect(() => { openRefRef.current = openRef; });

  /** Takes one citation out of the text (the reference goes with its last one). */
  const removeCitation = (v: EditorView, pos: number, refId: string) => {
    const node = v.state.doc.nodeAt(pos);
    if (node?.type === n.citation && node.attrs.ref === refId) v.dispatch(v.state.tr.delete(pos, pos + node.nodeSize));
    v.focus();
  };

  // ---- popover positions --------------------------------------------------------------------------------
  const anchorAt = useCallback((rect: { left: number; bottom: number }): Anchor => {
    const f = frame.current!.getBoundingClientRect();
    return { left: Math.max(0, Math.min(rect.left - f.left, f.width - 320)), top: rect.bottom - f.top + 6 };
  }, []);
  const caretAnchor = useCallback((v: EditorView): Anchor => {
    try { const c = v.coordsAtPos(v.state.selection.from); return anchorAt({ left: c.left, bottom: c.bottom }); }
    catch { return anchorAt(v.dom.getBoundingClientRect()); }
  }, [anchorAt]);

  const openLink = useCallback((v: EditorView) => setPopover({ kind: "link", anchor: caretAnchor(v), view: v }), [caretAnchor]);
  const openCite = useCallback((v: EditorView) => setPopover({ kind: "cite", anchor: caretAnchor(v), view: v }), [caretAnchor]);
  const openNote = useCallback((v: EditorView) => setPopover({ kind: "note", anchor: caretAnchor(v), view: v }), [caretAnchor]);

  // ---- the editor ----------------------------------------------------------------------------------------
  useEffect(() => {
    const keyHost = { focusers, openLink: (v: EditorView) => openLinkRef.current(v), openCitation: (v: EditorView) => openCiteRef.current(v) };
    const startState = EditorState.create({
      doc: docToNode(initial),
      plugins: [
        infoPlugin(), fixPlugin(), refPrunePlugin(), embedGuard(),
        featureGuard(latest.current.f, { allowImages: latest.current.allowImages, thumbnail: latest.current.variant === "post" }),
        history(), shortcuts(latest.current.f),
        ...editorKeymap(keyHost, { columns: latest.current.f.has("columns"), features: latest.current.f }), decorationsPlugin(() => labels.current), activePlugin(),
      ],
    });
    let lastNumbers = "";
    const v: EditorView = new EditorView({ mount: mount.current! }, {
      state: startState,
      nodeViews: nodeViews(store),
      attributes: { class: "ed-content", role: "textbox", "aria-multiline": "true", "aria-label": latest.current.m.composer.body, spellcheck: "true" },
      dispatchTransaction(tr) {
        const next = v.state.apply(tr);
        v.updateState(next);
        setState(next);
        if (tr.docChanged) setLinkHidden(true);
        else if (tr.selectionSet) { setLinkHidden(false); setLinkError(null); }
        if (tr.docChanged) {
          const info = docInfo(next);
          latest.current.onChange(info.doc, tr.getMeta("silent") ? { silent: true } : undefined);
          const numbers = JSON.stringify([[...info.refs], [...info.equations]]);
          if (numbers !== lastNumbers) { lastNumbers = numbers; setInfoVersion((x) => x + 1); }
        }
      },
      handleKeyDown: (view, e) => {
        if (linkVisible.current && e.key === "Escape") { setLinkHidden(true); return true; }
        if (linkVisible.current && e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const first = linkBar.current?.querySelector<HTMLElement>("a, button:not(:disabled)");
          if (first) { first.focus(); return true; }
        }
        const sel = view.state.selection;
        if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && sel instanceof NodeSelection && sel.node.type === n.citation) {
          openRefRef.current(view, sel.from);
          return true;
        }
        return slashKeyRef.current(e);
      },
      handleClick: (view, _pos, event) => {
        const el = (event.target as HTMLElement).closest?.("sup.ed-cite");
        if (!el || !view.dom.contains(el)) return false;
        const pos = view.posAtDOM(el, 0) - (view.state.doc.nodeAt(view.posAtDOM(el, 0))?.type === n.citation ? 0 : 1);
        if (view.state.doc.nodeAt(pos)?.type !== n.citation) return false;
        openRefRef.current(view, pos);
        return true;
      },
      handlePaste: (_v, e, slice) => pasteRef.current(e, slice),
      handleDrop: (_v, e) => dropRef.current(e as DragEvent),
      handleDOMEvents: { focus: () => { setInlineView(null); return false; } },
    });
    viewRef.current = v;
    setState(v.state);
    return () => { v.destroy(); viewRef.current = null; };
    // Made once per mount; `initial` is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openLinkRef = useRef(openLink);
  const openCiteRef = useRef(openCite);
  useEffect(() => { openLinkRef.current = openLink; openCiteRef.current = openCite; });

  // Files without a recorded hash (posts from before the editor): hash them now; archives get their listing.
  const hydrated = useRef(false);
  useEffect(() => {
    const v = viewRef.current;
    if (!v || hydrated.current) return;
    hydrated.current = true;
    for (const b of allBlocks(v.state.doc)) {
      const a = b.block.attrs;
      const file: FileRef | undefined = a.file ?? a.source?.file;
      if (!file || file.sha256) continue;
      const id = a.id as string;
      void work(async () => {
        try {
          const blob = await openFile(file);
          const sha256 = await sha256Hex(blob);
          const patch: Record<string, unknown> = {};
          const fixed = { ...file, sha256, size: blob.size };
          if (b.block.type === n.video) patch.source = { file: fixed }; else patch.file = fixed;
          if (b.block.type === n.file && !a.archive) {
            const format = archiveFormatOf(file.name, file.type);
            const listing = format ? await readArchive(blob, format) : null;
            if (listing) patch.archive = listing;
          }
          setAttrs(id, patch, false);
        } catch { /* stays without a hash; the server says so on save */ }
      });
    }
  }, [state, work, openFile, setAttrs]);

  // ---- paste and drop --------------------------------------------------------------------------------------
  const pasteRef = useRef<(e: ClipboardEvent, slice: Slice) => boolean>(() => false);
  pasteRef.current = (e, slice) => {
    const v = viewRef.current;
    if (!v) return false;
    const data = e.clipboardData;
    const files = data ? Array.from(data.files) : [];
    if (files.length) {
      void uploadFiles(files, "auto");
      return true;
    }
    const { $from } = v.state.selection;
    if ($from.parent.type === n.code_text) return false;
    const text = data?.getData("text/plain") ?? "";
    // Where no formatting is allowed, pasted text stays text.
    const html = plainPaste ? "" : data?.getData("text/html") ?? "";
    const loc = currentBlock(v.state);
    const inEmptyParagraph = !!loc && loc.block.type === n.paragraph && loc.block.content.size === 0;
    // A lone URL in an empty paragraph: the URL first (one undo step back), then a video or a link card.
    const url = singleUrl(text);
    if (url && inEmptyParagraph && isGitFileUrl(url) && f.has("embed")) {
      v.dispatch(v.state.tr.insertText(url).addMark(loc!.blockPos + 1, loc!.blockPos + 1 + url.length, schema.marks.link.create({ href: url })));
      setPopover({ kind: "embed", anchor: caretAnchor(v), initial: url, replace: loc!.block.attrs.id as string });
      return true;
    }
    if (url && inEmptyParagraph && !html.includes("data-kind") && (parseVideoUrl(url) ? f.has("video") : f.has("linkCard"))) {
      const id = loc!.block.attrs.id as string;
      v.dispatch(v.state.tr.insertText(url).addMark(loc!.blockPos + 1, loc!.blockPos + 1 + url.length, schema.marks.link.create({ href: url })));
      const embed = parseVideoUrl(url);
      const at = blockById(v.state.doc, id)!;
      const tr = closeHistory(v.state.tr);
      const node = embed ? n.video.create({ id, source: { embed } }, n.caption.create()) : n.link_card.create({ id, url, pending: true });
      tr.replaceWith(at.blockPos, at.blockPos + at.block.nodeSize, node);
      v.dispatch(selectBlockById(tr, id));
      if (!embed) void fetchPreview(id, url); else void fetchVideoPoster(id, embed);
      return true;
    }
    const inline = $from.parent.inlineContent;
    const topText = !!loc && TEXT_BLOCKS.has(loc.block.type.name) && $from.depth === 2;
    if (!html) {
      if (!text) return plainPaste;
      const paras = text.replace(/\r\n?/g, "\n").split(/\n{2,}/).map((p) => p.replace(/^\n+|\n+$/g, "")).filter(Boolean);
      const runs = paras.map((p) => inlineNodes(sanitizeInlines([{ t: p }])));
      if (paras.length <= 1 || !topText) {
        // One paragraph (or inside a caption, cell, list item): line breaks stay line breaks.
        const nodes: PMNode[] = [];
        runs.forEach((r, i) => { if (i) nodes.push(n.hard_break.create(), n.hard_break.create()); nodes.push(...r); });
        v.dispatch(v.state.tr.replaceSelection(new Slice(Fragment.from(nodes), 0, 0)).scrollIntoView());
        return true;
      }
      splitInto(v, loc!, runs);
      return true;
    }
    // HTML: inline content goes in place; blocks become rows below.
    const refs = new Set(refsOf(v.state).map((r) => r.id));
    const blocks: PMNode[] = [];
    let pending: PMNode[] = [];
    const flush = () => { if (pending.length) { blocks.push(n.paragraph.create({ id: newId() }, pending)); pending = []; } };
    const collect = (frag: Fragment) => frag.forEach((node) => {
      if (node.type === n.row) { flush(); collect(node.content); return; }
      if (node.type.spec.group?.includes("block")) { flush(); const b = reparseBlock(node, refs); if (b) blocks.push(b); return; }
      if (node.type === n.code_text) { flush(); blocks.push(n.code_block.create({ id: newId() }, [node, n.caption.create()])); return; }
      if (node.isTextblock) { flush(); blocks.push(n.paragraph.create({ id: newId() }, node.content)); return; }
      if (node.isInline) { pending.push(node.type === n.citation && !refs.has(node.attrs.ref as string) ? schema.text(" ") : node); return; }
      collect(node.content);
    });
    collect(slice.content);
    flush();
    if (!blocks.length) return false;
    if (blocks.length === 1 && blocks[0].type === n.paragraph && inline) {
      v.dispatch(v.state.tr.replaceSelection(new Slice(blocks[0].content, 0, 0)).scrollIntoView());
      return true;
    }
    if (!topText && !inEmptyParagraph) {
      if (!inline) return false;
      const text2 = blocks.map((b) => b.textContent).join("\n\n");
      v.dispatch(v.state.tr.insertText(text2).scrollIntoView());
      return true;
    }
    insertBlocks(blocks);
    return true;
  };

  /** Several pasted paragraphs in a paragraph: the first joins the text before the caret, the last the text after. */
  function splitInto(v: EditorView, loc: BlockLoc, runs: PMNode[][]) {
    const s = v.state;
    const offset = s.selection.from - loc.blockPos - 1;
    const endOffset = s.selection.to - loc.blockPos - 1;
    const block = loc.block;
    const head = block.type.create(block.attrs, block.content.cut(0, offset).append(Fragment.from(runs[0])));
    const middle = runs.slice(1, -1).map((r) => n.paragraph.create({ id: newId() }, r));
    const last = n.paragraph.create({ id: newId() }, Fragment.from(runs[runs.length - 1]).append(block.content.cut(endOffset)));
    const rows: PMNode[] = [];
    s.doc.forEach((r) => rows.push(r));
    const blocks: PMNode[] = [];
    loc.row.forEach((b, _, i) => blocks.push(i === loc.blockIndex ? head : b));
    rows[loc.rowIndex] = n.row.create(loc.row.attrs, blocks);
    const g = groupsOf(rowShapes(s.doc)).find((x) => loc.rowIndex >= x.start && loc.rowIndex < x.end)!;
    rows.splice(g.end, 0, ...[...middle, last].map((b) => n.row.create({ id: newId() }, [b])));
    const tr = setRows(s.tr, rows);
    const lastLoc = blockById(tr.doc, last.attrs.id as string)!;
    tr.setSelection(TextSelection.create(tr.doc, lastLoc.blockPos + 1 + runs[runs.length - 1].reduce((a, x) => a + x.nodeSize, 0)));
    v.dispatch(tr.scrollIntoView());
  }

  const dropRef = useRef<(e: DragEvent) => boolean>(() => false);
  dropRef.current = (e) => {
    const v = viewRef.current;
    const files = e.dataTransfer ? Array.from(e.dataTransfer.files) : [];
    if (!v || !files.length) return false;
    e.preventDefault();
    const pos = v.posAtCoords({ left: e.clientX, top: e.clientY });
    let target: Target | undefined;
    if (pos) {
      const loc = blockAt(v.state.doc, pos.pos);
      if (loc) target = { kind: "row", index: groupsOf(rowShapes(v.state.doc)).find((g) => loc.rowIndex >= g.start && loc.rowIndex < g.end)!.end };
    }
    void uploadFiles(files, "auto", target);
    return true;
  };

  // ---- slash menu ------------------------------------------------------------------------------------------
  const slash = state ? slashQuery(state) : null;
  const slashOpen = !!slash && !(slashClosed?.id === slash.loc.block.attrs.id && slashClosed?.query === slash.query);
  const kindLabel = (k: SlashKey) => (isPluginKey(k) ? pluginKinds.get(k)?.label ?? k : t.kinds[k]);
  const slashItems = useMemo<SlashKey[]>(() => {
    if (!slash) return [];
    const q = slash.query;
    const core = INSERT_KINDS.filter((k) => k !== "paragraph" && kindAllowed(k)
      && (!q || t.kinds[k].toLowerCase().includes(q) || SLASH_WORDS[k].split(" ").some((w) => w.startsWith(q))));
    const extra = [...pluginKinds.entries()].filter(([, p]) => !q || p.label.toLowerCase().includes(q) || p.words.some((w) => w.startsWith(q))).map(([k]) => k);
    return [...core, ...extra];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slash?.query, t, pluginKinds, f, allowImages]);
  const slashIndex = slash && slashPick.query === slash.query ? slashPick.index : 0;
  const setSlashIndex = (f: number | ((i: number) => number)) =>
    setSlashPick({ query: slash?.query ?? "", index: typeof f === "number" ? f : f(slashIndex) });

  const slashKeyRef = useRef<(e: KeyboardEvent) => boolean>(() => false);
  slashKeyRef.current = (e) => {
    if (!slashOpen || !slashItems.length) return false;
    if (e.key === "ArrowDown") { setSlashIndex((i) => (i + 1) % slashItems.length); return true; }
    if (e.key === "ArrowUp") { setSlashIndex((i) => (i - 1 + slashItems.length) % slashItems.length); return true; }
    if (e.key === "Enter" || e.key === "Tab") { runSlash(slashItems[Math.min(slashIndex, slashItems.length - 1)]); return true; }
    if (e.key === "Escape") { setSlashClosed({ id: slash!.loc.block.attrs.id as string, query: slash!.query }); return true; }
    return false;
  };

  function runSlash(kind: SlashKey) {
    const v = viewRef.current;
    if (!v || !slash) return;
    const loc = slash.loc;
    v.dispatch(v.state.tr.delete(loc.blockPos + 1, loc.blockPos + loc.block.nodeSize - 1));
    runInsert(kind);
  }

  /** Inserts a kind of block (at a target, else below the current block or in place of an empty paragraph). */
  function runInsert(kind: SlashKey, target?: Target) {
    const v = viewRef.current;
    if (!v) return;
    if (isPluginKey(kind)) {
      const p = pluginKinds.get(kind);
      if (p) { insertBlock(v.state, (tr) => v.dispatch(tr), newPluginBlock(p.plugin, p.block, p.initial), target); v.focus(); }
      return;
    }
    if (kind === "image" || kind === "file") { pickTarget.current = { kind, target }; pickers[kind].current?.click(); return; }
    const anchor = chrome ? { left: Math.max(0, chrome.left), top: chrome.top + Math.min(chrome.height, 40) } : caretAnchor(v);
    if (kind === "embed") { setPopover({ kind: "embed", anchor: caretAnchorOr(v, anchor), target }); return; }
    if (kind === "table") { setPopover({ kind: "tablesize", anchor: caretAnchorOr(v, anchor), target }); return; }
    if (kind === "video" || kind === "link" || kind === "lorem") {
      setPopover({ kind: kind === "link" ? "linkcard" : kind, anchor: caretAnchorOr(v, anchor), target });
      return;
    }
    insertBlock(v.state, (tr) => v.dispatch(tr), newBlock(kind), target);
    const id = currentBlock(v.state)?.block.attrs.id as string | undefined;
    const f = id ? focusers.get(id) : undefined;
    if (f) setTimeout(() => f("start"), 0); else v.focus();
  }
  const caretAnchorOr = (v: EditorView, fallback: Anchor) => { try { return caretAnchor(v); } catch { return fallback; } };

  // ---- block chrome (handle, menus, insert buttons, drag) ------------------------------------------------------
  const selectedId = state ? (currentBlock(state)?.block.attrs.id as string | undefined) ?? null : null;
  const chromeId = dragging ?? hover ?? (popover?.kind === "block" ? popover.id : null) ?? selectedId;

  const measure = useCallback(() => {
    const f = frame.current;
    const el = chromeId ? mount.current?.querySelector<HTMLElement>(`.ed-row > [data-block="${CSS.escape(chromeId)}"]`) : null;
    if (!f || !el) { setChrome(null); return; }
    const fr = f.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    setChrome({ id: chromeId!, left: r.left - fr.left, top: r.top - fr.top, width: r.width, height: r.height });
  }, [chromeId]);
  useLayoutEffect(() => { measure(); }, [measure, state]);
  useEffect(() => {
    window.addEventListener("resize", measure);
    const ro = new ResizeObserver(() => measure());
    if (mount.current) ro.observe(mount.current);
    return () => { window.removeEventListener("resize", measure); ro.disconnect(); };
  }, [measure]);

  const onMouseMove = (e: React.MouseEvent) => {
    if (dragging) return;
    const target = e.target as HTMLElement;
    if (target.closest(".ed-chrome, .ed-menu, .ed-popover")) return;
    const el = target.closest<HTMLElement>(".ed-row > [data-block]");
    if (el) setHover(el.getAttribute("data-block"));
  };

  const chromeLoc = state && chrome ? blockById(state.doc, chrome.id) : null;

  /** The drop target under the pointer, and where its indicator goes. */
  function targetAt(x: number, y: number, moving: BlockLoc): { target: Target; hint: DropHint } | null {
    const v = viewRef.current!;
    const f = frame.current!.getBoundingClientRect();
    const doc = v.state.doc;
    const rows: PMNode[] = [];
    doc.forEach((r) => rows.push(r));
    const groups = groupsOf(rowShapes(doc));
    const rectOf = (id: string) => mount.current!.querySelector<HTMLElement>(`.ed-row > [data-block="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    const content = mount.current!.getBoundingClientRect();
    const blocksIn = (from: number, to: number) => {
      const out: { loc: BlockLoc; rect: DOMRect }[] = [];
      for (const b of allBlocks(doc)) if (b.rowIndex >= from && b.rowIndex < to) { const r = rectOf(b.block.attrs.id as string); if (r) out.push({ loc: b, rect: r }); }
      return out;
    };
    const rowHint = (index: number): DropHint => {
      let yy: number;
      if (index >= rows.length) { const last = blocksIn(groups[groups.length - 1].start, rows.length); yy = Math.max(...last.map((b) => b.rect.bottom)) + 6; }
      else { const g = blocksIn(index, groups.find((x) => x.start === index)!.end); yy = Math.min(...g.map((b) => b.rect.top)) - 6; }
      return { left: content.left - f.left, top: yy - f.top, width: content.width, height: 0, vertical: false };
    };
    const ok = (tt: Target) => movedRows(doc, moving.rowIndex, moving.blockIndex, tt) !== null;
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      const bs = blocksIn(g.start, g.end);
      if (!bs.length) continue;
      const top = Math.min(...bs.map((b) => b.rect.top));
      const bottom = Math.max(...bs.map((b) => b.rect.bottom));
      const nextTop = gi + 1 < groups.length ? Math.min(...blocksIn(groups[gi + 1].start, groups[gi + 1].end).map((b) => b.rect.top)) : Infinity;
      if (y < top && gi === 0) return { target: { kind: "row", index: 0 }, hint: rowHint(0) };
      if (y > bottom && y < nextTop) {
        const tt: Target = { kind: "row", index: g.end };
        return ok(tt) ? { target: tt, hint: rowHint(g.end) } : null;
      }
      if (y < top || y > bottom) continue;
      const edge = Math.min(16, (bottom - top) / 4);
      if (y < top + edge) { const tt: Target = { kind: "row", index: g.start }; return ok(tt) ? { target: tt, hint: rowHint(g.start) } : null; }
      if (y > bottom - edge) { const tt: Target = { kind: "row", index: g.end }; return ok(tt) ? { target: tt, hint: rowHint(g.end) } : null; }
      if (!columns) {
        // One block per row: blocks only go between rows.
      } else if (g.end - g.start === 1) {
        // Beside: before the first block whose middle is right of the pointer.
        const idx = bs.filter((b) => (b.rect.left + b.rect.right) / 2 < x).length;
        const tt: Target = { kind: "beside", row: g.start, index: idx };
        if (ok(tt)) {
          const lx = idx === 0 ? bs[0].rect.left - 8 : idx >= bs.length ? bs[bs.length - 1].rect.right + 8 : (bs[idx - 1].rect.right + bs[idx].rect.left) / 2;
          return { target: tt, hint: { left: lx - f.left, top: top - f.top, width: 0, height: bottom - top, vertical: true } };
        }
      } else {
        // A tall block's group: the free column, between its rows.
        const tall = bs.filter((b) => b.loc.rowIndex === g.start && (g.spans?.[b.loc.blockIndex] ?? 1) > 1);
        const inTall = tall.some((b) => x >= b.rect.left && x <= b.rect.right);
        if (!inTall) {
          const col = bs.filter((b) => !tall.includes(b) && x >= b.rect.left - 12 && x <= b.rect.right + 12);
          if (col.length) {
            const at = Math.max(1, col.filter((b) => (b.rect.top + b.rect.bottom) / 2 < y).length);
            const tt: Target = { kind: "stack", start: g.start, at };
            if (ok(tt)) {
              const above = col.filter((b) => b.loc.rowIndex - g.start < at).pop();
              const yy = (above?.rect.bottom ?? top) + 6;
              const cx = col[0].rect;
              return { target: tt, hint: { left: cx.left - f.left, top: yy - f.top, width: cx.width, height: 0, vertical: false } };
            }
          }
        }
      }
      const tt: Target = { kind: "row", index: y < (top + bottom) / 2 ? g.start : g.end };
      return ok(tt) ? { target: tt, hint: rowHint(tt.index) } : null;
    }
    const tt: Target = { kind: "row", index: rows.length };
    return ok(tt) ? { target: tt, hint: rowHint(rows.length) } : null;
  }

  function startDrag(e: React.PointerEvent, loc: BlockLoc) {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX, startY = e.clientY;
    const id = loc.block.attrs.id as string;
    let moved = false;
    let current: Target | null = null;
    const handle = e.currentTarget as HTMLElement;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
      if (!moved) { moved = true; setDragging(id); setPopover(null); }
      const v = viewRef.current!;
      const here = blockById(v.state.doc, id);
      if (!here) return;
      const hit = targetAt(ev.clientX, ev.clientY, here);
      current = hit?.target ?? null;
      setDrop(hit?.hint ?? null);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      setDrop(null);
      setDragging(null);
      const v = viewRef.current!;
      if (!moved) {
        openBlockMenu(id, handle);
        return;
      }
      const here = blockById(v.state.doc, id);
      if (here && current) { moveBlock(v.state, (tr) => v.dispatch(tr), here, current); v.focus(); }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  function startSpan(e: React.PointerEvent, loc: BlockLoc) {
    if (e.button !== 0) return;
    e.preventDefault();
    const id = loc.block.attrs.id as string;
    let span = spanOf(loc);
    const move = (ev: PointerEvent) => {
      const v = viewRef.current!;
      const here = blockById(v.state.doc, id);
      if (!here) return;
      // Rows below whose top the pointer has passed.
      let k = 1;
      for (const b of allBlocks(v.state.doc)) {
        if (b.rowIndex <= here.rowIndex || b.blockIndex !== 0) continue;
        const el = mount.current!.querySelector<HTMLElement>(`.ed-row > [data-block="${CSS.escape(b.block.attrs.id as string)}"]`);
        if (el && el.getBoundingClientRect().top + 8 < ev.clientY) k = b.rowIndex - here.rowIndex + 1;
      }
      for (let s = k; s >= 1; s--) {
        if (s === spanOf(here) || spanChange(v.state, here, s)) { span = s; break; }
      }
      const f = frame.current!.getBoundingClientRect();
      const el = mount.current!.querySelector<HTMLElement>(`.ed-row > [data-block="${CSS.escape(id)}"]`)!;
      const r = el.getBoundingClientRect();
      let bottom = r.top;
      for (const b of allBlocks(v.state.doc)) {
        if (b.rowIndex >= here.rowIndex && b.rowIndex < here.rowIndex + span) {
          const e2 = mount.current!.querySelector<HTMLElement>(`.ed-row > [data-block="${CSS.escape(b.block.attrs.id as string)}"]`);
          if (e2 && (span === 1 ? b.block === here.block : b.block !== here.block)) bottom = Math.max(bottom, e2.getBoundingClientRect().bottom);
        }
      }
      setDrop({ left: r.left - f.left, top: bottom - f.top + 3, width: r.width, height: 0, vertical: false });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrop(null);
      const v = viewRef.current!;
      const here = blockById(v.state.doc, id);
      if (here && span !== spanOf(here)) {
        const rows = spanChange(v.state, here, span);
        if (rows) v.dispatch(setRows(v.state.tr, rows));
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function openBlockMenu(id: string, from: HTMLElement) {
    setPopover({ kind: "block", anchor: anchorAt(from.getBoundingClientRect()), id });
  }

  function blockMenuItems(id: string): (MenuItem | "separator")[] {
    const v = viewRef.current;
    const loc = v ? blockById(v.state.doc, id) : null;
    if (!v || !loc) return [];
    const run = (fn: (s: EditorState, d: (tr: Transaction) => void, l: BlockLoc) => unknown) => () => {
      const here = blockById(v.state.doc, id);
      if (here) fn(v.state, (tr) => v.dispatch(tr), here);
      v.focus();
    };
    const kind = kindOf(loc.block);
    const items: (MenuItem | "separator")[] = [];
    const turns = TURN_KINDS.filter((k) => kindAllowed(k));
    if (kind && turns.length > 1) {
      for (const k of turns) items.push({ key: `turn-${k}`, label: t.kinds[k], checked: k === kind, onSelect: run((s, d, l) => turnInto(s, d, l, k)) });
      items.push("separator");
    }
    const prev = besidePrevious(v.state, loc);
    const own = ownRow(v.state, loc);
    const taller = spanChange(v.state, loc, spanOf(loc) + 1);
    const select = (s: EditorState, l: BlockLoc) => s.apply(s.tr.setSelection(NodeSelection.create(s.doc, l.blockPos)));
    items.push(
      { key: "up", label: t.menu.moveUp, icon: undefined, onSelect: run((s, d, l) => moveVertical(select(s, l), d, -1)) },
      { key: "down", label: t.menu.moveDown, onSelect: run((s, d, l) => moveVertical(select(s, l), d, 1)) },
      ...(columns ? [
        { key: "beside", label: t.menu.besidePrevious, disabled: !prev, onSelect: run((s, d, l) => prev && moveBlock(s, d, l, prev)) },
        { key: "own", label: t.menu.ownRow, disabled: !own, onSelect: run((s, d, l) => own && moveBlock(s, d, l, own)) },
        { key: "taller", label: t.menu.extendDown, disabled: !taller, onSelect: () => { const r = spanChange(v.state, blockById(v.state.doc, id)!, spanOf(blockById(v.state.doc, id)!) + 1); if (r) v.dispatch(setRows(v.state.tr, r)); } },
        { key: "one", label: t.menu.oneRow, disabled: spanOf(loc) === 1, onSelect: () => { const r = spanChange(v.state, blockById(v.state.doc, id)!, 1); if (r) v.dispatch(setRows(v.state.tr, r)); } },
      ] : []),
      ...(variant === "post" ? thumbItems(loc) : []),
      "separator",
      { key: "dup", label: t.menu.duplicate, onSelect: run((s, d, l) => duplicateBlock(s, d, l)) },
      { key: "delete", label: t.menu.delete, danger: true, onSelect: run((s, d, l) => deleteBlock(s, d, l)) },
    );
    return items;
  }

  function thumbItems(loc: BlockLoc): MenuItem[] {
    const v = viewRef.current!;
    const b = loc.block;
    const usable = b.type === n.image || (b.type === n.video && !!(b.attrs.poster?.file || b.attrs.poster?.preview));
    if (!usable) return [];
    const chosen = v.state.doc.attrs.thumbnail === b.attrs.id;
    return [{
      key: "thumb", label: chosen ? t.menu.unthumbnail : t.menu.thumbnail,
      onSelect: () => { v.dispatch(v.state.tr.setDocAttribute("thumbnail", chosen ? null : b.attrs.id)); v.focus(); },
    }];
  }

  function insertMenuItems(target?: Target): MenuItem[] {
    const kinds = INSERT_KINDS.filter(kindAllowed);
    const core: MenuItem[] = kinds.map((k) => ({ key: k, label: t.kinds[k], icon: ICONS[k], onSelect: () => runInsert(k, target) }));
    return [...core, ...[...pluginKinds.entries()].map(([k, p]) => ({ key: k, label: p.label, icon: faPuzzlePiece, onSelect: () => runInsert(k, target) }))];
  }

  // ---- hosts for node views and inline editors ---------------------------------------------------------------
  const host = useMemo<BlockHost>(() => {
    const info = () => (viewRef.current ? docInfo(viewRef.current.state) : null);
    return {
      view, focusers, openFile, fileUrl, setAttrs, sealed: encrypted,
      refNumber: (id) => info()?.refs.get(id),
      equationNumber: (id) => info()?.equations.get(id),
      undo: () => { const v = viewRef.current; if (v) undo(v.state, v.dispatch); },
      redo: () => { const v = viewRef.current; if (v) redo(v.state, v.dispatch); },
      focusSibling: (id, dir) => { const v = viewRef.current; if (!v) return; const loc = blockById(v.state.doc, id); if (loc) focusSibling(v, dir, focusers, loc); },
      newBlockAfter: (id) => { const v = viewRef.current; if (!v) return; const loc = blockById(v.state.doc, id); if (loc) { newBlockBelow(v.state.apply(v.state.tr.setSelection(NodeSelection.create(v.state.doc, loc.blockPos))), (tr) => v.dispatch(tr), loc); v.focus(); } },
      deleteBlock: (id) => {
        const v = viewRef.current; if (!v) return;
        const loc = blockById(v.state.doc, id);
        if (!loc) return;
        deleteBlock(v.state, (tr) => v.dispatch(tr), loc);
        const now = currentBlock(v.state);
        const f = now ? focusers.get(now.block.attrs.id as string) : undefined;
        if (f) f("end"); else v.focus();
      },
      refreshLink: (id) => {
        const v = viewRef.current; if (!v) return;
        const loc = blockById(v.state.doc, id);
        if (!loc) return;
        setAttrs(id, { pending: true }, false);
        void fetchPreview(id, loc.block.attrs.url as string);
      },
      uploadPoster: (id, image) => uploadPoster(id, image),
      embeds: pageEmbeds, allowedNow, isAdmin, allowEmbed,
      embed: embedActions,
      infoVersion,
    };
    // `infoVersion` makes a new host when numbers change, so the views show them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [infoVersion, openFile, fileUrl, setAttrs, fetchPreview, uploadPoster, embedActions, pageEmbeds, allowedNow, isAdmin, allowEmbed]);

  const inlineHost = useMemo<InlineHost>(() => ({
    setActive: (v) => setInlineView(v),
    openLink: (v) => openLinkRef.current(v),
    openCitation: (v) => openCiteRef.current(v),
    editRef: (v, pos) => openRefRef.current(v, pos),
    undo: () => host.undo(),
    redo: () => host.redo(),
    changed: (docChanged) => {
      setInlineTick((x) => x + 1);
      if (docChanged) setLinkHidden(true); else { setLinkHidden(false); setLinkError(null); }
    },
  }), [host]);

  // ---- toolbar -------------------------------------------------------------------------------------------
  const target = (): EditorView | null => (inlineView && inlineView.dom.isConnected ? inlineView : viewRef.current);
  const tv = state ? target() : null;
  const tstate = tv?.state ?? state;
  const mark = (type: MarkType) => () => {
    const v = target();
    if (!v) return;
    toggle(type)(v.state, v.dispatch);
    v.focus();
  };
  const cur = state ? currentBlock(state) : null;

  // ---- the link at the caret: where it goes, and what it can become ---------------------------------------
  void inlineTick;
  const focusedHere = !!state && !!activeKey.getState(state)?.focused;
  const link = (() => {
    const lv = tv;
    if (!lv || !focusedHere || linkHidden || popover) return null;
    const ls = lv.state;
    if (!(ls.selection instanceof TextSelection) || ls.selection.from !== ls.selection.to) return null;
    const { $from } = ls.selection;
    const mark = schema.marks.link.isInSet($from.marks()) ?? schema.marks.link.isInSet($from.nodeAfter?.marks ?? []);
    if (!mark) return null;
    const range = linkRange(ls, $from.pos);
    if (!range) return null;
    let anchor: Anchor;
    try {
      const a = lv.coordsAtPos(range.from), b = lv.coordsAtPos(range.to, -1);
      anchor = anchorAt({ left: a.left, bottom: Math.max(a.bottom, b.bottom) });
    } catch { return null; }
    return { view: lv, range, href: mark.attrs.href as string, anchor };
  })();
  linkVisible.current = !!link;

  /** Where a block made from the link goes: in place of a paragraph that is only the link, else in a row below. */
  function linkPlace(l: NonNullable<typeof link>): { replace?: string; target: Target } | null {
    const v = viewRef.current;
    if (!v) return null;
    const loc = currentBlock(v.state);
    if (!loc) return null;
    const g = groupsOf(rowShapes(v.state.doc)).find((x) => loc.rowIndex >= x.start && loc.rowIndex < x.end)!;
    const target: Target = { kind: "row", index: g.end };
    if (l.view === v && loc.block.type === n.paragraph && loc.block.textContent.trim() === v.state.doc.textBetween(l.range.from, l.range.to).trim()) {
      return { replace: loc.block.attrs.id as string, target };
    }
    return { target };
  }

  async function linkAction(a: LinkAction) {
    const l = link;
    const v = viewRef.current;
    const place = l && linkPlace(l);
    if (!l || !v || !place) return;
    const put = (node: PMNode) => {
      const loc = place.replace ? blockById(v.state.doc, place.replace) : null;
      let tr = v.state.tr;
      if (loc) tr.replaceWith(loc.blockPos, loc.blockPos + loc.block.nodeSize, node);
      else {
        const rows = insertedRows(v.state.doc, place.target, node);
        if (!rows) return;
        tr = setRows(tr, rows);
      }
      v.dispatch(selectBlockById(tr, node.attrs.id as string));
      v.focus();
    };
    if (a === "code") { void embedFromUrl(l.href, place.target, place.replace); return; }
    if (a === "video") {
      const embed = parseVideoUrl(l.href);
      if (!embed) return;
      const node = n.video.create({ id: newId(), source: { embed } }, n.caption.create());
      put(node);
      void fetchVideoPoster(node.attrs.id as string, embed);
      return;
    }
    // A link card: read the page first (the button shows it), then put the card in one step.
    setLinkBusy("card");
    setLinkError(null);
    try {
      const p = await api<{ url: string; title?: string | null; description?: string | null; siteName?: string | null; image?: { id: string; width: number; height: number } | null; fetchedAt?: string }>(
        "/api/link-previews", { method: "POST", json: { url: l.href } });
      put(n.link_card.create({
        id: newId(), url: safeHref(p.url) ?? l.href, title: p.title ?? null, description: p.description ?? null, siteName: p.siteName ?? null,
        image: p.image ?? null, fetchedAt: p.fetchedAt ?? null,
      }));
    } catch (err) {
      setLinkError(errorText(err, m.common.requestFailed)[0]);
    } finally {
      setLinkBusy(null);
    }
  }
  const turnKinds = TURN_KINDS.filter(kindAllowed);
  const curKind = cur ? kindOf(cur.block) : null;
  const info = state ? docInfo(state) : null;
  const siteCounts = useMemo(() => {
    const out = new Map<string, number>();
    if (state) for (const [id, l] of citeSites(state.doc)) out.set(id, l.length);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.doc]);
  const disabledMarks = !tstate || tstate.selection.$from.parent.type === n.code_text || (tstate.selection instanceof NodeSelection);

  const toolButton = (key: string, label: string, icon: Parameters<typeof Icon>[0]["icon"], onClick: () => void, opts: { active?: boolean; disabled?: boolean } = {}) => (
    <button key={key} type="button" data-tool={key} className={`ed-tool${opts.active ? " active" : ""}`} aria-label={label} title={label}
      aria-pressed={opts.active === undefined ? undefined : opts.active} disabled={opts.disabled}
      onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      <Icon icon={icon} fixedWidth />
    </button>
  );

  const pick = (kind: UploadKind) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    const { target: tg } = pickTarget.current;
    void uploadFiles(files, kind, tg);
  };

  const flaggedIds = flagged ?? new Map<string, string>();

  return (
    <InlineHostContext.Provider value={inlineHost}>
      <BlockHostContext.Provider value={host}>
        {/* Enter in the editor's own fields never submits the composer around it. */}
        <div className={`ed${dragging ? " ed-dragging" : ""}${variant === "guestbook" ? " ed-guestbook" : variant === "comment" ? " ed-comment" : ""}`}
          onFocus={() => setFocused(true)}
          onBlur={(e) => {
            // Its toolbar, popovers and dialogs keep it "in the editor".
            const to = e.relatedTarget as Element | null;
            if (to && (e.currentTarget.contains(to) || to.closest(".confirm-dialog"))) return;
            setFocused(false);
          }}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") e.preventDefault(); }}>
          <div className="ed-toolbar ed-keep-focus" role="toolbar" aria-label={t.toolbar.label}>
            {turnKinds.length > 1 && <>
            <Select<string> className="ed-kind" variant="plain" label={t.toolbar.blockType}
              value={curKind ?? "other"}
              options={[...turnKinds.map((k) => ({ value: k, label: t.kinds[k] })), ...(curKind ? [] : [{ value: "other", label: cur ? t.kinds[kindName(cur.block)] : t.kinds.paragraph, disabled: true }])]}
              onChange={(k) => { const v = viewRef.current; const l = v && currentBlock(v.state); if (v && l) { turnInto(v.state, (tr) => v.dispatch(tr), l, k as TurnKind); v.focus(); } }} />
            <span className="ed-tool-sep" />
            </>}
            {f.has("bold") && toolButton("b", t.toolbar.bold, faBold, mark(schema.marks.b), { active: !!tstate && markActive(tstate, schema.marks.b), disabled: disabledMarks })}
            {f.has("italic") && toolButton("i", t.toolbar.italic, faItalic, mark(schema.marks.i), { active: !!tstate && markActive(tstate, schema.marks.i), disabled: disabledMarks })}
            {f.has("underline") && toolButton("u", t.toolbar.underline, faUnderline, mark(schema.marks.u), { active: !!tstate && markActive(tstate, schema.marks.u), disabled: disabledMarks })}
            {f.has("strike") && toolButton("s", t.toolbar.strike, faStrikethrough, mark(schema.marks.s), { active: !!tstate && markActive(tstate, schema.marks.s), disabled: disabledMarks })}
            {f.has("inlineCode") && toolButton("code", t.toolbar.code, faCode, mark(schema.marks.code), { active: !!tstate && markActive(tstate, schema.marks.code), disabled: disabledMarks })}
            {f.has("link") && toolButton("link", t.toolbar.link, faLink, () => { const v = target(); if (v) openLink(v); }, { active: !!tstate && markActive(tstate, schema.marks.link), disabled: disabledMarks })}
            {f.has("cite") && toolButton("cite", t.toolbar.cite, faBook, () => { const v = target(); if (v) openCite(v); }, { disabled: disabledMarks })}
            {f.has("note") && toolButton("note", t.toolbar.note, faCommentDots, () => { const v = target(); if (v) openNote(v); }, {
              active: !!tstate && markActive(tstate, schema.marks.note),
              // A note goes on selected text, or is edited where the caret is in one.
              disabled: disabledMarks || !tstate || (tstate.selection.empty && noteAt(tstate) === null),
            })}
            {anyInline(f) && <span className="ed-tool-sep" />}
            {kindAllowed("image") && toolButton("image", t.kinds.image, faImage, () => runInsert("image"))}
            {kindAllowed("video") && toolButton("video", t.kinds.video, faVideo, () => runInsert("video"))}
            {kindAllowed("file") && toolButton("file", t.kinds.file, faPaperclip, () => runInsert("file"))}
            {kindAllowed("table") && toolButton("table", t.kinds.table, faTable, () => runInsert("table"))}
            {kindAllowed("code") && toolButton("codeblock", t.kinds.code, faSquareCode, () => runInsert("code"))}
            {kindAllowed("math") && toolButton("math", t.kinds.math, faSquareRootVariable, () => runInsert("math"))}
            {insertMenuItems().length > TOOLBAR_KINDS.filter(kindAllowed).length + 1 && (
            <button type="button" className="ed-tool" aria-label={t.toolbar.insert} title={t.toolbar.insert} aria-haspopup="menu"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => setPopover({ kind: "insert", anchor: anchorAt(e.currentTarget.getBoundingClientRect()) })}>
              <Icon icon={faPlus} fixedWidth />
            </button>
            )}
            <span className="ed-tool-spacer" />
            {busy > 0 && <span className="ed-busy" aria-live="polite"><span className="ed-upload-spinner" /></span>}
            {toolButton("undo", t.toolbar.undo, faRotateLeft, () => host.undo(), { disabled: !state || undoDepth(state) === 0 })}
            {toolButton("redo", t.toolbar.redo, faRotateRight, () => host.redo(), { disabled: !state || redoDepth(state) === 0 })}
          </div>

          <div ref={frame} className="ed-frame" onMouseMove={onMouseMove} onMouseLeave={() => !dragging && setHover(null)}>
            <div ref={mount} className="ed-mount" />
            {link && (
              <LinkBar ref={linkBar} anchor={link.anchor} href={link.href} busy={linkBusy} error={linkError}
                canVideo={!!parseVideoUrl(link.href) && f.has("video")} canCode={isGitFileUrl(link.href) && f.has("embed")} canCard={f.has("linkCard")}
                onAction={(a) => void linkAction(a)}
                onEdit={() => openLink(link.view)}
                onRemove={() => { const lv = link.view; lv.dispatch(lv.state.tr.removeMark(link.range.from, link.range.to, schema.marks.link)); lv.focus(); }}
                onBack={() => link.view.focus()}
                onClose={() => { setLinkHidden(true); link.view.focus(); }} />
            )}
            <BlockViews store={store} />

            {chrome && chromeLoc && !dragging && (
              <div className="ed-chrome" aria-hidden={false}>
                <button type="button" className="ed-handle" aria-label={t.menu.handle} title={t.menu.handle} aria-haspopup="menu"
                  style={{ left: chrome.left - 28, top: chrome.top + 5 }}
                  onPointerDown={(e) => startDrag(e, chromeLoc)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openBlockMenu(chrome.id, e.currentTarget); } }}>
                  <Icon icon={faGripVertical} />
                </button>
                <button type="button" className="ed-add ed-add-below" aria-label={t.menu.insertBelow} title={t.menu.insertBelow}
                  style={{ left: chrome.left - 54, top: chrome.top + 7 }}
                  onClick={(e) => {
                    const v = viewRef.current!;
                    const g = groupsOf(rowShapes(v.state.doc)).find((x) => chromeLoc.rowIndex >= x.start && chromeLoc.rowIndex < x.end)!;
                    setPopover({ kind: "insert", anchor: anchorAt(e.currentTarget.getBoundingClientRect()), target: { kind: "row", index: g.end } });
                  }}>
                  <Icon icon={faPlus} />
                </button>
                {columns && state && canBeside(state, chromeLoc) && (
                  <button type="button" className="ed-add ed-add-beside" aria-label={t.menu.insertBeside} title={t.menu.insertBeside}
                    style={{ left: chrome.left + chrome.width + 6, top: chrome.top + 7 }}
                    onClick={(e) => setPopover({ kind: "insert", anchor: anchorAt(e.currentTarget.getBoundingClientRect()), target: { kind: "beside", row: chromeLoc.rowIndex, index: chromeLoc.blockIndex + 1 } })}>
                    <Icon icon={faPlus} />
                  </button>
                )}
                {columns && state && (spanOf(chromeLoc) > 1 || spanChange(state, chromeLoc, spanOf(chromeLoc) + 1)) && (
                  <button type="button" className="ed-span-handle" aria-label={t.menu.extendDown} title={t.menu.extendDown}
                    style={{ left: chrome.left + chrome.width / 2 - 12, top: chrome.top + chrome.height - 6 }}
                    onPointerDown={(e) => startSpan(e, chromeLoc)}>
                    <Icon icon={faUpDown} />
                  </button>
                )}
              </div>
            )}
            {drop && <div className={`ed-drop${drop.vertical ? " vertical" : ""}`} style={{ left: drop.left, top: drop.top, width: drop.vertical ? 3 : drop.width, height: drop.vertical ? drop.height : 3 }} />}

            {[...flaggedIds].map(([id, msg]) => <FlagNote key={id} id={id} message={msg} mount={mount} frame={frame} version={state} />)}

            {slashOpen && slash && slashItems.length > 0 && (
              <SlashMenu items={slashItems} active={Math.min(slashIndex, slashItems.length - 1)} label={t.toolbar.insert}
                anchor={caretAnchor(viewRef.current!)} labelOf={kindLabel}
                onPick={(k) => runSlash(k)} onHover={setSlashIndex} />
            )}

            {popover?.kind === "block" && (
              <Menu label={t.menu.handle} anchor={popover.anchor} items={blockMenuItems(popover.id)} onClose={() => setPopover(null)} />
            )}
            {popover?.kind === "insert" && (
              <Menu label={t.toolbar.insert} anchor={popover.anchor} items={insertMenuItems(popover.target)} onClose={() => setPopover(null)} className="ed-insert-menu" />
            )}
            {popover?.kind === "link" && (
              <LinkPopover anchor={popover.anchor} initial={linkAt(popover.view) ?? ""}
                onClose={() => { setPopover(null); popover.view.focus(); }}
                onRemove={linkAt(popover.view) ? () => { applyLink(popover.view, null); setPopover(null); } : undefined}
                onApply={(href) => { applyLink(popover.view, href); setPopover(null); }} />
            )}
            {popover?.kind === "note" && (
              <NotePopover anchor={popover.anchor} initial={noteAt(popover.view.state) ?? ""}
                onClose={() => { setPopover(null); popover.view.focus(); }}
                onRemove={noteAt(popover.view.state) !== null ? () => { applyNote(popover.view, null); setPopover(null); } : undefined}
                onApply={(text) => { applyNote(popover.view, text); setPopover(null); }} />
            )}
            {popover?.kind === "ref" && state && refsOf(state).some((r) => r.id === popover.refId) && (
              <RefPopover anchor={popover.anchor} value={refsOf(state).find((r) => r.id === popover.refId)!} number={info!.refs.get(popover.refId)}
                onChange={(patch) => changeRef(popover.refId, patch)}
                onRemoveCitation={() => { setPopover(null); removeCitation(popover.view, popover.pos, popover.refId); }}
                onClose={() => { setPopover(null); popover.view.focus(); }} />
            )}
            {popover?.kind === "cite" && state && (
              <CitePopover anchor={popover.anchor} refs={refsOf(state)} numbers={info!.refs}
                onClose={() => { setPopover(null); popover.view.focus(); }}
                onCite={(ref, isNew) => { setPopover(null); cite(popover.view, ref, isNew); }} />
            )}
            {popover?.kind === "video" && (
              <VideoInsert anchor={popover.anchor} canPlay={pageEmbeds.youtube} isAdmin={isAdmin}
                onClose={() => setPopover(null)}
                onEmbed={(e, preview) => { setPopover(null); insertEmbed(e, popover.target, true, preview); viewRef.current?.focus(); }}
                onUpload={() => { pickTarget.current = { kind: "video", target: popover.target }; setPopover(null); pickers.video.current?.click(); }} />
            )}
            {popover?.kind === "linkcard" && (
              <UrlPopover anchor={popover.anchor} placeholder={t.link.url} submitLabel={t.link.add}
                validate={(u) => singleUrl(u) !== null}
                onClose={() => setPopover(null)}
                onSubmit={(u) => { setPopover(null); insertLinkCard(singleUrl(u)!, popover.target); viewRef.current?.focus(); }} />
            )}
            {popover?.kind === "embed" && (
              <UrlPopover key={popover.initial ?? ""} anchor={popover.anchor} placeholder={t.embed.url} submitLabel={t.embed.fetch} initial={popover.initial}
                error={popover.error}
                validate={(u) => singleUrl(u) !== null}
                onClose={() => setPopover(null)}
                onSubmit={(u) => { setPopover({ ...popover, error: null }); void embedFromUrl(singleUrl(u)!, popover.target, popover.replace); }}
                extra={popover.replace ? undefined : (
                  <button type="button" className="secondary" onClick={() => { pickTarget.current = { kind: "code", target: popover.target }; setPopover(null); pickers.code.current?.click(); }}>
                    <Icon icon={faPaperclip} /> {t.embed.upload}
                  </button>
                )} />
            )}
            {picker && (
              <CodeEmbedPicker code={picker.code} language={picker.language} title={picker.title} initial={picker.initial}
                submitLabel={picker.submitLabel} onPick={picker.onPick} onClose={() => setPicker(null)} />
            )}
            {popover?.kind === "tablesize" && (
              <TableSizePicker anchor={popover.anchor} onClose={() => { setPopover(null); viewRef.current?.focus(); }}
                onPick={(rows, cols) => {
                  setPopover(null);
                  const v = viewRef.current;
                  if (!v) return;
                  const id = newId();
                  insertBlock(v.state, (tr) => v.dispatch(tr), n.table.create({ id, table: newTable(rows, cols) }, n.caption.create()), popover.target);
                  setTimeout(() => focusers.get(id)?.("start"), 0);
                }} />
            )}
            {popover?.kind === "lorem" && (
              <LoremPopover anchor={popover.anchor} defaultLang={lang === "ja" || lang === "en" || lang === "zh" ? lang : "ko"}
                onClose={() => setPopover(null)}
                onInsert={(blocks) => { setPopover(null); insertBlocks(blocksToNodes(blocks)); }} />
            )}
          </div>

          {errors.length > 0 && (
            <ul className="error ed-errors">
              {errors.map((msg, i) => <li key={i}>{msg} <button type="button" className="icon-button" aria-label={m.common.close} onClick={() => setErrors(errors.filter((_, j) => j !== i))}>×</button></li>)}
            </ul>
          )}

          {state && (
            <RefList refs={refsOf(state)} numbers={info!.refs} sites={siteCounts} onJump={jumpTo} />
          )}

          <input ref={pickers.image} type="file" accept={IMAGE_ACCEPT} multiple hidden className="ed-pick-image" onChange={pick("image")} />
          <input ref={pickers.video} type="file" accept={VIDEO_ACCEPT} hidden className="ed-pick-video" onChange={pick("video")} />
          <input ref={pickers.file} type="file" multiple hidden className="ed-pick-file" onChange={pick("file")} />
          <input ref={pickers.code} type="file" hidden className="ed-pick-code" onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            const { target: tg, replace } = pickTarget.current;
            if (f) void embedFromFile(f, tg, replace);
          }} />
        </div>
      </BlockHostContext.Provider>
    </InlineHostContext.Provider>
  );
}

// ---- small pieces -------------------------------------------------------------------------------------------

const faSquareCode = faCode;

function kindName(block: PMNode): AnyKind {
  switch (block.type.name) {
    case "image": return "image";
    case "video": return "video";
    case "file": case "upload": return "file";
    case "table": return "table";
    case "math": return "math";
    case "link_card": return "link";
    case "divider": return "divider";
    case "code_block": return "code";
    default: return "paragraph";
  }
}

const rowShapes = (doc: PMNode) => { const out: { n: number; spans: number[] | null; widths: number[] | null }[] = []; doc.forEach((r) => out.push({ n: r.childCount, spans: r.attrs.spans, widths: r.attrs.widths })); return out; };

function blockAt(doc: PMNode, pos: number): BlockLoc | null {
  const $p = doc.resolve(pos);
  if ($p.depth < 1) return null;
  const rowIndex = $p.index(0);
  const row = doc.child(rowIndex);
  const blockIndex = $p.depth >= 2 ? $p.index(1) : Math.min($p.index(1), row.childCount - 1);
  let rowPos = 0;
  for (let i = 0; i < rowIndex; i++) rowPos += doc.child(i).nodeSize;
  let blockPos = rowPos + 1;
  for (let i = 0; i < blockIndex; i++) blockPos += row.child(i).nodeSize;
  return { rowIndex, rowPos, row, blockIndex, blockPos, block: row.child(blockIndex) };
}

function canBeside(state: EditorState, loc: BlockLoc): boolean {
  const rows: PMNode[] = [];
  state.doc.forEach((r) => rows.push(r));
  if (loc.row.childCount >= 3) return false;
  const copy = [...rows];
  const blocks: PMNode[] = [];
  loc.row.forEach((b) => blocks.push(b));
  blocks.splice(loc.blockIndex + 1, 0, n.paragraph.create({ id: "probe" }));
  const spans = loc.row.attrs.spans as number[] | null;
  copy[loc.rowIndex] = n.row.create({ ...loc.row.attrs, spans: spans ? [...spans.slice(0, loc.blockIndex + 1), 1, ...spans.slice(loc.blockIndex + 1)] : null }, blocks);
  return layoutValid(copy);
}

const toggle = (type: MarkType) => (state: EditorState, dispatch: (tr: Transaction) => void) => {
  const { from, to, empty } = state.selection;
  if (empty) {
    const has = type.isInSet(state.storedMarks ?? state.selection.$from.marks());
    dispatch(has ? state.tr.removeStoredMark(type) : state.tr.addStoredMark(type.create()));
    return;
  }
  dispatch(state.doc.rangeHasMark(from, to, type) ? state.tr.removeMark(from, to, type) : state.tr.addMark(from, to, type.create()));
};

/** The link at the selection (its href). */
function linkAt(v: EditorView): string | null {
  const { $from, from, to, empty } = v.state.selection;
  const type = schema.marks.link;
  if (empty) return (type.isInSet($from.marks()) ?? type.isInSet($from.nodeAfter?.marks ?? []))?.attrs.href ?? null;
  let href: string | null = null;
  v.state.doc.nodesBetween(from, to, (node) => { const mk = type.isInSet(node.marks); if (mk) href = mk.attrs.href as string; });
  return href;
}

/** The extent of the link mark around a position. */
function linkRange(state: EditorState, pos: number): { from: number; to: number } | null {
  const $pos = state.doc.resolve(pos);
  const parent = $pos.parent;
  const type = schema.marks.link;
  let start = -1, end = -1, offset = 0, href: string | null = null;
  parent.forEach((child, off) => {
    const mk = type.isInSet(child.marks);
    const inside = $pos.parentOffset >= off && $pos.parentOffset <= off + child.nodeSize;
    if (mk && inside && start < 0) { start = off; end = off + child.nodeSize; href = mk.attrs.href as string; }
    else if (mk && start >= 0 && off === end && mk.attrs.href === href) end = off + child.nodeSize;
    offset = off;
  });
  void offset;
  if (start < 0) return null;
  const base = $pos.start();
  return { from: base + start, to: base + end };
}

function applyLink(v: EditorView, href: string | null) {
  const state = v.state;
  const type = schema.marks.link;
  let { from, to } = state.selection;
  if (state.selection.empty) {
    const r = linkRange(state, from);
    if (r) ({ from, to } = r);
    else if (href) {
      v.dispatch(state.tr.insert(from, schema.text(href, [type.create({ href })])));
      v.focus();
      return;
    }
  }
  const tr = state.tr.removeMark(from, to, type);
  if (href) tr.addMark(from, to, type.create({ href }));
  v.dispatch(tr);
  v.focus();
}

/** The side note at the selection (its text): around the caret, or on any of the selected text. */
function noteAt(state: EditorState): string | null {
  const { $from, from, to, empty } = state.selection;
  const type = schema.marks.note;
  if (empty) return (type.isInSet($from.marks()) ?? type.isInSet($from.nodeAfter?.marks ?? []))?.attrs.text ?? null;
  let text: string | null = null;
  state.doc.nodesBetween(from, to, (node) => { const mk = type.isInSet(node.marks); if (mk && text === null) text = mk.attrs.text as string; });
  return text;
}

/** The extent of the side note around a position (neighbouring text with the same note). */
function noteRange(state: EditorState, pos: number): { from: number; to: number } | null {
  const $pos = state.doc.resolve(pos);
  const type = schema.marks.note;
  const at = type.isInSet($pos.marks()) ?? type.isInSet($pos.nodeAfter?.marks ?? []);
  if (!at) return null;
  const text = at.attrs.text as string;
  const spans: { from: number; to: number }[] = [];
  $pos.parent.forEach((child, off) => {
    const mk = type.isInSet(child.marks);
    if (!mk || mk.attrs.text !== text) return;
    const last = spans[spans.length - 1];
    if (last && last.to === off) last.to = off + child.nodeSize;
    else spans.push({ from: off, to: off + child.nodeSize });
  });
  const hit = spans.find((r) => $pos.parentOffset >= r.from && $pos.parentOffset <= r.to);
  if (!hit) return null;
  const base = $pos.start();
  return { from: base + hit.from, to: base + hit.to };
}

/** Puts a side note on the selection (or the note at the caret), or takes it off (null). */
function applyNote(v: EditorView, text: string | null) {
  const state = v.state;
  const type = schema.marks.note;
  let { from, to } = state.selection;
  if (state.selection.empty) {
    const r = noteRange(state, from);
    if (!r) { v.focus(); return; }
    ({ from, to } = r);
  }
  const tr = state.tr.removeMark(from, to, type);
  if (text) tr.addMark(from, to, type.create({ text }));
  v.dispatch(tr);
  v.focus();
}

/** Generated blocks (placeholder text) as editor nodes. */
function blocksToNodes(blocks: Block[]): PMNode[] {
  const doc = docToNode({ v: 1, rows: blocks.map((b) => ({ id: newId(), blocks: [b] })), refs: [] });
  const out: PMNode[] = [];
  doc.forEach((row) => row.forEach((b) => out.push(b)));
  return out;
}

function SlashMenu({ items, active, anchor, labelOf, onPick, onHover, label }: {
  items: readonly SlashKey[];
  active: number;
  anchor: Anchor;
  labelOf: (k: SlashKey) => string;
  onPick: (k: SlashKey) => void;
  onHover: (i: number) => void;
  label: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { root.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" }); }, [active]);
  return (
    <div ref={root} className="ed-menu ed-slash" role="listbox" aria-label={label} style={{ left: anchor.left, top: anchor.top }}>
      {items.map((k, i) => (
        <div key={k} role="option" aria-selected={i === active} data-key={k} className={`ed-menu-item${i === active ? " active" : ""}`}
          onMouseDown={(e) => e.preventDefault()} onPointerEnter={() => onHover(i)} onClick={() => onPick(k)}>
          {isPluginKey(k) ? <Icon icon={faPuzzlePiece} fixedWidth /> : ICONS[k] ? <Icon icon={ICONS[k]!} fixedWidth /> : <span className="ed-menu-noicon" />}
          <span>{labelOf(k)}</span>
        </div>
      ))}
    </div>
  );
}

/** A server's complaint about a block, shown under it. */
function FlagNote({ id, message, mount, frame, version }: { id: string; message: string; mount: React.RefObject<HTMLDivElement | null>; frame: React.RefObject<HTMLDivElement | null>; version: unknown }) {
  const note = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const p = note.current;
    const el = mount.current?.querySelector<HTMLElement>(`.ed-row > [data-block="${CSS.escape(id)}"]`);
    const f = frame.current?.getBoundingClientRect();
    if (!p) return;
    if (!el || !f) { p.hidden = true; return; }
    el.classList.add("ed-flagged");
    const r = el.getBoundingClientRect();
    Object.assign(p.style, { left: `${r.left - f.left}px`, top: `${r.bottom - f.top + 2}px`, width: `${r.width}px` });
    p.hidden = false;
    return () => el.classList.remove("ed-flagged");
  }, [id, mount, frame, version]);
  return <p ref={note} className="error ed-flag-note" hidden>{message}</p>;
}
