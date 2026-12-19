import {
  MAX_FORMULA_LENGTH, MAX_TABLE_CELLS, MAX_TABLE_COLUMNS, SHADES,
  type CellBorder, type NumberFormat, type Shade, type TableBlock, type TableCell,
} from "../../../lib/doc/schema";
import { sanitizeInlines } from "../convert";

/** A table block without its id, type and caption: what the table node keeps in its `table` attribute. */
export type TableData = Omit<TableBlock, "id" | "type" | "caption">;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export const emptyCell = (): TableCell => ({ text: [] });

/** A new rows × cols table with a header row. */
export function newTable(rows = 3, cols = 3): TableData {
  return { cells: Array.from({ length: rows }, () => Array.from({ length: cols }, emptyCell)), headerRows: 1 };
}

export function sanitizeShade(v: unknown): Shade | undefined {
  if (typeof v !== "string") return undefined;
  if ((SHADES as readonly string[]).includes(v)) return v as Shade;
  return /^#[0-9a-f]{6}$/i.test(v) ? (v.toLowerCase() as Shade) : undefined;
}

export function sanitizeBorder(v: unknown): CellBorder | undefined {
  const o = obj(v);
  if (!["solid", "dashed", "dotted", "double", "none"].includes(o.style as string)) return undefined;
  const width = o.width === 2 || o.width === 3 ? o.width : 1;
  const color = sanitizeShade(o.color);
  return { style: o.style as CellBorder["style"], width, ...(color ? { color } : {}) };
}

function sanitizeFormat(v: unknown): NumberFormat | undefined {
  const o = obj(v);
  if (o.kind !== "number" && o.kind !== "percent" && o.kind !== "currency") return undefined;
  const f: NumberFormat = { kind: o.kind };
  if (typeof o.decimals === "number" && Number.isInteger(o.decimals) && o.decimals >= 0 && o.decimals <= 10) f.decimals = o.decimals;
  if (typeof o.currency === "string" && /^[A-Z]{3}$/.test(o.currency)) f.currency = o.currency;
  if (o.grouping === false) f.grouping = false;
  return f;
}

function sanitizeCell(v: unknown, refs?: Set<string>): TableCell {
  const o = obj(v);
  const c: TableCell = { text: sanitizeInlines(o.text, refs) };
  if (typeof o.formula === "string" && o.formula.trim().startsWith("=")) c.formula = o.formula.slice(0, MAX_FORMULA_LENGTH);
  const format = sanitizeFormat(o.format); if (format) c.format = format;
  const span = (x: unknown) => (typeof x === "number" && Number.isInteger(x) && x > 1 ? x : undefined);
  const rs = span(o.rowSpan); if (rs) c.rowSpan = rs;
  const cs = span(o.colSpan); if (cs) c.colSpan = cs;
  if (o.header === true) c.header = true;
  const bg = sanitizeShade(o.bg); if (bg) c.bg = bg;
  const color = sanitizeShade(o.color); if (color) c.color = color;
  if (o.align === "left" || o.align === "center" || o.align === "right") c.align = o.align;
  if (o.vAlign === "top" || o.vAlign === "middle" || o.vAlign === "bottom") c.vAlign = o.vAlign;
  const b = obj(o.borders);
  const borders: NonNullable<TableCell["borders"]> = {};
  for (const side of ["top", "right", "bottom", "left"] as const) { const x = sanitizeBorder(b[side]); if (x) borders[side] = x; }
  if (Object.keys(borders).length) c.borders = borders;
  return c;
}

/**
 * A table from anything: a rectangular grid where every span covers exactly its null slots
 * (spans that run off the grid or overlap are cut), within the size limits.
 */
