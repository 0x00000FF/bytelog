/**
 * The post document (body format "doc", version 1): the contract between the editor, the renderer,
 * the API and the translator. A post is a list of rows; a row holds one to three blocks side by
 * side. Text lives in inline runs; citations are markers in the text that point into `refs`.
 *
 * Plain posts send this as JSON in `body`; protected posts put it inside the encrypted payload, so
 * file keys (FileRef.key/iv) only ever exist there. Comments stay plain text.
 */

export const DOC_VERSION = 1 as const;

export interface Doc {
  v: typeof DOC_VERSION;
  rows: Row[];
  /** Every source the post cites. Numbered by first citation in reading order; uncited ones follow. */
  refs: Ref[];
  /**
   * The image or video block (id) chosen as the post's thumbnail (lists, cards, Open Graph). Left
   * out: the first image in reading order, or with no images the first video that has a poster.
   * See `thumbnailBlock`.
   */
  thumbnail?: string;
}

/**
 * A row of 1 to MAX_BLOCKS_PER_ROW blocks side by side. A block can also run down over the next
 * rows (`spans`): those rows then only fill the columns left free beside it, left to right. Rows
 * tied together that way form one grid (see `layoutGroups`):
 *
 *   row A: [image, span 2] [para 1]        ┌───────┬────────┐
 *   row B: [para 2]                        │ image │ para 1 │
 *                                          │       ├────────┤
 *                                          │       │ para 2 │
 *                                          └───────┴────────┘
 */
export interface Row {
  /** Stable random id (for drag and drop, React keys, deep links). */
  id: string;
  /** 1 to MAX_BLOCKS_PER_ROW blocks, left to right (in a covered row: the free columns, left to right). */
  blocks: Block[];
  /** Column widths as fractions (sum 1), one per block. Only on the first row of a group; equal when left out. */
  widths?: number[];
  /** Rows each block occupies (1 = just this row), one per block. Only on the first row of a group. */
  spans?: number[];
}

// ---- inline ------------------------------------------------------------------------------------

/** A run of text with its marks. `href` only http(s) or mailto. */
export interface TextRun {
  t: string;
  b?: true;
  i?: true;
  u?: true;
  s?: true;
  code?: true;
  href?: string;
  /** A side note on the text (one line, shown on hover or tap); neighbouring runs with the same note are one span. */
  note?: string;
}

/** The longest side note (characters). */
export const MAX_NOTE_LENGTH = 1000;

/** A side note as stored: one line, trimmed, at most MAX_NOTE_LENGTH; null when nothing is left. */
export function cleanNote(raw: string): string | null {
  const t = raw.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").replace(/\s+/g, " ").trim();
  return t && [...t].length <= MAX_NOTE_LENGTH ? t : null;
}
/** A citation: rendered as a superscript number that links to the reference list. */
export interface RefMark {
  ref: string;
}
/** A line break inside a block (Enter). Ctrl+Enter starts a new block instead. */
export interface LineBreak {
  br: true;
}
export type Inline = TextRun | RefMark | LineBreak;

export const isRefMark = (x: Inline): x is RefMark => "ref" in x;
export const isBreak = (x: Inline): x is LineBreak => "br" in x;
export const isText = (x: Inline): x is TextRun => "t" in x;

// ---- files ---------------------------------------------------------------------------------------

/** An uploaded file. `key`/`iv` (base64, AES-256-GCM) are present only inside protected payloads. */
export interface FileRef {
  id: string;
  name: string;
  type: string;
  size: number;
  /** SHA-256 of the original (unencrypted) file, lowercase hex, computed in the browser at upload. Shown on file blocks. */
  sha256: string;
  key?: string;
  iv?: string;
}

/** What an archive holds, read in the browser at upload time (never decompressed on the server). */
export interface ArchiveListing {
  format: "zip" | "tar" | "tar.gz";
  entries: { path: string; size: number; dir?: true }[];
  /** More entries than MAX_ARCHIVE_ENTRIES: the list stops there. */
  truncated?: true;
  totalEntries: number;
  /** Uncompressed bytes of all entries. */
  totalSize: number;
}

// ---- blocks --------------------------------------------------------------------------------------

