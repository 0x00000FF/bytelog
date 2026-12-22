import type { Mark, Node as PMNode } from "prosemirror-model";
import { BLOCK_NAME_RE, PLUGIN_ID_RE } from "@/lib/plugins";
import {
  DOC_VERSION, MAX_ARCHIVE_ENTRIES, MAX_BLOCKS_PER_ROW, MAX_REFS, MAX_ROWS, MAX_TEX_LENGTH, cleanImageSize, cleanNote, cleanRef, compactRef, isBreak, isRefMark, isText, newId,
  type ArchiveListing, type Block, type Doc, type FileRef, type ImageExif, type Inline, type LinkBlock, type Ref, type Row,
  type TextRun, type VideoSource, type VideoPoster, type CodeSource, thumbnailBlock,
} from "../../lib/doc/schema";
import { fixLayout } from "./layout";
import { safeHref, schema } from "./schema";
import { sanitizeTable, type TableData } from "./table/model";

/**
 * The editor's document (ProseMirror) to and from the post document (`Doc`). Loading is
 * defensive: a draft, an old revision or a protected payload may hold anything, so only
 * well-formed values survive (and the layout is made valid).
 */

// ---- small validators --------------------------------------------------------------------------------

const str = (v: unknown, max: number): string | undefined => (typeof v === "string" ? v.slice(0, max) : undefined);
const num = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function sanitizeFile(raw: unknown): FileRef | null {
  const o = obj(raw);
  if (typeof o.id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(o.id)) return null;
  const sha = typeof o.sha256 === "string" && /^[0-9a-f]{64}$/.test(o.sha256) ? o.sha256 : "";
  const f: FileRef = {
    id: o.id,
    name: str(o.name, 200) || "file",
    type: str(o.type, 100) || "application/octet-stream",
    size: num(o.size) ?? 0,
    sha256: sha,
  };
  if (typeof o.key === "string" && typeof o.iv === "string" && o.key.length <= 64 && o.iv.length <= 32) { f.key = o.key; f.iv = o.iv; }
  return f;
}

function sanitizeArchive(raw: unknown): ArchiveListing | undefined {
  const o = obj(raw);
  if (o.format !== "zip" && o.format !== "tar" && o.format !== "tar.gz") return undefined;
  const entries = (Array.isArray(o.entries) ? o.entries : []).slice(0, MAX_ARCHIVE_ENTRIES).flatMap((e) => {
    const x = obj(e);
    const path = str(x.path, 1024);
    if (!path) return [];
    return [{ path, size: num(x.size) ?? 0, ...(x.dir === true ? { dir: true as const } : {}) }];
  });
  return {
    format: o.format, entries,
    ...(o.truncated === true ? { truncated: true as const } : {}),
    totalEntries: num(o.totalEntries) ?? entries.length,
    totalSize: num(o.totalSize) ?? 0,
  };
}

function sanitizeExif(raw: unknown): ImageExif | undefined {
  const o = obj(raw);
  const e: ImageExif = {};
  for (const k of ["make", "model", "lens"] as const) { const v = str(o[k], 100)?.trim(); if (v) e[k] = v; }
  for (const k of ["focalLength", "fNumber", "exposureTime", "iso"] as const) { const v = num(o[k], 0, 1e7); if (v !== undefined) e[k] = v; }
  if (typeof o.takenAt === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(o.takenAt)) e.takenAt = o.takenAt;
  return Object.keys(e).length ? e : undefined;
}

function sanitizePoster(raw: unknown): VideoPoster | undefined {
  const o = obj(raw);
  const file = o.file ? sanitizeFile(o.file) : null;
  const p = obj(o.preview);
  const preview = typeof p.id === "string" && ID.test(p.id) ? { id: p.id, width: num(p.width) ?? 0, height: num(p.height) ?? 0 } : null;
  return file || preview ? { ...(file ? { file } : {}), ...(preview ? { preview } : {}) } : undefined;
}