export function sanitizeTable(raw: unknown, refs?: Set<string>): TableData | null {
  const o = obj(raw);
  const rowsIn = Array.isArray(o.cells) ? o.cells.filter(Array.isArray) as unknown[][] : [];
  if (!rowsIn.length) return null;
  const cols = Math.min(MAX_TABLE_COLUMNS, Math.max(1, ...rowsIn.map((r) => r.length)));
  const rows = Math.max(1, Math.min(rowsIn.length, Math.floor(MAX_TABLE_CELLS / cols)));
  const grid: (TableCell | null)[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => null));
  const taken: boolean[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => false));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (taken[r][c]) continue;
      const src = rowsIn[r][c];
      const cell = src && typeof src === "object" ? sanitizeCell(src, refs) : emptyCell();
      // Clamp the span to the grid and to slots nobody else holds.
      let cs = Math.min(cell.colSpan ?? 1, cols - c);
      for (let k = 1; k < cs; k++) if (taken[r][c + k]) { cs = k; break; }
      let rs = Math.min(cell.rowSpan ?? 1, rows - r);
      outer: for (let k = 1; k < rs; k++) for (let j = 0; j < cs; j++) if (taken[r + k][c + j]) { rs = k; break outer; }
      if (cs > 1) cell.colSpan = cs; else delete cell.colSpan;
      if (rs > 1) cell.rowSpan = rs; else delete cell.rowSpan;
      for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) taken[r + i][c + j] = true;
      grid[r][c] = cell;
    }
  }
  const t: TableData = { cells: grid };
  const count = (v: unknown, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? Math.min(v, max) : 0);
  const hr = count(o.headerRows, rows); if (hr) t.headerRows = hr;
  const hc = count(o.headerCols, cols); if (hc) t.headerCols = hc;
  if (Array.isArray(o.colWidths) && o.colWidths.length === cols && o.colWidths.every((w) => typeof w === "number" && w > 0 && Number.isFinite(w))) {
    const sum = (o.colWidths as number[]).reduce((a, b) => a + b, 0);
    t.colWidths = (o.colWidths as number[]).map((w) => Math.round((w / sum) * 1e4) / 1e4);
  }
  const s = obj(o.style);
  const style: NonNullable<TableData["style"]> = {};
  if (s.striped === true) style.striped = true;
  if (s.compact === true) style.compact = true;
  const hb = sanitizeShade(s.headerBg); if (hb) style.headerBg = hb;
  const border = sanitizeBorder(s.border); if (border) style.border = border;
  const frame = sanitizeBorder(s.frame); if (frame) style.frame = frame;
  if (Object.keys(style).length) t.style = style;
  return t;
}

// ---- geometry ------------------------------------------------------------------------------------------

export interface Rect { r1: number; c1: number; r2: number; c2: number }
export const rowsOf = (t: TableData) => t.cells.length;
export const colsOf = (t: TableData) => (t.cells[0]?.length ?? 0);

const clone = (t: TableData): TableData => structuredClone(t);

/** For every slot, the [row, col] of the cell that covers it. */
export function owners(t: TableData): [number, number][][] {
  const out: [number, number][][] = t.cells.map((row) => row.map(() => [-1, -1] as [number, number]));
  t.cells.forEach((row, r) => row.forEach((cell, c) => {
    if (!cell) return;
    for (let i = 0; i < (cell.rowSpan ?? 1); i++)
      for (let j = 0; j < (cell.colSpan ?? 1); j++)
        if (out[r + i]?.[c + j]) out[r + i][c + j] = [r, c];
  }));
  return out;
}

/** The cell covering a slot, with its own position. */
export function ownerAt(t: TableData, r: number, c: number, map = owners(t)): { r: number; c: number; cell: TableCell } | null {
  const o = map[r]?.[c];
  if (!o || o[0] < 0) return null;
  const cell = t.cells[o[0]][o[1]];
  return cell ? { r: o[0], c: o[1], cell } : null;
}

export const rectOf = (a: [number, number], b: [number, number]): Rect =>
  ({ r1: Math.min(a[0], b[0]), c1: Math.min(a[1], b[1]), r2: Math.max(a[0], b[0]), c2: Math.max(a[1], b[1]) });

/** The smallest rectangle around `rect` that cuts no merged cell. */
export function expandRect(t: TableData, rect: Rect, map = owners(t)): Rect {
  let { r1, c1, r2, c2 } = rect;
  for (let changed = true; changed;) {
    changed = false;
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
      const o = ownerAt(t, r, c, map);
      if (!o) continue;
      const er = o.r + (o.cell.rowSpan ?? 1) - 1, ec = o.c + (o.cell.colSpan ?? 1) - 1;
      if (o.r < r1) { r1 = o.r; changed = true; }
      if (o.c < c1) { c1 = o.c; changed = true; }
      if (er > r2) { r2 = er; changed = true; }
      if (ec > c2) { c2 = ec; changed = true; }
    }
  }
  return { r1, c1, r2, c2 };
}