interface BlockBase {
  /** Stable random id (drag and drop, citations' back links, highlighting). */
  id: string;
}
export interface ParagraphBlock extends BlockBase { type: "paragraph"; text: Inline[] }
export interface HeadingBlock extends BlockBase { type: "heading"; level: 2 | 3 | 4; text: Inline[] }
export interface ListBlock extends BlockBase { type: "list"; ordered: boolean; items: Inline[][] }
export interface QuoteBlock extends BlockBase { type: "quote"; text: Inline[] }
export interface DividerBlock extends BlockBase { type: "divider" }
// ---- tables ----------------------------------------------------------------------------------------

/**
 * Colours for shading and borders: a named shade that has its own light and dark tone (follows the
 * site's theme), or a fixed "#rrggbb".
 */
export type Shade = "gray" | "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple" | "pink" | `#${string}`;
export const SHADES = ["gray", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"] as const;

export interface CellBorder {
  style: "solid" | "dashed" | "dotted" | "double" | "none";
  /** px */
  width: 1 | 2 | 3;
  color?: Shade;
}

/** How a number (typed or computed) is shown. */
export interface NumberFormat {
  kind: "number" | "percent" | "currency";
  /** digits after the point; the value's own when left out */
  decimals?: number;
  /** ISO 4217, for kind "currency" */
  currency?: string;
  /** thousands separators (default true) */
  grouping?: boolean;
}

export interface TableCell {
  /** What the cell shows (for a formula cell: ignored, the result is shown). */
  text: Inline[];
  /** "=SUM(B2:B5)" style; see lib/doc/formula.ts. Evaluated in the editor and on the page. */
  formula?: string;
  format?: NumberFormat;
  /** Rows / columns this cell covers from its top-left position (default 1). */
  rowSpan?: number;
  colSpan?: number;
  /** A header cell (<th>), on top of the table's headerRows / headerCols. */
  header?: boolean;
  bg?: Shade;
  /** Text colour */
  color?: Shade;
  align?: "left" | "center" | "right";
  vAlign?: "top" | "middle" | "bottom";
  borders?: { top?: CellBorder; right?: CellBorder; bottom?: CellBorder; left?: CellBorder };
}

/**
 * cells[row][column] on the full grid: every row has `columns` entries; a position covered by
 * another cell's rowSpan/colSpan is null. Cell addresses for formulas are A1-style on this grid
 * (column letters, 1-based rows); a merged cell is addressed by its top-left position.
 */
export interface TableBlock extends BlockBase {
  type: "table";
  cells: (TableCell | null)[][];
  /** Leading rows / columns rendered as headers (<thead> / row headers). */
  headerRows?: number;
  headerCols?: number;
  /** Column widths as fractions (sum 1); auto when left out. */
  colWidths?: number[];
  /** Table-wide look; per-cell settings win. */
  style?: {
    /** Alternate row shading */
    striped?: boolean;
    /** Shading of header cells */
    headerBg?: Shade;
    /** Default border for every cell edge */
    border?: CellBorder;
    /** The outer frame */
    frame?: CellBorder;
    /** Narrow padding */
    compact?: boolean;
  };
  caption?: Inline[];
}
/**
 * A few EXIF fields, read in the browser before upload and shown under the image. Location (GPS)
 * is never kept here, and the uploaded file has its GPS data removed.
 */
export interface ImageExif {
  make?: string;
  model?: string;
  lens?: string;
  /** mm */
  focalLength?: number;
  /** f-number, e.g. 2.8 */
  fNumber?: number;
  /** seconds, e.g. 0.004 */
  exposureTime?: number;
  iso?: number;
  /** ISO 8601 local date-time as recorded by the camera (no zone) */
  takenAt?: string;
}
export interface ImageBlock extends BlockBase {
  type: "image"; file: FileRef; alt: string; caption?: Inline[]; width?: number; height?: number; exif?: ImageExif;
  /**
   * How wide it is shown: a whole percentage of its column (MIN_IMAGE_SIZE to MAX_IMAGE_SIZE),
   * centred. Left out: its own size, no wider than the column.
   */
  size?: number;
}
export const MIN_IMAGE_SIZE = 10;
export const MAX_IMAGE_SIZE = 100;
/** A size as saved: a whole percentage in range, or undefined (its own size). */
export function cleanImageSize(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= MIN_IMAGE_SIZE && raw <= MAX_IMAGE_SIZE ? raw : undefined;
}
export type VideoSource =
  | { file: FileRef }
  | { embed: { provider: "youtube" | "vimeo"; id: string } };
/**
 * A video's still image for lists and the player. Uploaded videos: a frame captured in the browser
 * at upload, uploaded as an image (`file`). Embeds: the provider's thumbnail, downloaded once by
 * the server and served from this site (`preview`, GET /api/link-previews/{id}/image).
 */
export interface VideoPoster {
  file?: FileRef;
  preview?: { id: string; width: number; height: number };
}
export interface VideoBlock extends BlockBase { type: "video"; source: VideoSource; caption?: Inline[]; poster?: VideoPoster }
/** Where embedded code came from. Git sources are pinned to a commit, so the post never changes under it. */
export type CodeSource =
  | {
      kind: "git";
      provider: "github" | "gitlab" | "gitea" | "other";
      /** e.g. "github.com" */
      host: string;
      /** "owner/name" (GitLab: the full project path) */
      repo: string;
      /** file path in the repository */
      path: string;
      /** full commit id the code was read at */
      commit: string;
      /** the branch or tag the author pasted, if any (shown, not used to fetch) */
      ref?: string;
      /** permalink to the file at that commit (with the line range) */
      url: string;
    }
  | { kind: "file"; file: FileRef };

/**
 * `language` is a highlight.js language name ("plaintext" for none). For embedded code, `code` holds
 * only the embedded lines, `lines` says which (1-based, inclusive) so numbering starts there, and
 * `source` where it came from; `filename` is the file's name (or path) shown in the bar.
 */
export interface CodeBlock extends BlockBase {
  type: "code";
  language: string;
  code: string;
  filename?: string;
  caption?: Inline[];
  lines?: { start: number; end: number };
  source?: CodeSource;
}
export interface FileBlock extends BlockBase { type: "file"; file: FileRef; archive?: ArchiveListing }
/**
 * A display equation in LaTeX (KaTeX's supported subset), rendered to HTML + MathML on the server
 * for public posts. `numbered` equations get "(n)" at the right, counted in reading order.
 */
export interface MathBlock extends BlockBase { type: "math"; tex: string; numbered?: boolean }
/**
 * A link card: a URL's Open Graph data, read by the server when the author added it. The page's
 * own image is never loaded from its site: the server downloads it once, makes a thumbnail and
 * serves that from this site (`image.id`, GET /api/link-previews/{id}/image) — the CSP allows no
 * outside images, and readers' browsers never contact the linked site until they click.
 */
export interface LinkBlock extends BlockBase {
  type: "link";
  /** http(s) */
  url: string;
  title?: string;
  description?: string;
  siteName?: string;
  image?: { id: string; width: number; height: number };
  /** ISO time the server read the page */
  fetchedAt?: string;
}

/**
 * A block an editor plugin draws (an admin's package, see lib/plugins): its data is the plugin's
 * own, checked by the plugin's JSON Schema on the server. `fallback` is its text, shown wherever the
 * plugin is not running (switched off, removed, feeds, search, no script) and used as its text.
 */
export interface PluginBlock extends BlockBase {
  type: "plugin";
  plugin: string;
  block: string;
  /** Version of the plugin's data format. */
  v: number;
  data: Record<string, unknown>;
  fallback: string;
  /**
   * Set by the server when the data doesn't fit the plugin's current schema (or block): the data is
   * kept for the author but never handed to the plugin's code; its text shows instead.
   */
  stale?: boolean;
}

export type Block =
  | ParagraphBlock | HeadingBlock | ListBlock | QuoteBlock | DividerBlock
  | TableBlock | ImageBlock | VideoBlock | CodeBlock | FileBlock | LinkBlock | MathBlock | PluginBlock;
export type BlockType = Block["type"];

/**
 * A source cited in the text, of one of three kinds (`kind` left out: a web page, which is also
 * what a bare title, URL and note are):
 *   web:         authors, title, url
 *   publication: authors, date (YYYY, YYYY-MM or YYYY-MM-DD), title, publisher, volume, issue,
 *                pages (pageStart–pageEnd), and a DOI or a URL
 *   entry:       a post of this site (entryId), shown under `title`
 * Any kind may carry a note. Fields of another kind are dropped.
 */
export interface Ref {
  id: string;
  kind?: "publication" | "entry";
  title?: string;
  /** http(s) only */
  url?: string;
  note?: string;
  authors?: string;
  date?: string;
  publisher?: string;
  volume?: string;
  issue?: string;
  pageStart?: string;
  pageEnd?: string;
  /** "10.1000/xyz" */
  doi?: string;
  /** A post's public id (12 letters and digits). */
  entryId?: string;
}
export type RefKind = "web" | "publication" | "entry";
export const REF_KINDS: RefKind[] = ["web", "publication", "entry"];
export const refKind = (r: Ref): RefKind => r.kind ?? "web";
type RefField = Exclude<keyof Ref, "id" | "kind">;
/** The fields each kind keeps, in the order they are written and cited. */
export const REF_FIELDS: Record<RefKind, RefField[]> = {
  web: ["authors", "title", "url", "note"],
  publication: ["authors", "date", "title", "publisher", "volume", "issue", "pageStart", "pageEnd", "doi", "url", "note"],
  entry: ["entryId", "title", "note"],
};
/** Longest value of each field, in characters (the API enforces the same). */
export const REF_LIMITS: Record<RefField, number> = {
  title: 500, url: 2048, note: 2000, authors: 500, date: 10, publisher: 200,
  volume: 20, issue: 20, pageStart: 20, pageEnd: 20, doi: 200, entryId: 12,
};
const ENTRY_ID = /^[A-Za-z0-9]{12}$/;
const REF_DATE = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/;
const DOI = /^10\.\d{4,9}\/\S+$/;

/** "10.1000/xyz", "doi:10.1000/xyz" or a doi.org address → "10.1000/xyz"; anything else null. */
export function parseDoi(raw: string): string | null {
  const t = raw.trim().replace(/^(doi:|https?:\/\/(dx\.)?doi\.org\/)/i, "").trim();
  return t.length <= REF_LIMITS.doi && DOI.test(t) ? t : null;
}

/** "AbCdEfGh1234", "/e/AbCdEfGh1234" or a link to a post of this site (`origin`) → the post's id; else null. */
export function parseEntryId(raw: string, origin: string): string | null {
  const t = raw.trim();
  if (ENTRY_ID.test(t)) return t;
  try {
    const u = new URL(t, origin);
    const m = u.pathname.match(/^\/e\/([A-Za-z0-9]{12})\/?$/);
    return m && u.origin === new URL(origin).origin ? m[1] : null;
  } catch {
    return null;
  }
}

/** A reference from anything (a saved or pasted document): known fields of its kind, cut to length. */
export function cleanRef(raw: unknown): Ref | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(o.id)) return null;
  const kind = o.kind === "publication" || o.kind === "entry" ? o.kind : undefined;
  const r: Ref = { id: o.id, ...(kind ? { kind } : {}) };
  for (const f of REF_FIELDS[kind ?? "web"]) {
    const v = o[f];
    if (typeof v === "string" && v.trim()) r[f] = v.slice(0, REF_LIMITS[f]);
  }
  return r;
}