function sanitizeCodeSource(raw: unknown): CodeSource | undefined {
  const o = obj(raw);
  if (o.kind === "file") { const file = sanitizeFile(o.file); return file ? { kind: "file", file } : undefined; }
  if (o.kind !== "git") return undefined;
  const provider = ["github", "gitlab", "gitea", "other"].includes(o.provider as string) ? (o.provider as "github") : null;
  const url = typeof o.url === "string" ? safeHref(o.url) : null;
  const host = str(o.host, 255), repo = str(o.repo, 300), path = str(o.path, 1000);
  const commit = typeof o.commit === "string" && /^[0-9a-f]{0,64}$/i.test(o.commit) ? o.commit.toLowerCase() : null;
  if (!provider || !url || !host || !repo || !path || commit === null) return undefined;
  const ref = str(o.ref, 255);
  return { kind: "git", provider, host, repo, path, commit, url, ...(ref ? { ref } : {}) };
}

/** Code's lines as the embedder counts them: "\n" separated, a final newline ends the last line. */
export const codeLines = (code: string) => {
  const lines = code.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
};

export function sanitizeVideo(raw: unknown): VideoSource | null {
  const o = obj(raw);
  if (o.file) { const file = sanitizeFile(o.file); return file ? { file } : null; }
  const e = obj(o.embed);
  if (e.provider === "youtube" && typeof e.id === "string" && /^[A-Za-z0-9_-]{11}$/.test(e.id)) return { embed: { provider: "youtube", id: e.id } };
  if (e.provider === "vimeo" && typeof e.id === "string" && /^\d{1,12}$/.test(e.id)) return { embed: { provider: "vimeo", id: e.id } };
  return null;
}

function sanitizeLink(o: Record<string, unknown>): Omit<LinkBlock, "id" | "type"> | null {
  const url = typeof o.url === "string" ? safeHref(o.url) : null;
  if (!url || url.startsWith("mailto:")) return null;
  const img = obj(o.image);
  return {
    url,
    ...(str(o.title, 300)?.trim() ? { title: str(o.title, 300)!.trim() } : {}),
    ...(str(o.description, 1000)?.trim() ? { description: str(o.description, 1000)!.trim() } : {}),
    ...(str(o.siteName, 200)?.trim() ? { siteName: str(o.siteName, 200)!.trim() } : {}),
    ...(typeof img.id === "string" && ID.test(img.id) ? { image: { id: img.id, width: num(img.width) ?? 0, height: num(img.height) ?? 0 } } : {}),
    ...(typeof o.fetchedAt === "string" && o.fetchedAt.length <= 40 ? { fetchedAt: o.fetchedAt } : {}),
  };
}

export const sanitizeRef = (raw: unknown): Ref | null => cleanRef(raw);

/** Inline runs from anything: text runs keep known marks and safe links; newlines become breaks. */
export function sanitizeInlines(raw: unknown, refs?: Set<string>): Inline[] {
  const out: Inline[] = [];
  for (const x of Array.isArray(raw) ? raw : []) {
    const o = obj(x);
    if (o.br === true) { out.push({ br: true }); continue; }
    if (typeof o.ref === "string") { if (!refs || refs.has(o.ref)) out.push({ ref: o.ref }); continue; }
    if (typeof o.t !== "string" || !o.t) continue;
    const marks: Omit<TextRun, "t"> = {};
    for (const k of ["b", "i", "u", "s", "code"] as const) if (o[k] === true) marks[k] = true;
    const href = typeof o.href === "string" ? safeHref(o.href) : null;
    if (href) marks.href = href;
    const note = typeof o.note === "string" ? cleanNote(o.note) : null;
    if (note) marks.note = note;
    o.t.replace(/\r\n?/g, "\n").split("\n").forEach((line, i) => {
      if (i > 0) out.push({ br: true });
      if (line) out.push({ t: line, ...marks });
    });
  }
  return out;
}

// ---- Doc → editor ----------------------------------------------------------------------------------------

function marksOf(run: TextRun): Mark[] {
  const m: Mark[] = [];
  if (run.href) m.push(schema.marks.link.create({ href: run.href }));
  if (run.note) m.push(schema.marks.note.create({ text: run.note }));
  if (run.b) m.push(schema.marks.b.create());
  if (run.i) m.push(schema.marks.i.create());
  if (run.u) m.push(schema.marks.u.create());
  if (run.s) m.push(schema.marks.s.create());
  if (run.code) m.push(schema.marks.code.create());
  return m;
}