/** Positions of the cells (not covered slots) inside a rectangle, in reading order. */
export function cellsIn(t: TableData, rect: Rect): [number, number][] {
  const out: [number, number][] = [];
  for (let r = rect.r1; r <= rect.r2; r++) for (let c = rect.c1; c <= rect.c2; c++) if (t.cells[r]?.[c]) out.push([r, c]);
  return out;
}

/** True when every row has the same length and every span covers exactly its null slots. */
export function isValidGrid(t: TableData): boolean {
  const rows = rowsOf(t), cols = colsOf(t);
  if (!rows || !cols || t.cells.some((row) => row.length !== cols)) return false;
  const seen = t.cells.map((row) => row.map(() => 0));
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const cell = t.cells[r][c];
    if (!cell) continue;
    const rs = cell.rowSpan ?? 1, cs = cell.colSpan ?? 1;
    if (rs < 1 || cs < 1 || r + rs > rows || c + cs > cols) return false;
    for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) {
      if (seen[r + i][c + j]) return false;
      if ((i || j) && t.cells[r + i][c + j]) return false;
      seen[r + i][c + j] = 1;
    }
  }
  return seen.every((row) => row.every(Boolean));
}

// ---- formulas follow rows and columns ------------------------------------------------------------------

const COL = (letters: string) => [...letters.toUpperCase()].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
const colLetters = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : colLetters(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));

interface Ref { colAbs: string; col: number; rowAbs: string; row: number }
const REF = String.raw`(\$?)([A-Za-z]{1,2})(\$?)(\d{1,4})`;
const REF_RE = new RegExp(String.raw`(?<![A-Za-z0-9_.$])${REF}(?::${REF})?(?![A-Za-z0-9_(])`, "y");
const fmtRef = (r: Ref) => `${r.colAbs}${colLetters(r.col)}${r.rowAbs}${r.row + 1}`;

/**
 * A row or column change, applied to a formula's references. Inserting `count` at `at` moves the
 * references at or after it; deleting [at, at + count) makes references into it #REF! and moves
 * those after it (a range keeps whatever of it is left).
 */
export interface Shift { axis: "row" | "col"; at: number; count: number; kind: "insert" | "delete" }

export function shiftFormula(src: string, s: Shift): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < src.length && !(src[j] === '"' && src[j + 1] !== '"')) j += src[j] === '"' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    REF_RE.lastIndex = i;
    const m = REF_RE.exec(src);
    if (!m) { out += ch; i++; continue; }
    const a: Ref = { colAbs: m[1], col: COL(m[2]), rowAbs: m[3], row: Number(m[4]) - 1 };
    const b: Ref | null = m[5] !== undefined ? { colAbs: m[5], col: COL(m[6]), rowAbs: m[7], row: Number(m[8]) - 1 } : null;
    out += b ? shiftRange(a, b, s) : shiftOne(a, s);
    i += m[0].length;
  }
  return out;
}

function shiftOne(r: Ref, s: Shift): string {
  const key = s.axis === "row" ? "row" : "col";
  const v = r[key];
  if (s.kind === "insert") return fmtRef({ ...r, [key]: v >= s.at ? v + s.count : v });
  if (v >= s.at && v < s.at + s.count) return "#REF!";
  return fmtRef({ ...r, [key]: v >= s.at + s.count ? v - s.count : v });
}

function shiftRange(a: Ref, b: Ref, s: Shift): string {
  const key = s.axis === "row" ? "row" : "col";
  let lo = Math.min(a[key], b[key]), hi = Math.max(a[key], b[key]);
  if (s.kind === "insert") {
    if (lo >= s.at) lo += s.count;
    if (hi >= s.at) hi += s.count;
  } else {
    const end = s.at + s.count;
    const nlo = lo >= end ? lo - s.count : lo >= s.at ? s.at : lo;
    const nhi = hi >= end ? hi - s.count : hi >= s.at ? s.at - 1 : hi;
    if (nhi < nlo) return "#REF!";
    lo = nlo; hi = nhi;
  }
  const [first, second] = a[key] <= b[key] ? [a, b] : [b, a];
  return `${fmtRef({ ...first, [key]: lo })}:${fmtRef({ ...second, [key]: hi })}`;
}