/** A reference as saved: its kind's fields only, trimmed, empty ones left out. */
export function compactRef(r: Ref): Ref {
  const kind = refKind(r);
  const out: Ref = { id: r.id, ...(kind === "web" ? {} : { kind }) };
  for (const f of REF_FIELDS[kind]) {
    const v = r[f]?.trim();
    if (v) out[f] = v;
  }
  if (out.doi) out.doi = parseDoi(out.doi) ?? out.doi;
  return out;
}

/** What is wrong with a reference, field by field (the API refuses the same), or null. */
export function refProblem(r: Ref): RefField | null {
  const kind = refKind(r);
  const v = (f: RefField) => r[f]?.trim() ?? "";
  const http = (s: string) => { try { const u = new URL(s); return u.protocol === "http:" || u.protocol === "https:"; } catch { return false; } };
  if (kind === "entry") return ENTRY_ID.test(v("entryId")) ? null : "entryId";
  if (kind === "web") {
    if (!v("title") && !v("url")) return "title";
    return v("url") && !http(v("url")) ? "url" : null;
  }
  if (!v("title")) return "title";
  if (v("date") && !REF_DATE.test(v("date"))) return "date";
  if (v("pageEnd") && !v("pageStart")) return "pageStart";
  if (v("doi") && !parseDoi(v("doi"))) return "doi";
  if (v("url") && !http(v("url"))) return "url";
  return null;
}

