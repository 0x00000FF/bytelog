import { Fragment, type Node as PMNode } from "prosemirror-model";
import { NodeSelection, Selection, TextSelection, type EditorState, type Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { MAX_BLOCKS_PER_ROW, MAX_ROW_SPAN, newId } from "../../lib/doc/schema";
import { fixLayout, groupsOf, type RowShape } from "./layout";
import { schema, TEXT_BLOCKS } from "./schema";
import { newTable } from "./table/model";

/**
 * Block-level editing: where the caret's block is, moving blocks between rows (beside another,
 * into the free column beside a tall block, out to a row of their own), inserting, deleting,
 * turning one kind into another and moving the focus block by block.
 */

const n = schema.nodes;

export interface BlockLoc {
  rowIndex: number;
  rowPos: number;
  row: PMNode;
  blockIndex: number;
  blockPos: number;
  block: PMNode;
}

/** Every block in reading order (rows top to bottom, blocks left to right). */
export function allBlocks(doc: PMNode): BlockLoc[] {
  const out: BlockLoc[] = [];
  doc.forEach((row, rowPos, rowIndex) => {
    row.forEach((block, offset, blockIndex) => out.push({ rowIndex, rowPos, row, blockIndex, blockPos: rowPos + 1 + offset, block }));
  });
  return out;
}

export function blockAt(doc: PMNode, rowIndex: number, blockIndex: number): BlockLoc | null {
  if (rowIndex < 0 || rowIndex >= doc.childCount) return null;
  let rowPos = 0;
  for (let i = 0; i < rowIndex; i++) rowPos += doc.child(i).nodeSize;
  const row = doc.child(rowIndex);
  if (blockIndex < 0 || blockIndex >= row.childCount) return null;
  let blockPos = rowPos + 1;
  for (let i = 0; i < blockIndex; i++) blockPos += row.child(i).nodeSize;
  return { rowIndex, rowPos, row, blockIndex, blockPos, block: row.child(blockIndex) };
}

/** The block a position is in. */
export function locAt(doc: PMNode, pos: number): BlockLoc | null {
  const $pos = doc.resolve(Math.min(Math.max(pos, 0), doc.content.size));
  if ($pos.depth >= 2) return blockAt(doc, $pos.index(0), $pos.index(1));
  if ($pos.depth === 1) {
    const after = $pos.nodeAfter;
    return after ? blockAt(doc, $pos.index(0), $pos.index(1)) : null;
  }
  return null;
}

/** The block of the selection (the selected block, or the caret's). */
export function currentBlock(state: EditorState): BlockLoc | null {
  const sel = state.selection;
  if (sel instanceof NodeSelection && sel.$from.depth === 1) return blockAt(state.doc, sel.$from.index(0), sel.$from.index(1));
  return locAt(state.doc, sel.from);
}

export const blockById = (doc: PMNode, id: string) => allBlocks(doc).find((b) => b.block.attrs.id === id) ?? null;

// ---- rows as arrays --------------------------------------------------------------------------------

const rowsOf = (doc: PMNode) => { const out: PMNode[] = []; doc.forEach((r) => out.push(r)); return out; };
const makeRow = (attrs: Record<string, unknown>, blocks: PMNode[]) => n.row.create(attrs, blocks);
const shapesOf = (rows: PMNode[]): RowShape[] => rows.map((r) => ({ n: r.childCount, spans: r.attrs.spans, widths: r.attrs.widths }));

/** Rows whose spans fit together as they are (nothing for fixLayout to cut). */
export function layoutValid(rows: PMNode[]): boolean {
  const shapes = shapesOf(rows);
  const fixed = fixLayout(shapes);
  return shapes.every((s, i) => JSON.stringify(s.spans ?? null) === JSON.stringify(fixed[i].spans));
}

/** Replaces the document's rows, touching only the ones that changed. */
export function setRows(tr: Transaction, rows: PMNode[]): Transaction {
  const old = rowsOf(tr.doc);
  let s = 0;
  while (s < old.length && s < rows.length && old[s] === rows[s]) s++;
  let e = 0;
  while (e < old.length - s && e < rows.length - s && old[old.length - 1 - e] === rows[rows.length - 1 - e]) e++;
  let from = 0;
  for (let i = 0; i < s; i++) from += old[i].nodeSize;
  let to = from;
  for (let i = s; i < old.length - e; i++) to += old[i].nodeSize;
  return tr.replaceWith(from, to, Fragment.from(rows.slice(s, rows.length - e)));
}

/** Where the group of rows containing row `i` starts and ends, and the spans of its first row. */
function groupOfRow(rows: PMNode[], i: number) {
  return groupsOf(shapesOf(rows)).find((g) => i >= g.start && i < g.end)!;
}

/** Removes a block; a covered row that empties shrinks the spans that covered it. */
function removeFrom(rows: PMNode[], ri: number, bi: number): { rows: PMNode[]; rowRemoved: boolean } {
  const out = [...rows];
  const row = out[ri];
  if (row.childCount > 1) {
    const blocks: PMNode[] = [];
    row.forEach((b, _, i) => { if (i !== bi) blocks.push(b); });
    const spans = row.attrs.spans as number[] | null;
    out[ri] = makeRow({ ...row.attrs, widths: null, spans: spans ? spans.filter((_, i) => i !== bi) : null }, blocks);
    return { rows: out, rowRemoved: false };
  }
  const g = groupOfRow(rows, ri);
  if (g.spans && ri > g.start) {
    const rel = ri - g.start;
    const first = out[g.start];
    out[g.start] = makeRow({ ...first.attrs, spans: g.spans.map((s) => (s > rel ? s - 1 : s)) }, contentOf(first));
  }
  out.splice(ri, 1);
  return { rows: out, rowRemoved: true };
}
/** The rows without a block (spans shrink where needed). */
export const withoutBlock = (doc: PMNode, loc: BlockLoc) => removeFrom(rowsOf(doc), loc.rowIndex, loc.blockIndex).rows;

const contentOf = (row: PMNode) => { const out: PMNode[] = []; row.forEach((b) => out.push(b)); return out; };

// ---- drop targets ------------------------------------------------------------------------------------

export type Target =
  /** A row of its own before row `index` (0..rows) */
  | { kind: "row"; index: number }
  /** Into row `row`, before its block `index` */
  | { kind: "beside"; row: number; index: number }
  /** A new row in a group (first row `start`) at relative position `at` (1..height), in the free column beside its tall blocks */
  | { kind: "stack"; start: number; at: number };

function insertAt(rows: PMNode[], t: Target, block: PMNode): PMNode[] | null {
  const out = [...rows];
  if (t.kind === "row") {
    out.splice(t.index, 0, makeRow({ id: newId() }, [block]));
    return out;
  }
  if (t.kind === "beside") {
    const row = out[t.row];
    if (!row || row.childCount >= MAX_BLOCKS_PER_ROW) return null;
    const blocks = contentOf(row);
    blocks.splice(t.index, 0, block);
    const spans = row.attrs.spans as number[] | null;
    out[t.row] = makeRow({ ...row.attrs, widths: null, spans: spans ? [...spans.slice(0, t.index), 1, ...spans.slice(t.index)] : null }, blocks);
    return out;
  }
  const first = out[t.start];
  const spans = first?.attrs.spans as number[] | null;
  if (!spans) return null;
  // The blocks that reach the new row grow by one (within the limit).
  if (spans.some((s) => s >= t.at && s + 1 > MAX_ROW_SPAN)) return null;
  out[t.start] = makeRow({ ...first.attrs, spans: spans.map((s) => (s >= t.at ? s + 1 : s)) }, contentOf(first));
  out.splice(t.start + t.at, 0, makeRow({ id: newId() }, [block]));
  return out;
}

/** The rows after moving the block at (ri, bi) to a target given in the current rows; null when it doesn't fit. */
export function movedRows(doc: PMNode, ri: number, bi: number, t: Target): PMNode[] | null {
  const rows = rowsOf(doc);
  const block = rows[ri]?.maybeChild(bi);
  if (!block) return null;
  if (t.kind === "beside" && t.row === ri && (t.index === bi || t.index === bi + 1)) return null;
  if (t.kind === "row" && rows[ri].childCount === 1 && (t.index === ri || t.index === ri + 1)) {
    // Already a row of its own there (unless it sits beside a tall block).
    const g = groupOfRow(rows, ri);
    if (g.end - g.start === 1) return null;
  }
  const { rows: rest, rowRemoved } = removeFrom(rows, ri, bi);
  let target: Target = t;
  if (t.kind === "row") target = { kind: "row", index: rowRemoved && t.index > ri ? t.index - 1 : t.index };
  else if (t.kind === "beside") {
    if (rowRemoved && t.row === ri) return null;
    target = {
      kind: "beside",
      row: rowRemoved && t.row > ri ? t.row - 1 : t.row,
      index: !rowRemoved && t.row === ri && t.index > bi ? t.index - 1 : t.index,
    };
  } else {
    const inGroup = ri > t.start && ri < t.start + 1 + MAX_ROW_SPAN;
    target = {
      kind: "stack",
      start: rowRemoved && ri < t.start ? t.start - 1 : t.start,
      at: rowRemoved && inGroup && ri - t.start < t.at ? t.at - 1 : t.at,
    };
  }
  const out = insertAt(rest, target, block);
  return out && layoutValid(out) ? out : null;
}

/** The rows with a new block inserted at a target; null when it doesn't fit. */
export function insertedRows(doc: PMNode, t: Target, block: PMNode): PMNode[] | null {
  const out = insertAt(rowsOf(doc), t, block);
  return out && layoutValid(out) ? out : null;
}

/** Where a block lands after a move: select it (its start for text). */
export function selectBlockById(tr: Transaction, id: string, at: "start" | "end" = "start"): Transaction {
  const loc = blockById(tr.doc, id);
  if (!loc) return tr;
  return tr.setSelection(selectionIn(tr.doc, loc, at)).scrollIntoView();
}

/** A selection inside a block: the caret in its first/last text, or the block itself. */
export function selectionIn(doc: PMNode, loc: BlockLoc, at: "start" | "end"): Selection {
  const { block, blockPos } = loc;
  if (block.isTextblock) return TextSelection.create(doc, at === "start" ? blockPos + 1 : blockPos + block.nodeSize - 1);
  if (block.type === n.list) {
    if (at === "start") return TextSelection.create(doc, blockPos + 2);
    return TextSelection.create(doc, blockPos + block.nodeSize - 2);
  }
  if (block.type === n.code_block) {
    const code = block.firstChild!;
    return TextSelection.create(doc, at === "start" ? blockPos + 2 : blockPos + 1 + code.nodeSize - 1);
  }
  if (block.type === n.image || block.type === n.video) {
    const cap = block.firstChild!;
    return TextSelection.create(doc, at === "start" ? blockPos + 2 : blockPos + 1 + cap.nodeSize - 1);
  }
  return NodeSelection.create(doc, blockPos);
}

// ---- block operations ----------------------------------------------------------------------------------

export type Dispatch = (tr: Transaction) => void;

export function moveBlock(state: EditorState, dispatch: Dispatch, loc: BlockLoc, t: Target): boolean {
  const rows = movedRows(state.doc, loc.rowIndex, loc.blockIndex, t);
  if (!rows) return false;
  const tr = setRows(state.tr, rows);
  dispatch(selectBlockById(tr, loc.block.attrs.id as string, "start"));
  return true;
}

/** Alt+Shift+↑/↓: out of a shared row into its own row above/below; a row of its own swaps with its neighbour group. */
export function moveVertical(state: EditorState, dispatch: Dispatch, dir: -1 | 1): boolean {
  const loc = currentBlock(state);
  if (!loc) return false;
  const rows = rowsOf(state.doc);
  const groups = groupsOf(shapesOf(rows));
  const g = groups.findIndex((x) => loc.rowIndex >= x.start && loc.rowIndex < x.end);
  const group = groups[g];
  const alone = loc.row.childCount === 1 && group.end - group.start === 1;
  let t: Target | null;
  if (!alone) t = { kind: "row", index: dir < 0 ? group.start : group.end };
  else if (dir < 0) t = g > 0 ? { kind: "row", index: groups[g - 1].start } : null;
  else t = g < groups.length - 1 ? { kind: "row", index: groups[g + 1].end } : null;
  return t ? moveBlock(state, dispatch, loc, t) : false;
}

/** Alt+Shift+←/→: swap with the neighbour in the row. */
export function moveHorizontal(state: EditorState, dispatch: Dispatch, dir: -1 | 1): boolean {
  const loc = currentBlock(state);
  if (!loc) return false;
  const to = loc.blockIndex + dir;
  if (to < 0 || to >= loc.row.childCount) return false;
  return moveBlock(state, dispatch, loc, { kind: "beside", row: loc.rowIndex, index: dir > 0 ? to + 1 : to });
}

/** Menu: put the block beside the previous row's blocks (its last row), if there is room. */
export function besidePrevious(state: EditorState, loc: BlockLoc): Target | null {
  if (loc.rowIndex === 0 && loc.blockIndex === 0) return null;
  if (loc.blockIndex > 0) return null;
  const prev = state.doc.child(loc.rowIndex - 1);
  const t: Target = { kind: "beside", row: loc.rowIndex - 1, index: prev.childCount };
  return movedRows(state.doc, loc.rowIndex, loc.blockIndex, t) ? t : null;
}

/** Menu: out of a shared row into one of its own below. */
export function ownRow(state: EditorState, loc: BlockLoc): Target | null {
  const g = groupOfRow(rowsOf(state.doc), loc.rowIndex);
  // Already alone in a row of its own (not beside a tall block).
  if (loc.row.childCount === 1 && g.end - g.start === 1) return null;
  const t: Target = { kind: "row", index: g.end };
  return movedRows(state.doc, loc.rowIndex, loc.blockIndex, t) ? t : null;
}

/** Spans of the block's row with this block one row taller / back to one row; null when not possible. */
export function spanChange(state: EditorState, loc: BlockLoc, to: number): PMNode[] | null {
  const rows = rowsOf(state.doc);
  const g = groupOfRow(rows, loc.rowIndex);
  if (loc.rowIndex !== g.start || to < 1 || to > MAX_ROW_SPAN) return null;
  const spans = (loc.row.attrs.spans as number[] | null) ?? contentOf(loc.row).map(() => 1);
  if (spans[loc.blockIndex] === to) return null;
  const next = spans.map((s, i) => (i === loc.blockIndex ? to : s));
  const out = [...rows];
  out[loc.rowIndex] = makeRow({ ...loc.row.attrs, spans: next.every((s) => s === 1) ? null : next }, contentOf(loc.row));
  return layoutValid(out) ? out : null;
}
export const spanOf = (loc: BlockLoc) => ((loc.row.attrs.spans as number[] | null)?.[loc.blockIndex] ?? 1);

export function deleteBlock(state: EditorState, dispatch: Dispatch, loc: BlockLoc, focus: "prev" | "next" = "prev"): boolean {
  const order = allBlocks(state.doc);
  const i = order.findIndex((b) => b.blockPos === loc.blockPos);
  const neighbour = focus === "prev" ? order[i - 1] ?? order[i + 1] : order[i + 1] ?? order[i - 1];
  let tr = state.tr;
  if (order.length === 1) {
    // The last block: an empty paragraph instead.
    tr = setRows(tr, [makeRow({ id: loc.row.attrs.id }, [n.paragraph.create({ id: newId() })])]);
    tr.setSelection(TextSelection.create(tr.doc, 2));
  } else {
    const { rows } = removeFrom(rowsOf(state.doc), loc.rowIndex, loc.blockIndex);
    tr = setRows(tr, rows);
    const id = neighbour.block.attrs.id as string;
    selectBlockById(tr, id, neighbour === order[i - 1] ? "end" : "start");
  }
  dispatch(tr.scrollIntoView());
  return true;
}

export function duplicateBlock(state: EditorState, dispatch: Dispatch, loc: BlockLoc): boolean {
  const copy = loc.block.type.create({ ...loc.block.attrs, id: newId() }, loc.block.content, loc.block.marks);
  const g = groupOfRow(rowsOf(state.doc), loc.rowIndex);
  const rows = insertedRows(state.doc, { kind: "row", index: g.end }, copy);
  if (!rows) return false;
  dispatch(selectBlockById(setRows(state.tr, rows), copy.attrs.id as string, "start"));
  return true;
}

/** A new block of a kind, empty. */
export function newBlock(kind: InsertKind): PMNode {
  const id = newId();
  const cap = () => n.caption.create();
  switch (kind) {
    case "paragraph": return n.paragraph.create({ id });
    case "heading2": case "heading3": case "heading4": return n.heading.create({ id, level: Number(kind.slice(-1)) });
    case "quote": return n.quote.create({ id });
    case "bullet": case "ordered": return n.list.create({ id, ordered: kind === "ordered" }, n.list_item.create());
    case "divider": return n.divider.create({ id });
    case "code": return n.code_block.create({ id }, [n.code_text.create(), cap()]);
    case "table": return n.table.create({ id, table: newTable() }, cap());
    case "math": return n.math.create({ id });
  }
}
/** A new block of an editor plugin, with the data its manifest starts from. */
export function newPluginBlock(plugin: string, block: string, initial: Record<string, unknown>): PMNode {
  return n.plugin.create({ id: newId(), plugin, block, v: 1, data: structuredClone(initial), fallback: "" });
}
export type InsertKind = "paragraph" | "heading2" | "heading3" | "heading4" | "quote" | "bullet" | "ordered" | "divider" | "code" | "table" | "math";

/** Inserts a block at a target (or below the current block's group) and puts the caret in it. */
export function insertBlock(state: EditorState, dispatch: Dispatch, block: PMNode, t?: Target, replaceEmpty = true): boolean {
  const loc = currentBlock(state);
  // An empty paragraph where the caret is: the new block takes its place.
  if (!t && replaceEmpty && loc && loc.block.type === n.paragraph && loc.block.content.size === 0) {
    const tr = state.tr.replaceWith(loc.blockPos, loc.blockPos + loc.block.nodeSize, block);
    dispatch(selectBlockById(tr, block.attrs.id as string, "start"));
    return true;
  }
  const target = t ?? (loc ? { kind: "row" as const, index: groupOfRow(rowsOf(state.doc), loc.rowIndex).end } : { kind: "row" as const, index: state.doc.childCount });
  const rows = insertedRows(state.doc, target, block);
  if (!rows) return false;
  dispatch(selectBlockById(setRows(state.tr, rows), block.attrs.id as string, "start"));
  return true;
}

// ---- turning one kind into another ------------------------------------------------------------------------

export type TurnKind = "paragraph" | "heading2" | "heading3" | "heading4" | "quote" | "bullet" | "ordered" | "code";

/** The block's inline content as lines (hard breaks split them), for lists. */
function linesOf(block: PMNode): PMNode[][] {
  const lines: PMNode[][] = [[]];
  block.forEach((x) => { if (x.type === n.hard_break) lines.push([]); else lines[lines.length - 1].push(x); });
  return lines;
}

export const kindOf = (block: PMNode): TurnKind | null => {
  if (block.type === n.paragraph) return "paragraph";
  if (block.type === n.heading) return `heading${block.attrs.level}` as TurnKind;
  if (block.type === n.quote) return "quote";
  if (block.type === n.list) return block.attrs.ordered ? "ordered" : "bullet";
  if (block.type === n.code_block) return "code";
  return null;
};

export function turnInto(state: EditorState, dispatch: Dispatch, loc: BlockLoc, kind: TurnKind): boolean {
  const { block } = loc;
  const from = kindOf(block);
  if (!from || from === kind) return false;
  const id = block.attrs.id as string;
  // Inline content of the source, as one run with breaks.
  let inline: PMNode[] = [];
  if (TEXT_BLOCKS.has(block.type.name)) block.forEach((x) => inline.push(x));
  else if (block.type === n.list) {
    block.forEach((li, _, i) => { if (i > 0) inline.push(n.hard_break.create()); li.forEach((x) => inline.push(x)); });
  } else if (block.type === n.code_block) {
    const text = block.firstChild!.textContent;
    inline = text.split("\n").flatMap((line, i) => [...(i > 0 ? [n.hard_break.create()] : []), ...(line ? [schema.text(line)] : [])]);
  }
  let next: PMNode;
  if (kind === "paragraph") next = n.paragraph.create({ id }, inline);
  else if (kind === "quote") next = n.quote.create({ id }, inline);
  else if (kind.startsWith("heading")) next = n.heading.create({ id, level: Number(kind.slice(-1)) }, inline);
  else if (kind === "bullet" || kind === "ordered") {
    const ordered = kind === "ordered";
    if (block.type === n.list) next = n.list.create({ id, ordered }, block.content);
    else {
      const tmp = n.paragraph.create(null, inline);
      next = n.list.create({ id, ordered }, linesOf(tmp).map((line) => n.list_item.create(null, line)));
    }
  } else {
    const text = block.type === n.list
      ? (() => { const out: string[] = []; block.forEach((li) => out.push(textWithBreaks(li))); return out.join("\n"); })()
      : textWithBreaks(n.paragraph.create(null, inline));
    next = n.code_block.create({ id }, [n.code_text.create(null, text ? schema.text(text) : null), n.caption.create()]);
  }
  const tr = state.tr.replaceWith(loc.blockPos, loc.blockPos + block.nodeSize, next);
  dispatch(selectBlockById(tr, id, "end"));
  return true;
}
const textWithBreaks = (node: PMNode) => { let s = ""; node.forEach((x) => { s += x.type === n.hard_break ? "\n" : x.isText ? x.text : ""; }); return s; };

// ---- focus --------------------------------------------------------------------------------------------

/** Moves the focus to another block (reading order); node views with their own inputs take it themselves. */
export function focusBlock(view: EditorView, loc: BlockLoc, at: "start" | "end", focusers: Map<string, (at: "start" | "end") => void>): void {
  const custom = focusers.get(loc.block.attrs.id as string);
  if (custom) {
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, loc.blockPos)).scrollIntoView());
    custom(at);
    return;
  }
  view.focus();
  view.dispatch(view.state.tr.setSelection(selectionIn(view.state.doc, loc, at)).scrollIntoView());
}