function shiftAll(t: TableData, s: Shift) {
  for (const row of t.cells) for (const cell of row) if (cell?.formula) cell.formula = shiftFormula(cell.formula, s).slice(0, MAX_FORMULA_LENGTH);
}

// ---- structure -------------------------------------------------------------------------------------------

export const canAddRow = (t: TableData) => (rowsOf(t) + 1) * colsOf(t) <= MAX_TABLE_CELLS;
export const canAddCol = (t: TableData) => colsOf(t) + 1 <= MAX_TABLE_COLUMNS && rowsOf(t) * (colsOf(t) + 1) <= MAX_TABLE_CELLS;

/** A row inserted before row `at` (0..rows). Cells spanning across the gap grow over it. */
export function insertRow(t0: TableData, at: number): TableData {
  if (!canAddRow(t0)) return t0;
  const t = clone(t0);
  const cols = colsOf(t);
  const map = owners(t);
  const row: (TableCell | null)[] = [];
  for (let c = 0; c < cols; c++) {
    const o = at > 0 && at < rowsOf(t) ? ownerAt(t, at, c, map) : null;
    if (o && o.r < at) {
      // Grows only once per cell (its top-left column).
      if (o.c === c) o.cell.rowSpan = (o.cell.rowSpan ?? 1) + 1;
      row.push(null);
    } else row.push(emptyCell());
  }
  t.cells.splice(at, 0, row);
  if (t.headerRows && at < t.headerRows) t.headerRows++;
  shiftAll(t, { axis: "row", at, count: 1, kind: "insert" });
  return t;
}

/** A column inserted before column `at` (0..cols). */
export function insertCol(t0: TableData, at: number): TableData {
  if (!canAddCol(t0)) return t0;
  const t = clone(t0);
  const cols = colsOf(t);
  const map = owners(t);
  t.cells.forEach((row, r) => {
    const o = at > 0 && at < cols ? ownerAt(t, r, at, map) : null;
    if (o && o.c < at) {
      if (o.r === r) o.cell.colSpan = (o.cell.colSpan ?? 1) + 1;
      row.splice(at, 0, null);
    } else row.splice(at, 0, emptyCell());
  });
  if (t.colWidths) {
    const w = 1 / (cols + 1);
    const scaled = t.colWidths.map((x) => x * (1 - w));
    scaled.splice(at, 0, w);
    t.colWidths = scaled.map((x) => Math.round(x * 1e4) / 1e4);
  }
  if (t.headerCols && at < t.headerCols) t.headerCols++;
  shiftAll(t, { axis: "col", at, count: 1, kind: "insert" });
  return t;
}

/** Rows r1..r2 removed (never all of them). Cells reaching into them shrink; cells starting there move down. */
export function deleteRows(t0: TableData, r1: number, r2: number): TableData {
  const rows = rowsOf(t0);
  if (r1 < 0 || r2 >= rows || r2 < r1 || r2 - r1 + 1 >= rows) return t0;
  const t = clone(t0);
  const k = r2 - r1 + 1;
  t.cells.forEach((row, r) => row.forEach((cell, c) => {
    if (!cell) return;
    const rs = cell.rowSpan ?? 1;
    const end = r + rs - 1;
    if (end < r1 || r > r2) return;
    const overlap = Math.min(end, r2) - Math.max(r, r1) + 1;
    const left = rs - overlap;
    if (left <= 0) return; // removed with its rows
    if (left > 1) cell.rowSpan = left; else delete cell.rowSpan;
    if (r >= r1) { t.cells[r2 + 1][c] = cell; row[c] = null; }
  }));
  t.cells.splice(r1, k);
  if (t.headerRows) t.headerRows = Math.max(0, t.headerRows - Math.max(0, Math.min(t.headerRows, r2 + 1) - r1)) || undefined;
  if (!t.headerRows) delete t.headerRows;
  shiftAll(t, { axis: "row", at: r1, count: k, kind: "delete" });
  return t;
}