/** Where a reference leads: a post of this site, its DOI, or its URL. */
export function refHref(r: Ref): string | null {
  const kind = refKind(r);
  if (kind === "entry") return r.entryId && ENTRY_ID.test(r.entryId) ? `/e/${r.entryId}` : null;
  if (kind === "publication" && r.doi) return `https://doi.org/${r.doi}`;
  return r.url && /^https?:\/\//i.test(r.url) ? r.url : null;
}

// ---- limits (the API enforces the same) ------------------------------------------------------------

export const MAX_BLOCKS_PER_ROW = 3;
export const MAX_ROWS = 2000;
export const MAX_REFS = 500;
export const MAX_ARCHIVE_ENTRIES = 5000;
export const MAX_DOC_JSON_BYTES = 2 * 1024 * 1024;
export const MAX_TABLE_CELLS = 2000;
export const MAX_TABLE_COLUMNS = 26 * 2; // A..AZ
export const MAX_FORMULA_LENGTH = 500;
export const MAX_TEX_LENGTH = 5000;
export const MAX_ROW_SPAN = 8;

// ---- helpers shared by editor and renderer ----------------------------------------------------------

/** Blocks in reading order: rows top to bottom, blocks left to right. */
export function* blocksOf(doc: Doc): Generator<Block> {
  for (const row of doc.rows) yield* row.blocks;
}