export function focusSibling(view: EditorView, dir: -1 | 1, focusers: Map<string, (at: "start" | "end") => void>, from?: BlockLoc | null): boolean {
  const loc = from ?? currentBlock(view.state);
  if (!loc) return false;
  const order = allBlocks(view.state.doc);
  const i = order.findIndex((b) => b.blockPos === loc.blockPos);
  const target = order[i + dir];
  if (!target) return true;
  focusBlock(view, target, dir < 0 ? "start" : "end", focusers);
  return true;
}

/** Ctrl+Enter: a new paragraph below (the text after the caret goes along), in a row of its own. */
export function newBlockBelow(state: EditorState, dispatch: Dispatch, from?: BlockLoc | null): boolean {
  const loc = from ?? currentBlock(state);
  if (!loc) return false;
  const para = n.paragraph.create({ id: newId() });
  const rows = rowsOf(state.doc);
  const g = groupOfRow(rows, loc.rowIndex);
  const { block, blockPos } = loc;
  const sel = state.selection;
  // Split a paragraph, heading or quote at the caret: the rest starts the new block.
  if (TEXT_BLOCKS.has(block.type.name) && sel.empty && sel.from > blockPos && sel.from < blockPos + block.nodeSize - 1) {
    const offset = sel.from - blockPos - 1;
    const head = block.cut(0, offset);
    const tail = block.content.cut(offset);
    const next = (block.type === n.heading ? n.paragraph : block.type).create({ id: newId() }, tail);
    const out = [...rows];
    out[loc.rowIndex] = makeRow(loc.row.attrs, contentOf(loc.row).map((b, i) => (i === loc.blockIndex ? head : b)));
    out.splice(g.end, 0, makeRow({ id: newId() }, [next]));
    dispatch(selectBlockById(setRows(state.tr, out), next.attrs.id as string, "start"));
    return true;
  }
  const out = [...rows];
  out.splice(g.end, 0, makeRow({ id: newId() }, [para]));
  dispatch(selectBlockById(setRows(state.tr, out), para.attrs.id as string, "start"));
  return true;
}