/** Inline runs as editor nodes (for any inline* node). */
export function inlineNodes(runs: Inline[]): PMNode[] {
  const out: PMNode[] = [];
  for (const x of runs) {
    if (isBreak(x)) out.push(schema.nodes.hard_break.create());
    else if (isRefMark(x)) out.push(schema.nodes.citation.create({ ref: x.ref }));
    else if (isText(x) && x.t) out.push(schema.text(x.t, marksOf(x)));
  }
  return out;
}

const caption = (runs: unknown, refs: Set<string>) => schema.nodes.caption.create(null, inlineNodes(sanitizeInlines(runs, refs)));

/** One block as an editor node, or null when it isn't valid. */
function blockNode(raw: unknown, refs: Set<string>, ids: Set<string>): PMNode | null {
  const o = obj(raw);
  let id = typeof o.id === "string" && ID.test(o.id) && !ids.has(o.id) ? o.id : newId();
  while (ids.has(id)) id = newId();
  ids.add(id);
  const text = () => inlineNodes(sanitizeInlines(o.text, refs));
  const n = schema.nodes;
  switch (o.type) {
    case "paragraph": return n.paragraph.create({ id }, text());
    case "heading": return n.heading.create({ id, level: o.level === 3 || o.level === 4 ? o.level : 2 }, text());
    case "quote": return n.quote.create({ id }, text());
    case "list": {
      const items = (Array.isArray(o.items) ? o.items : []).map((it) => n.list_item.create(null, inlineNodes(sanitizeInlines(it, refs))));
      return n.list.create({ id, ordered: o.ordered === true }, items.length ? items : [n.list_item.create()]);
    }
    case "divider": return n.divider.create({ id });
    case "table": {
      const table = sanitizeTable(o, refs);
      return table ? n.table.create({ id, table }, caption(o.caption, refs)) : null;
    }
    case "image": {
      const file = sanitizeFile(o.file);
      if (!file) return null;
      return n.image.create({
        id, file, alt: str(o.alt, 500) ?? "", width: num(o.width, 1, 1e5) ?? null, height: num(o.height, 1, 1e5) ?? null,
        exif: sanitizeExif(o.exif) ?? null, size: cleanImageSize(o.size) ?? null,
      }, caption(o.caption, refs));
    }
    case "video": {
      const source = sanitizeVideo(o.source);
      return source ? n.video.create({ id, source, poster: sanitizePoster(o.poster) ?? null }, caption(o.caption, refs)) : null;
    }
    case "code": {
      const code = (str(o.code, 200_000) ?? "").replace(/\r\n?/g, "\n");
      const language = typeof o.language === "string" && /^[a-z0-9+#._-]{1,40}$/i.test(o.language) ? o.language : "plaintext";
      const source = sanitizeCodeSource(o.source);
      const l = obj(o.lines);
      const count = codeLines(code).length;
      const lines = source && Number.isInteger(l.start) && (l.start as number) >= 1 && l.end === (l.start as number) + count - 1
        ? { start: l.start as number, end: l.end as number } : null;
      return n.code_block.create({ id, language, filename: str(o.filename, 1000) ?? "", source: source ?? null, lines: source ? lines : null },
        [n.code_text.create(null, code ? schema.text(code) : null), caption(o.caption, refs)]);
    }
    case "file": {
      const file = sanitizeFile(o.file);
      return file ? n.file.create({ id, file, archive: sanitizeArchive(o.archive) ?? null }) : null;
    }
    case "link": {
      const link = sanitizeLink(o);
      return link ? n.link_card.create({ id, ...link }) : null;
    }
    case "math": return n.math.create({ id, tex: str(o.tex, MAX_TEX_LENGTH) ?? "", numbered: o.numbered === true });
    case "plugin": {
      const data = o.data && typeof o.data === "object" && !Array.isArray(o.data) ? o.data : null;
      if (typeof o.plugin !== "string" || !PLUGIN_ID_RE.test(o.plugin) || typeof o.block !== "string" || !BLOCK_NAME_RE.test(o.block) || !data) return null;
      return n.plugin.create({
        id, plugin: o.plugin, block: o.block, v: Number.isInteger(o.v) && (o.v as number) >= 1 ? o.v : 1, data,
        fallback: str(o.fallback, 2000) ?? "", stale: o.stale === true,
      });
    }
    default: return null;
  }
}

/** A post document (anything parsed from JSON) as the editor's document. */
export function docToNode(raw: unknown): PMNode {
  const d = obj(raw);
  const refList: Ref[] = [];
  const refIds = new Set<string>();
  for (const r of (Array.isArray(d.refs) ? d.refs : []).slice(0, MAX_REFS)) {
    const ref = sanitizeRef(r);
    if (ref && !refIds.has(ref.id)) { refIds.add(ref.id); refList.push(ref); }
  }
  const ids = new Set<string>();
  const rowIds = new Set<string>();
  const rows: { id: string; blocks: PMNode[]; spans: unknown; widths: unknown; keptAll: boolean }[] = [];
  for (const r of (Array.isArray(d.rows) ? d.rows : []).slice(0, MAX_ROWS)) {
    const o = obj(r);
    const all = Array.isArray(o.blocks) ? o.blocks.slice(0, MAX_BLOCKS_PER_ROW) : [];
    const blocks = all.map((b) => blockNode(b, refIds, ids)).filter((b): b is PMNode => b !== null);
    if (!blocks.length) continue;
    let id = typeof o.id === "string" && ID.test(o.id) && !rowIds.has(o.id) ? o.id : newId();
    while (rowIds.has(id)) id = newId();
    rowIds.add(id);
    rows.push({ id, blocks, spans: o.spans, widths: o.widths, keptAll: blocks.length === all.length });
  }
  const layout = fixLayout(rows.map((r) => ({
    n: r.blocks.length,
    spans: r.keptAll ? (r.spans as number[]) : null,
    widths: r.keptAll ? (r.widths as number[]) : null,
  })));
  const rowNodes = rows.map((r, i) => schema.nodes.row.create({ id: r.id, ...layout[i] }, r.blocks));
  if (!rowNodes.length) rowNodes.push(emptyRow());
  const thumbnail = typeof d.thumbnail === "string" && ids.has(d.thumbnail) ? d.thumbnail : null;
  return schema.nodes.doc.create({ refs: refList, thumbnail }, rowNodes);
}

export const emptyParagraph = () => schema.nodes.paragraph.create({ id: newId() });
export const emptyRow = (block: PMNode = emptyParagraph()) => schema.nodes.row.create({ id: newId() }, [block]);

// ---- editor → Doc ----------------------------------------------------------------------------------------

/** An inline* node's content as inline runs. */
export function nodeInlines(node: PMNode): Inline[] {
  const out: Inline[] = [];
  node.forEach((child) => {
    if (child.type === schema.nodes.hard_break) { out.push({ br: true }); return; }
    if (child.type === schema.nodes.citation) { out.push({ ref: child.attrs.ref as string }); return; }
    if (!child.isText || !child.text) return;
    const run: TextRun = { t: child.text };
    for (const m of child.marks) {
      if (m.type === schema.marks.link) run.href = m.attrs.href as string;
      else if (m.type === schema.marks.note) { const note = cleanNote(m.attrs.text as string); if (note) run.note = note; }
      else (run as unknown as Record<string, true>)[m.type.name] = true;
    }
    const last = out[out.length - 1];
    if (last && isText(last) && sameMarks(last, run)) last.t += run.t;
    else out.push(run);
  });
  return out;
}
const sameMarks = (a: TextRun, b: TextRun) => a.b === b.b && a.i === b.i && a.u === b.u && a.s === b.s && a.code === b.code && a.href === b.href && a.note === b.note;

const captionOf = (node: PMNode): { caption?: Inline[] } => {
  let cap: PMNode | null = null;
  node.forEach((c) => { if (c.type === schema.nodes.caption) cap = c; });
  const runs = cap ? nodeInlines(cap) : [];
  return runs.length ? { caption: runs } : {};
};

/** One editor block as a post block (null for blocks that are never saved: uploads in progress). */
export function nodeBlock(node: PMNode): Block | null {
  const a = node.attrs;
  const id = a.id as string;
  switch (node.type.name) {
    case "paragraph": return { id, type: "paragraph", text: nodeInlines(node) };
    case "heading": return { id, type: "heading", level: a.level as 2 | 3 | 4, text: nodeInlines(node) };
    case "quote": return { id, type: "quote", text: nodeInlines(node) };
    case "list": {
      const items: Inline[][] = [];
      node.forEach((li) => items.push(nodeInlines(li)));
      return { id, type: "list", ordered: !!a.ordered, items };
    }
    case "divider": return { id, type: "divider" };
    case "table": return { id, type: "table", ...(a.table as TableData), ...captionOf(node) };
    case "image": return {
      id, type: "image", file: a.file as FileRef, alt: a.alt as string, ...captionOf(node),
      ...(a.width ? { width: a.width as number } : {}), ...(a.height ? { height: a.height as number } : {}),
      ...(a.exif ? { exif: a.exif as ImageExif } : {}),
      ...(cleanImageSize(a.size) ? { size: a.size as number } : {}),
    };
    case "video": return { id, type: "video", source: a.source as VideoSource, ...captionOf(node), ...(a.poster ? { poster: a.poster as VideoPoster } : {}) };
    case "code_block": return {
      id, type: "code", language: a.language as string, code: node.firstChild?.textContent ?? "",
      ...(a.filename ? { filename: a.filename as string } : {}), ...captionOf(node),
      ...(a.source ? { source: a.source as CodeSource } : {}), ...(a.source && a.lines ? { lines: a.lines as { start: number; end: number } } : {}),
    };
    case "file": return { id, type: "file", file: a.file as FileRef, ...(a.archive ? { archive: a.archive as ArchiveListing } : {}) };
    case "link_card": {
      const link = sanitizeLink(a as Record<string, unknown>);
      return link ? { id, type: "link", ...link } : null;
    }
    case "math": return { id, type: "math", tex: a.tex as string, ...(a.numbered ? { numbered: true } : {}) };
    case "plugin": return {
      id, type: "plugin", plugin: a.plugin as string, block: a.block as string, v: a.v as number,
      data: a.data as Record<string, unknown>, fallback: a.fallback as string,
    };
    default: return null;
  }
}

/** The editor's document as a post document. */
export function nodeToDoc(doc: PMNode): Doc {
  const rows: Row[] = [];
  const shapes: { n: number; spans: number[] | null; widths: number[] | null }[] = [];
  doc.forEach((rowNode) => {
    const blocks: Block[] = [];
    const kept: number[] = [];
    rowNode.forEach((b, _, i) => { const block = nodeBlock(b); if (block) { blocks.push(block); kept.push(i); } });
    if (!blocks.length) return;
    const all = kept.length === rowNode.childCount;
    const spans = rowNode.attrs.spans as number[] | null;
    const widths = rowNode.attrs.widths as number[] | null;
    rows.push({ id: rowNode.attrs.id as string, blocks });
    shapes.push({ n: blocks.length, spans: all ? spans : spans ? kept.map((i) => spans[i]) : null, widths: all ? widths : null });
  });
  const layout = fixLayout(shapes);
  rows.forEach((r, i) => {
    if (layout[i].spans) r.spans = layout[i].spans!;
    if (layout[i].widths) r.widths = layout[i].widths!;
  });
  const refs = ((doc.attrs.refs as Ref[]) ?? []).map(compactRef);
  const out: Doc = { v: DOC_VERSION, rows, refs };
  // A chosen thumbnail that no longer exists (or can't be one) is dropped: the default applies.
  const chosen = doc.attrs.thumbnail as string | null;
  if (chosen) {
    out.thumbnail = chosen;
    if (thumbnailBlock(out)?.id !== chosen) delete out.thumbnail;
  }
  return out;
}

/** A block pasted or dropped in: rebuilt from its post-document form (so only valid data stays), with a new id. */
export function reparseBlock(node: PMNode, refs: Set<string>): PMNode | null {
  const block = nodeBlock(node);
  return block ? blockNode({ ...block, id: newId() }, refs, new Set()) : null;
}