/** Columns c1..c2 removed (never all of them). */
export function deleteCols(t0: TableData, c1: number, c2: number): TableData {
  const cols = colsOf(t0);
  if (c1 < 0 || c2 >= cols || c2 < c1 || c2 - c1 + 1 >= cols) return t0;
  const t = clone(t0);
  const k = c2 - c1 + 1;
  t.cells.forEach((row) => row.forEach((cell, c) => {
    if (!cell) return;
    const cs = cell.colSpan ?? 1;
    const end = c + cs - 1;
    if (end < c1 || c > c2) return;
    const overlap = Math.min(end, c2) - Math.max(c, c1) + 1;
    const left = cs - overlap;
    if (left <= 0) return;
    if (left > 1) cell.colSpan = left; else delete cell.colSpan;
    if (c >= c1) { row[c2 + 1] = cell; row[c] = null; }
  }));
  for (const row of t.cells) row.splice(c1, k);
  if (t.colWidths) {
    const w = t.colWidths.filter((_, i) => i < c1 || i > c2);
    const sum = w.reduce((a, b) => a + b, 0);
    t.colWidths = w.map((x) => Math.round((x / sum) * 1e4) / 1e4);
  }
  if (t.headerCols) t.headerCols = Math.max(0, t.headerCols - Math.max(0, Math.min(t.headerCols, c2 + 1) - c1)) || undefined;
  if (!t.headerCols) delete t.headerCols;
  shiftAll(t, { axis: "col", at: c1, count: k, kind: "delete" });
  return t;
}

/** The cells of a rectangle as one: the top-left cell keeps its look; the others' text follows on new lines. */
export function mergeCells(t0: TableData, rect0: Rect): TableData {
  const rect = expandRect(t0, rect0);
  if (rect.r1 === rect.r2 && rect.c1 === rect.c2) return t0;
  const t = clone(t0);
  const first = t.cells[rect.r1][rect.c1]!;
  for (const [r, c] of cellsIn(t, rect)) {
    if (r === rect.r1 && c === rect.c1) continue;
    const cell = t.cells[r][c]!;
    if (cell.text.length) first.text = first.text.length ? [...first.text, { br: true }, ...cell.text] : cell.text;
    t.cells[r][c] = null;
  }
  for (let r = rect.r1; r <= rect.r2; r++) for (let c = rect.c1; c <= rect.c2; c++) if (r !== rect.r1 || c !== rect.c1) t.cells[r][c] = null;
  const rs = rect.r2 - rect.r1 + 1, cs = rect.c2 - rect.c1 + 1;
  if (rs > 1) first.rowSpan = rs; else delete first.rowSpan;
  if (cs > 1) first.colSpan = cs; else delete first.colSpan;
  return t;
}

/** Every merged cell in the rectangle back to single cells (new cells share its look, not its text). */
export function splitCells(t0: TableData, rect: Rect): TableData {
  const t = clone(t0);
  let changed = false;
  for (const [r, c] of cellsIn(t, expandRect(t, rect))) {
    const cell = t.cells[r][c]!;
    const rs = cell.rowSpan ?? 1, cs = cell.colSpan ?? 1;
    if (rs === 1 && cs === 1) continue;
    changed = true;
    delete cell.rowSpan; delete cell.colSpan;
    const { text: _t, formula: _f, ...look } = cell;
    void _t; void _f;
    for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) if (i || j) t.cells[r + i][c + j] = { ...structuredClone(look), text: [] };
  }
  return changed ? t : t0;
}

export const hasMerged = (t: TableData, rect: Rect) =>
  cellsIn(t, expandRect(t, rect)).some(([r, c]) => (t.cells[r][c]!.rowSpan ?? 1) > 1 || (t.cells[r][c]!.colSpan ?? 1) > 1);

// ---- contents and look -------------------------------------------------------------------------------------