/** Inline runs of a block in reading order (captions and table cells included). */
export function* inlinesOf(block: Block): Generator<Inline[]> {
  switch (block.type) {
    case "paragraph": case "heading": case "quote": yield block.text; break;
    case "list": yield* block.items; break;
    case "table": for (const row of block.cells) for (const cell of row) if (cell) yield cell.text; if (block.caption) yield block.caption; break;
    case "image": case "video": case "code": if (block.caption) yield block.caption; break;
    default: break;
  }
}

/** Reference number by ref id: first citation in reading order first, then uncited refs in list order. */
export function refNumbers(doc: Doc): Map<string, number> {
  const known = new Set(doc.refs.map((r) => r.id));
  const order = new Map<string, number>();
  for (const block of blocksOf(doc))
    for (const runs of inlinesOf(block))
      for (const x of runs) if (isRefMark(x) && known.has(x.ref) && !order.has(x.ref)) order.set(x.ref, order.size + 1);
  for (const r of doc.refs) if (!order.has(r.id)) order.set(r.id, order.size + 1);
  return order;
}

/** Blocks that can carry a numbered caption, and the kind their numbers count in. */
export type CaptionKind = "figure" | "table" | "code" | "video";
const CAPTION_KIND: Partial<Record<BlockType, CaptionKind>> = { image: "figure", table: "table", code: "code", video: "video" };

/**
 * Caption number by block id: per kind (figure, table, code, video), counting up in reading order.
 * Only blocks that have a (non-empty) caption are numbered.
 */
export function captionNumbers(doc: Doc): Map<string, { kind: CaptionKind; n: number }> {
  const counts: Record<CaptionKind, number> = { figure: 0, table: 0, code: 0, video: 0 };
  const out = new Map<string, { kind: CaptionKind; n: number }>();
  for (const block of blocksOf(doc)) {
    const kind = CAPTION_KIND[block.type];
    const caption = "caption" in block ? block.caption : undefined;
    if (kind && caption && inlineText(caption).trim()) out.set(block.id, { kind, n: ++counts[kind] });
  }
  return out;
}

/**
 * The post's thumbnail: the chosen image or video block if it still exists (a video only with a
 * poster), else the first image block, else the first video with a poster, else none. A video
 * thumbnail is shown with a play mark.
 */
export function thumbnailBlock(doc: Doc): ImageBlock | VideoBlock | null {
  let firstImage: ImageBlock | null = null;
  let firstVideo: VideoBlock | null = null;
  for (const block of blocksOf(doc)) {
    const usable = block.type === "image" || (block.type === "video" && !!(block.poster?.file || block.poster?.preview));
    if (!usable) continue;
    if (block.id === doc.thumbnail) return block as ImageBlock | VideoBlock;
    if (block.type === "image") firstImage ??= block;
    else if (block.type === "video") firstVideo ??= block;
  }
  return firstImage ?? firstVideo;
}

/** Equation number by block id, for `numbered` math blocks in reading order. */
export function equationNumbers(doc: Doc): Map<string, number> {
  const out = new Map<string, number>();
  for (const block of blocksOf(doc)) if (block.type === "math" && block.numbered && block.tex.trim()) out.set(block.id, out.size + 1);
  return out;
}

/**
 * What a post's body may be: some text somewhere, or exactly one image or one video and nothing
 * else (a photo or video post, shown with its own layout). Empty paragraphs don't count as text.
 */
