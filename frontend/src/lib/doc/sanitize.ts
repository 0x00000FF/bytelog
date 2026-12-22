import {
  DOC_VERSION, MAX_ARCHIVE_ENTRIES, MAX_BLOCKS_PER_ROW, MAX_REFS, MAX_ROWS, MAX_TABLE_CELLS, MAX_TABLE_COLUMNS, SHADES, cleanImageSize, cleanNote, cleanRef, parseDoi, parseEntryId,
  type ArchiveListing, type Block, type CellBorder, type CodeSource, type Doc, type FileRef, type Inline, type Ref, type Row, type Shade,
  type TableCell,
} from "./schema";

/**
 * A protected post's document came out of its ciphertext, which anyone with the password could
 * have written; the server never saw it. Before it renders, keep only well-formed parts: known
 * block types and fields, http(s)/mailto links, http(s) references, embed ids of the right form.
 * Anything off is dropped (a block, a run, a field), never passed through.
 */
export function sanitizeDoc(raw: unknown): Doc | null {
  const o = obj(raw);
  if (!o || o.v !== DOC_VERSION || !Array.isArray(o.rows)) return null;
  const refs: Ref[] = (Array.isArray(o.refs) ? o.refs : []).slice(0, MAX_REFS).flatMap((r): Ref[] => {
    const ref = cleanRef(r);
    if (!ref) return [];
    if (ref.url && !httpUrl(ref.url)) delete ref.url;
    if (ref.doi && !parseDoi(ref.doi)) delete ref.doi;
    if (ref.kind === "entry" && !parseEntryId(ref.entryId ?? "", "http://localhost")) return [];
    return [ref];
  });
  const refIds = new Set(refs.map((r) => r.id));
  const rows: Row[] = o.rows.slice(0, MAX_ROWS).flatMap((r): Row[] => {
    const x = obj(r);
    if (!x || !isId(x.id) || !Array.isArray(x.blocks)) return [];
    const blocks = x.blocks.slice(0, MAX_BLOCKS_PER_ROW).flatMap((b) => block(b, refIds));
    if (blocks.length === 0) return [];
    const row: Row = { id: x.id, blocks };
    const widths = numbers(x.widths);
    if (widths && widths.length === blocks.length && widths.every((w) => w > 0 && w <= 1)) row.widths = widths;
    const spans = numbers(x.spans);
    if (spans && spans.length === blocks.length && spans.every((n) => Number.isInteger(n) && n >= 1 && n <= 8)) row.spans = spans;
    return [row];
  });
  const doc: Doc = { v: DOC_VERSION, rows, refs };
  if (typeof o.thumbnail === "string" && isId(o.thumbnail)) doc.thumbnail = o.thumbnail;
  return doc;
}