/** Every cell of the rectangle changed by `fn` (on a copy). */
export function updateCells(t0: TableData, rect: Rect, fn: (cell: TableCell, r: number, c: number) => void): TableData {
  const t = clone(t0);
  for (const [r, c] of cellsIn(t, expandRect(t, rect))) fn(t.cells[r][c]!, r, c);
  return t;
}

export const clearCells = (t: TableData, rect: Rect) => updateCells(t, rect, (cell) => { cell.text = []; delete cell.formula; });

export type BorderPreset = "all" | "outer" | "inner" | "top" | "bottom" | "left" | "right" | "none";
type Side = "top" | "right" | "bottom" | "left";

/** Borders for the cells of a rectangle; "none" takes the cells' own borders away. */
export function setBorders(t0: TableData, rect0: Rect, preset: BorderPreset, border: CellBorder): TableData {
  const rect = expandRect(t0, rect0);
  return updateCells(t0, rect, (cell, r, c) => {
    const er = r + (cell.rowSpan ?? 1) - 1, ec = c + (cell.colSpan ?? 1) - 1;
    const edge: Record<Side, boolean> = { top: r === rect.r1, bottom: er === rect.r2, left: c === rect.c1, right: ec === rect.c2 };
    const b = { ...(cell.borders ?? {}) };
    const set = (side: Side) => { b[side] = { ...border }; };
    switch (preset) {
      case "none": delete cell.borders; return;
      case "all": (["top", "right", "bottom", "left"] as Side[]).forEach(set); break;
      case "outer": (["top", "right", "bottom", "left"] as Side[]).forEach((s) => { if (edge[s]) set(s); }); break;
      case "inner": (["top", "right", "bottom", "left"] as Side[]).forEach((s) => { if (!edge[s]) set(s); }); break;
      default: if (edge[preset]) set(preset);
    }
    if (Object.keys(b).length) cell.borders = b; else delete cell.borders;
  });
}

/** Column widths after moving the boundary right of column `i` by `delta` (a fraction of the table). */
export function resizeColumn(t: TableData, i: number, delta: number, min = 0.03): number[] {
  const cols = colsOf(t);
  const w = t.colWidths?.length === cols ? [...t.colWidths] : Array.from({ length: cols }, () => 1 / cols);
  if (i < 0 || i >= cols - 1) return w;
  const pair = w[i] + w[i + 1];
  const left = Math.min(pair - min, Math.max(min, w[i] + delta));
  w[i] = left;
  w[i + 1] = pair - left;
  return w.map((x) => Math.round(x * 1e4) / 1e4);
}

// ---- calculations (Word-style: a function over the cells above / left / below / right) -------------------

export const CALC_FUNCS = ["SUM", "AVERAGE", "MAX", "MIN", "COUNT"] as const;
export const CALC_DIRS = ["ABOVE", "LEFT", "BELOW", "RIGHT"] as const;
export type CalcFunc = (typeof CALC_FUNCS)[number];
export type CalcDir = (typeof CALC_DIRS)[number];

export const calcFormula = (fn: CalcFunc, dir: CalcDir) => `=${fn}(${dir})`;

/** "=SUM(ABOVE)" → { fn, dir }; anything else (a typed formula) → null. */
export function parseCalc(formula: string | undefined): { fn: CalcFunc; dir: CalcDir } | null {
  const m = /^=\s*([A-Z]+)\s*\(\s*([A-Z]+)\s*\)\s*$/i.exec(formula ?? "");
  if (!m) return null;
  const fn = m[1].toUpperCase(), dir = m[2].toUpperCase();
  return (CALC_FUNCS as readonly string[]).includes(fn) && (CALC_DIRS as readonly string[]).includes(dir)
    ? { fn: fn as CalcFunc, dir: dir as CalcDir } : null;
}

/** The cells in reading order (top-left positions), for Tab. */
export const cellOrder = (t: TableData): [number, number][] => cellsIn(t, { r1: 0, c1: 0, r2: rowsOf(t) - 1, c2: colsOf(t) - 1 });

/**
 * A cell's typed text, committed: "=…" that reads as a formula becomes the cell's formula (its text
 * cleared); anything else stays text (a "=…" that doesn't read stays as written, to be fixed).
 */