export function docShape(doc: Doc): "text" | "image" | "video" | "empty" {
  const blocks = [...blocksOf(doc)];
  const meaningful = blocks.filter((b) => !(isTextual(b) && !hasText(b)));
  const hasAnyText = blocks.some((b) => (isTextual(b) && hasText(b)) || (b.type === "plugin" && b.fallback.trim().length > 0));
  if (hasAnyText) return "text";
  if (meaningful.length === 1 && meaningful[0].type === "image") return "image";
  if (meaningful.length === 1 && meaningful[0].type === "video") return "video";
  return "empty";
}
const isTextual = (b: Block) => b.type === "paragraph" || b.type === "heading" || b.type === "list" || b.type === "quote";
const hasText = (b: Block) => [...inlinesOf(b)].some((runs) => inlineText(runs).trim().length > 0);

/** Where a block sits in its group's grid (1-based CSS grid lines). */
export interface Placement { block: Block; row: Row; column: number; rowStart: number; rowSpan: number }
/** Consecutive rows that share a grid because of spans; a row without spans is a group of its own. */
export interface LayoutGroup { rows: Row[]; columns: number; widths?: number[]; placements: Placement[] }

/**
 * The document as grids: each group's column count and widths come from its first row; blocks of
 * the covered rows go into the free columns left to right. Returns null if the rows don't fit
 * together (a covered row with the wrong number of blocks, spans on a covered row, a span running
 * past the end) — the API rejects such documents.
 */
export function layoutGroups(doc: Doc): LayoutGroup[] | null {
  const groups: LayoutGroup[] = [];
  let i = 0;
  while (i < doc.rows.length) {
    const first = doc.rows[i];
    const columns = first.blocks.length;
    if (columns < 1 || columns > MAX_BLOCKS_PER_ROW) return null;
    const spans = first.spans ?? first.blocks.map(() => 1);
    if (spans.length !== columns || spans.some((n) => !Number.isInteger(n) || n < 1 || n > MAX_ROW_SPAN)) return null;
    const height = Math.max(...spans);
    if (i + height > doc.rows.length) return null;
    const placements: Placement[] = first.blocks.map((block, c) => ({ block, row: first, column: c + 1, rowStart: 1, rowSpan: spans[c] }));
    for (let r = 1; r < height; r++) {
      const row = doc.rows[i + r];
      if (row.spans || row.widths) return null;
      const free = spans.map((n, c) => (n > r ? -1 : c)).filter((c) => c >= 0);
      // Every covered row has at least one free column with a block in it.
      if (free.length === 0 || row.blocks.length !== free.length) return null;
      row.blocks.forEach((block, k) => placements.push({ block, row, column: free[k] + 1, rowStart: r + 1, rowSpan: 1 }));
    }
    groups.push({ rows: doc.rows.slice(i, i + height), columns, widths: first.widths, placements });
    i += height;
  }
  return groups;
}

/** Plain text of inline runs (citations become nothing, breaks become newlines). */
export const inlineText = (runs: Inline[]) => runs.map((x) => (isText(x) ? x.t : isBreak(x) ? "\n" : "")).join("");

/** The document's text, block per paragraph: search, excerpts, OG descriptions, diffs. */
export function docText(doc: Doc): string {
  const out: string[] = [];
  for (const block of blocksOf(doc)) {
    if (block.type === "code") out.push(block.code);
    else if (block.type === "file") out.push(block.file.name);
    else if (block.type === "math") out.push(block.tex);
    else if (block.type === "plugin") { if (block.fallback.trim()) out.push(block.fallback.trim()); }
    else if (block.type === "link") out.push([block.title, block.description, block.url].filter(Boolean).join("\n"));
    else for (const runs of inlinesOf(block)) { const t = inlineText(runs).trim(); if (t) out.push(t); }
  }
  return out.join("\n\n");
}

/** A legacy plain-text body as a document: one paragraph block per blank-line-separated paragraph. */
export function docFromText(text: string, newId: () => string): Doc {
  const rows: Row[] = text.split(/\n{2,}/).map((p) => p.replace(/^\n+|\n+$/g, "")).filter((p) => p.length > 0).map((p) => ({
    id: newId(),
    blocks: [{
      id: newId(), type: "paragraph" as const,
      text: p.split("\n").flatMap((line, i): Inline[] => (i === 0 ? [{ t: line }] : [{ br: true }, { t: line }])).filter((x) => !isText(x) || x.t.length > 0),
    }],
  }));
  return { v: DOC_VERSION, rows, refs: [] };
}

export const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);