type O = Record<string, unknown>;
const obj = (v: unknown): O | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as O) : null);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
const isId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const numbers = (v: unknown) => (Array.isArray(v) && v.every((n) => typeof n === "number" && Number.isFinite(n)) ? (v as number[]) : null);
const httpUrl = (s: string) => { try { const u = new URL(s); return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password; } catch { return false; } };
const safeHref = (s: string) => httpUrl(s) || /^mailto:[^\s"<>\\]+@[^\s"<>\\]+$/i.test(s);
const shade = (v: unknown): Shade | undefined =>
  typeof v === "string" && ((SHADES as readonly string[]).includes(v) || /^#[0-9a-f]{6}$/i.test(v)) ? (v as Shade) : undefined;
const border = (v: unknown): CellBorder | undefined => {
  const x = obj(v);
  if (!x || !["solid", "dashed", "dotted", "double", "none"].includes(x.style as string) || ![1, 2, 3].includes(x.width as number)) return undefined;
  return { style: x.style as CellBorder["style"], width: x.width as CellBorder["width"], color: shade(x.color) };
};

function inlines(v: unknown, refIds: Set<string>): Inline[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((r): Inline[] => {
    const x = obj(r);
    if (!x) return [];
    if (typeof x.ref === "string") return refIds.has(x.ref) ? [{ ref: x.ref }] : [];
    if (x.br === true) return [{ br: true }];
    if (typeof x.t !== "string") return [];
    const run: Inline = { t: x.t };
    for (const k of ["b", "i", "u", "s", "code"] as const) if (x[k] === true) run[k] = true;
    if (typeof x.href === "string" && safeHref(x.href)) run.href = x.href;
    const note = typeof x.note === "string" ? cleanNote(x.note) : null;
    if (note) run.note = note;
    return [run];
  });
}

function file(v: unknown): FileRef | null {
  const x = obj(v);
  if (!x || typeof x.id !== "string" || !/^[0-9a-f-]{36}$/i.test(x.id)) return null;
  return {
    id: x.id, name: str(x.name, 255) || "file", type: str(x.type, 255) ?? "", size: typeof x.size === "number" ? x.size : 0,
    sha256: typeof x.sha256 === "string" && /^[0-9a-f]{64}$/i.test(x.sha256) ? x.sha256.toLowerCase() : "",
    key: str(x.key, 100), iv: str(x.iv, 100),
  };
}

function archive(v: unknown): ArchiveListing | undefined {
  const x = obj(v);
  if (!x || !["zip", "tar", "tar.gz"].includes(x.format as string) || !Array.isArray(x.entries)) return undefined;
  return {
    format: x.format as ArchiveListing["format"],
    entries: x.entries.slice(0, MAX_ARCHIVE_ENTRIES).flatMap((e) => {
      const y = obj(e);
      return y && typeof y.path === "string" && typeof y.size === "number"
        ? [{ path: y.path.slice(0, 1024), size: y.size, ...(y.dir === true ? { dir: true as const } : {}) }] : [];
    }),
    truncated: x.truncated === true ? true : undefined,
    totalEntries: typeof x.totalEntries === "number" ? x.totalEntries : 0,
    totalSize: typeof x.totalSize === "number" ? x.totalSize : 0,
  };
}

function cell(v: unknown, refIds: Set<string>): TableCell | null {
  const x = obj(v);
  if (!x) return null;
  const c: TableCell = { text: inlines(x.text, refIds) };
  if (typeof x.formula === "string") c.formula = x.formula.slice(0, 500);
  const f = obj(x.format);
  if (f && ["number", "percent", "currency"].includes(f.kind as string)) {
    c.format = {
      kind: f.kind as "number",
      decimals: Number.isInteger(f.decimals) && (f.decimals as number) >= 0 && (f.decimals as number) <= 20 ? (f.decimals as number) : undefined,
      currency: typeof f.currency === "string" && /^[A-Z]{3}$/.test(f.currency) ? f.currency : undefined,
      grouping: typeof f.grouping === "boolean" ? f.grouping : undefined,
    };
    if (c.format.kind === "currency" && !c.format.currency) delete c.format;
  }
  for (const k of ["rowSpan", "colSpan"] as const)
    if (Number.isInteger(x[k]) && (x[k] as number) >= 1 && (x[k] as number) <= MAX_TABLE_CELLS) c[k] = x[k] as number;
  if (x.header === true) c.header = true;
  c.bg = shade(x.bg);
  c.color = shade(x.color);
  if (["left", "center", "right"].includes(x.align as string)) c.align = x.align as TableCell["align"];
  if (["top", "middle", "bottom"].includes(x.vAlign as string)) c.vAlign = x.vAlign as TableCell["vAlign"];
  const b = obj(x.borders);
  if (b) c.borders = { top: border(b.top), right: border(b.right), bottom: border(b.bottom), left: border(b.left) };
  return c;
}

function block(v: unknown, refIds: Set<string>): Block[] {
  const x = obj(v);
  if (!x || !isId(x.id)) return [];
  const id = x.id;
  const caption = Array.isArray(x.caption) ? inlines(x.caption, refIds) : undefined;
  switch (x.type) {
    case "paragraph": case "quote":
      return [{ id, type: x.type, text: inlines(x.text, refIds) }];
    case "heading":
      return [2, 3, 4].includes(x.level as number) ? [{ id, type: "heading", level: x.level as 2 | 3 | 4, text: inlines(x.text, refIds) }] : [];
    case "list":
      return Array.isArray(x.items) ? [{ id, type: "list", ordered: x.ordered === true, items: x.items.map((i) => inlines(i, refIds)) }] : [];
    case "divider":
      return [{ id, type: "divider" }];
    case "table": {
      if (!Array.isArray(x.cells) || x.cells.length === 0) return [];
      const width = Array.isArray(x.cells[0]) ? Math.min((x.cells[0] as unknown[]).length, MAX_TABLE_COLUMNS) : 0;
      if (width === 0 || x.cells.length * width > MAX_TABLE_CELLS) return [];
      const cells = x.cells.map((r) => (Array.isArray(r) ? r : []).slice(0, width).map((c) => cell(c, refIds)));
      if (cells.some((r) => r.length !== width)) return [];
      const style = obj(x.style);
      return [{
        id, type: "table", cells, caption,
        headerRows: Number.isInteger(x.headerRows) ? Math.max(0, Math.min(cells.length, x.headerRows as number)) : undefined,
        headerCols: Number.isInteger(x.headerCols) ? Math.max(0, Math.min(width, x.headerCols as number)) : undefined,
        colWidths: numbers(x.colWidths)?.length === width ? (x.colWidths as number[]) : undefined,
        style: style ? {
          striped: style.striped === true, compact: style.compact === true, headerBg: shade(style.headerBg),
          border: border(style.border), frame: border(style.frame),
        } : undefined,
      }];
    }
    case "image": {
      const f = file(x.file);
      if (!f) return [];
      const ex = obj(x.exif);
      const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined);
      return [{
        id, type: "image", file: f, alt: str(x.alt, 1000) ?? "", caption,
        width: num(x.width), height: num(x.height), size: cleanImageSize(x.size),
        exif: ex ? {
          make: str(ex.make, 100), model: str(ex.model, 100), lens: str(ex.lens, 100), focalLength: num(ex.focalLength),
          fNumber: num(ex.fNumber), exposureTime: num(ex.exposureTime), iso: num(ex.iso), takenAt: str(ex.takenAt, 40),
        } : undefined,
      }];
    }
    case "video": {
      const s = obj(x.source);
      const p = obj(x.poster);
      const pf = p ? file(p.file) : null;
      const pv = p ? obj(p.preview) : null;
      const poster = pf || pv ? {
        ...(pf ? { file: pf } : {}),
        ...(pv && typeof pv.id === "string" && /^[0-9a-f-]{36}$/i.test(pv.id) && typeof pv.width === "number" && typeof pv.height === "number"
          ? { preview: { id: pv.id, width: pv.width, height: pv.height } } : {}),
      } : undefined;
      const f = s ? file(s.file) : null;
      if (f) return [{ id, type: "video", source: { file: f }, caption, poster }];
      const e = s ? obj(s.embed) : null;
      if (e && e.provider === "youtube" && typeof e.id === "string" && /^[A-Za-z0-9_-]{11}$/.test(e.id))
        return [{ id, type: "video", source: { embed: { provider: "youtube", id: e.id } }, caption, poster }];
      if (e && e.provider === "vimeo" && typeof e.id === "string" && /^\d{1,20}$/.test(e.id))
        return [{ id, type: "video", source: { embed: { provider: "vimeo", id: e.id } }, caption, poster }];
      return [];
    }
    case "code": {
      if (typeof x.code !== "string") return [];
      const ln = obj(x.lines);
      const lines = ln && Number.isInteger(ln.start) && Number.isInteger(ln.end) && (ln.start as number) >= 1 && (ln.end as number) >= (ln.start as number)
        ? { start: ln.start as number, end: ln.end as number } : undefined;
      const so = obj(x.source);
      let source: CodeSource | undefined;
      if (so?.kind === "file") {
        const f = file(so.file);
        if (f) source = { kind: "file", file: f };
      } else if (so?.kind === "git" && ["github", "gitlab", "gitea", "other"].includes(so.provider as string)
        && typeof so.url === "string" && /^https:/.test(so.url) && httpUrl(so.url)) {
        source = {
          kind: "git", provider: so.provider as "github", host: str(so.host, 253) ?? "", repo: str(so.repo, 300) ?? "", path: str(so.path, 1000) ?? "",
          commit: typeof so.commit === "string" && /^[0-9a-f]{0,64}$/.test(so.commit) ? so.commit : "", ref: str(so.ref, 255), url: so.url,
        };
      }
      return [{ id, type: "code", language: typeof x.language === "string" && /^[A-Za-z0-9][A-Za-z0-9_+#.-]{0,39}$/.test(x.language) ? x.language : "plaintext",
        code: x.code, filename: str(x.filename, 255), caption, lines, source }];
    }
    case "file": {
      const f = file(x.file);
      return f ? [{ id, type: "file", file: f, archive: archive(x.archive) }] : [];
    }
    case "link": {
      if (typeof x.url !== "string" || !httpUrl(x.url)) return [];
      const img = obj(x.image);
      return [{
        id, type: "link", url: x.url, title: str(x.title, 300), description: str(x.description, 1000), siteName: str(x.siteName, 200),
        image: img && typeof img.id === "string" && /^[0-9a-f-]{36}$/i.test(img.id) && typeof img.width === "number" && typeof img.height === "number"
          ? { id: img.id, width: img.width, height: img.height } : undefined,
        fetchedAt: str(x.fetchedAt, 40),
      }];
    }
    case "math":
      return typeof x.tex === "string" ? [{ id, type: "math", tex: x.tex.slice(0, 5000), numbered: x.numbered === true }] : [];
    case "plugin": {
      const data = obj(x.data);
      if (typeof x.plugin !== "string" || !/^[a-z][a-z0-9-]{1,39}$/.test(x.plugin) || typeof x.block !== "string"
        || !/^[a-z][a-z0-9-]{0,31}$/.test(x.block) || !data) return [];
      return [{
        id, type: "plugin", plugin: x.plugin, block: x.block, v: Number.isInteger(x.v) && (x.v as number) >= 1 ? (x.v as number) : 1,
        data, fallback: typeof x.fallback === "string" ? x.fallback.slice(0, 2000) : "", ...(x.stale === true ? { stale: true } : {}),
      }];
    }
    default:
      return [];
  }
}