export function commitCellText(t: TableData, r: number, c: number, text: string, parse: (src: string) => unknown): TableData {
  const src = text.replace(/\r?\n/g, " ");
  const trimmed = src.trim();
  return updateCells(t, { r1: r, c1: c, r2: r, c2: c }, (cell) => {
    if (trimmed.startsWith("=") && trimmed.length > 1 && parse(trimmed)) {
      cell.formula = trimmed.slice(0, MAX_FORMULA_LENGTH);
      cell.text = [];
    } else {
      delete cell.formula;
      cell.text = trimmed ? [{ t: src.trim() }] : [];
    }
  });
}

/** The address text for a picked cell or range ("B2", "B2:B5"), merged cells by their top-left. */
export function addressOf(t: TableData, from: [number, number], to: [number, number], name: (r: number, c: number) => string): string {
  const a = ownerAt(t, from[0], from[1]), b = ownerAt(t, to[0], to[1]);
  const p = a ? [a.r, a.c] as const : from, q = b ? [b.r, b.c] as const : to;
  if (p[0] === q[0] && p[1] === q[1]) return name(p[0], p[1]);
  const r = rectOf([p[0], p[1]], [q[0], q[1]]);
  return `${name(r.r1, r.c1)}:${name(r.r2, r.c2)}`;
}

// ---- writing formulas in a cell -----------------------------------------------------------------------------

/** What the formula autocomplete offers: lib/doc/formula.ts's functions, then the directions. */
export const FORMULA_FUNCS = [
  "SUM", "AVERAGE", "MIN", "MAX", "COUNT", "ROUND", "IF", "COUNTA", "MEDIAN", "PRODUCT", "ROUNDUP", "ROUNDDOWN",
  "ABS", "SQRT", "MOD", "POWER", "AND", "OR", "NOT", "CONCAT",
] as const;
export type FormulaFunc = (typeof FORMULA_FUNCS)[number];

export interface Suggestion { kind: "func" | "dir"; name: string; insert: string }

/**
 * Autocomplete at the caret of a formula being typed: the word before the caret, where it starts,
 * and what fits it. Nothing after a number, an address or ")", or outside a formula.
 */
export function formulaSuggestions(text: string, caret: number): { start: number; word: string; items: Suggestion[] } | null {
  if (!text.trimStart().startsWith("=")) return null;
  const before = text.slice(0, caret);
  if (/"[^"]*$/.test(before.replace(/"[^"]*"/g, ""))) return null; // inside a string
  const word = /[A-Za-z]+$/.exec(before)?.[0] ?? "";
  const start = caret - word.length;
  const prev = before.slice(0, start);
  if (!/(^\s*=|[=(,+\-*/^&<>:%\s])$/.test(prev)) return null;
  if (/^[A-Za-z]{1,2}$/.test(word) && /^\$?\d/.test(text.slice(caret))) return null; // an address being typed
  const up = word.toUpperCase();
  const items: Suggestion[] = [
    ...FORMULA_FUNCS.filter((f) => f.startsWith(up)).map((f): Suggestion => ({ kind: "func", name: f, insert: `${f}(` })),
    ...CALC_DIRS.filter((d) => d.startsWith(up)).map((d): Suggestion => ({ kind: "dir", name: d, insert: d })),
  ];
  return items.length ? { start, word, items } : null;
}

/** A total row at the bottom: =SUM(ABOVE) under every column with numbers, `label` in the first if it has none. */
export function addTotalRow(t0: TableData, label: string, isNumber: (cell: TableCell) => boolean): TableData {
  if (!canAddRow(t0)) return t0;
  const rows = rowsOf(t0), cols = colsOf(t0);
  const hr = t0.headerRows ?? 0;
  const numeric = Array.from({ length: cols }, (_, c) => {
    for (let r = hr; r < rows; r++) { const cell = t0.cells[r][c]; if (cell && isNumber(cell)) return true; }
    return false;
  });
  const t = insertRow(t0, rows);
  t.cells[rows] = t.cells[rows].map((cell, c) => {
    if (!cell) return cell;
    if (numeric[c]) return { ...cell, formula: calcFormula("SUM", "ABOVE"), text: [] };
    if (c === 0) return { ...cell, text: [{ t: label }] };
    return cell;
  });
  return t;
}
