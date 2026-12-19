import { MAX_BLOCKS_PER_ROW, MAX_ROW_SPAN } from "../../lib/doc/schema";

/**
 * Row layout without the blocks: how many blocks a row has, and its spans and widths. The editor
 * keeps every document valid for `layoutGroups` (lib/doc/schema.ts) by running `fixLayout` after
 * each change, and places blocks on one grid with `placements`.
 */
export interface RowShape {
  n: number;
  spans?: number[] | null;
  widths?: number[] | null;
}
export interface RowLayout {
  spans: number[] | null;
  widths: number[] | null;
}

const validSpans = (s: unknown, n: number): s is number[] =>
  Array.isArray(s) && s.length === n && s.every((x) => Number.isInteger(x) && x >= 1 && x <= MAX_ROW_SPAN);

const validWidths = (w: unknown, n: number): w is number[] =>
  Array.isArray(w) && w.length === n && n > 1 && w.every((x) => typeof x === "number" && Number.isFinite(x) && x > 0);

/** Widths as fractions that add up to 1 (or null for equal columns). */
export function normalWidths(w: number[]): number[] | null {
  const sum = w.reduce((a, b) => a + b, 0);
  const out = w.map((x) => Math.round((x / sum) * 1e4) / 1e4);
  return out.every((x) => Math.abs(x - out[0]) < 1e-3) ? null : out;
}

/**
 * Spans and widths that fit together: spans are clamped to the end of the document, and a group
 * stops at the first covered row whose block count doesn't match its free columns (its spans are
 * cut there). Covered rows lose their own spans and widths.
 */
export function fixLayout(rows: RowShape[]): RowLayout[] {
  const out: RowLayout[] = rows.map((r) => ({
    spans: validSpans(r.spans, r.n) ? [...r.spans] : null,
    widths: validWidths(r.widths, r.n) ? normalWidths(r.widths) : null,
  }));
  let i = 0;
  while (i < rows.length) {
    let spans = out[i].spans;
    if (!spans || spans.every((s) => s === 1)) { out[i].spans = null; i++; continue; }
    spans = spans.map((s) => Math.min(s, rows.length - i));
    const height = Math.max(...spans);
    for (let r = 1; r < height; r++) {
      const free = spans.filter((s) => s <= r).length;
      if (free === 0 || rows[i + r].n !== free) { spans = spans.map((s) => Math.min(s, r)); break; }
    }
    const h = Math.max(...spans);
    out[i].spans = h > 1 ? spans : null;
    for (let r = 1; r < h; r++) out[i + r] = { spans: null, widths: null };
    i += h;
  }
  return out;
}

/** The editor's grid: this many tracks across, so 1, 2 or 3 columns of any widths line up. */
export const GRID_TRACKS = 60;

export interface Placement {
  /** 1-based grid lines */
  colStart: number;
  colEnd: number;
  rowStart: number;
  rowSpan: number;
  /** Where a group's columns are (first row of a group: its own columns, else the free ones). */
  column: number;
  columns: number;
}

/** Grid placement of every block, row by row, for rows already fixed by `fixLayout`. */
export function placements(rows: RowShape[], layout: RowLayout[] = fixLayout(rows)): Placement[][] {
  const out: Placement[][] = [];
  let i = 0;
  while (i < rows.length) {
    const n = Math.min(rows[i].n, MAX_BLOCKS_PER_ROW);
    const widths = layout[i].widths ?? Array.from({ length: n }, () => 1 / n);
    const lines = [0];
    let acc = 0;
    for (let c = 0; c < n; c++) {
      acc += widths[c];
      lines.push(c === n - 1 ? GRID_TRACKS : Math.max(lines[c] + 1, Math.min(GRID_TRACKS - (n - 1 - c), Math.round(acc * GRID_TRACKS))));
    }
    const spans = layout[i].spans ?? Array.from({ length: n }, () => 1);
    const height = Math.max(...spans);
    for (let r = 0; r < height; r++) {
      const cols = r === 0 ? spans.map((_, c) => c) : spans.map((s, c) => (s > r ? -1 : c)).filter((c) => c >= 0);
      out.push(cols.slice(0, rows[i + r].n).map((c) => ({
        colStart: lines[c] + 1,
        colEnd: lines[c + 1] + 1,
        rowStart: i + r + 1,
        rowSpan: r === 0 ? spans[c] : 1,
        column: c,
        columns: n,
      })));
    }
    i += height;
  }
  return out;
}

/** Rows of each group: [first, end) indexes, for drop targets and moves. */
export function groupsOf(rows: RowShape[], layout: RowLayout[] = fixLayout(rows)): { start: number; end: number; spans: number[] | null }[] {
  const out: { start: number; end: number; spans: number[] | null }[] = [];
  let i = 0;
  while (i < rows.length) {
    const spans = layout[i].spans;
    const h = spans ? Math.max(...spans) : 1;
    out.push({ start: i, end: i + h, spans });
    i += h;
  }
  return out;
}
