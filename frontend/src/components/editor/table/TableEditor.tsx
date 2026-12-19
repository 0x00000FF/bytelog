"use client";

import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { cellStyle } from "@/components/doc/DocTable";
import { Select } from "@/components/Select";
import {
  Icon, faAlignCenter, faAlignLeft, faAlignRight, faArrowsDownToLine, faArrowsUpToLine, faBan, faBorderAll, faCompress,
  faEllipsis, faFillDrip, faGripLines, faHeading, faObjectGroup, faObjectUngroup, faTableCells, faTableColumns, faTableList, faTrash,
} from "@/components/icons";
import { evaluateTable, formatValue, isError, parseFormula, readNumber } from "@/lib/doc/formula";
import { MAX_FORMULA_LENGTH, SHADES, inlineText, type CellBorder, type NumberFormat, type Shade, type TableCell } from "@/lib/doc/schema";
import { borderCss, shadeBg, shadeFg } from "@/lib/doc/table-style";
import { InlineEditor, InlineView, type InlineEditorHandle, type RefNumber } from "../inline";
import { Menu, SubForm, type Anchor, type MenuItem } from "../popovers";
import {
  CALC_DIRS, CALC_FUNCS, calcFormula, canAddCol, canAddRow, cellOrder, colsOf, deleteCols, deleteRows, expandRect, hasMerged,
  insertCol, insertRow, mergeCells, ownerAt, owners, parseCalc, rectOf, resizeColumn, rowsOf, sanitizeShade, setBorders,
  splitCells, updateCells, type BorderPreset, type Rect, type TableData,
} from "./model";
import "@/styles/doc.css";
import "@/styles/editor-table.css";

export interface TableHost { undo(): void; redo(): void; focusPrev(): void; focusNext(): void; newBlockAfter(): void; deleteBlock(): void }
export interface TableEditorHandle { focus(at?: "start" | "end"): void }

/** The table look helpers live in lib/doc/table-style (shared with the page). */
export { shadeBg, shadeFg };

type CaretAt = "start" | "end" | "all" | { x: number; y: number };
type Pop =
  | { kind: "structure" | "shade" | "border" }
  | { kind: "menu"; anchor: Anchor }
  | { kind: "calc"; anchor: Anchor; r: number; c: number };

const CURRENCIES = ["KRW", "USD", "EUR", "JPY", "CNY", "GBP", "CAD", "AUD", "CHF", "HKD", "SGD", "TWD", "INR", "VND", "THB"];

/**
 * A table as in a word processor: it looks as it will on the page (DocTable's markup and
 * classes), a click puts the caret in a cell (an inline editor with marks, links and citations),
 * Tab moves between cells, a drag or Shift+click selects a range for the toolbar and the cell menu
 * (right-click). Calculations are Word-style ("sum of the cells above"); a calculated cell shows
 * its result with a small ∑. Every change goes to `onChange` as a whole table.
 */
export function TableEditor({ value, onChange, refNumber, host, handleRef }: {
  value: TableData;
  onChange: (next: TableData) => void;
  refNumber: RefNumber;
  host: TableHost;
  handleRef?: React.Ref<TableEditorHandle>;
}) {
  const { m, fmt, locale } = useI18n();
  const t = m.editorTable;
  const rows = rowsOf(value), cols = colsOf(value);
  const map = useMemo(() => owners(value), [value]);
  const results = useMemo(() => evaluateTable({ id: "", type: "table", ...value }), [value]);

  const latest = useRef({ value, onChange, host });
  useEffect(() => { latest.current = { value, onChange, host }; });
  const change = useCallback((next: TableData) => { if (next !== latest.current.value) latest.current.onChange(next); }, []);

  const root = useRef<HTMLDivElement>(null);
  const tableEl = useRef<HTMLTableElement>(null);
  const editor = useRef<InlineEditorHandle>(null);
  const caret = useRef<CaretAt | null>(null);

  const [activeRaw, setActive] = useState<{ r: number; c: number } | null>(null);
  const [range, setRange] = useState<Rect | null>(null);
  const [focused, setFocused] = useState(false);
  const [pop, setPop] = useState<Pop | null>(null);

  /** Where a cell's editor puts the caret when it mounts (it does that itself, before the next key). */
  const [mountAt, setMountAt] = useState<"start" | "end" | "all" | null>(null);
  const cur = activeRaw ? ownerAt(value, Math.min(activeRaw.r, rows - 1), Math.min(activeRaw.c, cols - 1), map) : null;
  const sel: Rect | null = range ? expandRect(value, range, map)
    : cur ? { r1: cur.r, c1: cur.c, r2: cur.r + (cur.cell.rowSpan ?? 1) - 1, c2: cur.c + (cur.cell.colSpan ?? 1) - 1 } : null;
  const many = !!range && !!sel && (sel.r1 !== sel.r2 || sel.c1 !== sel.c2) && !(cur && sel.r1 === cur.r && sel.c1 === cur.c
    && sel.r2 === cur.r + (cur.cell.rowSpan ?? 1) - 1 && sel.c2 === cur.c + (cur.cell.colSpan ?? 1) - 1);

  const cellEl = (r: number, c: number) => root.current?.querySelector<HTMLElement>(`[data-rc="${r},${c}"]`) ?? null;

  /** Puts the caret in a cell (a calculated cell takes the focus itself). */
  const enter = useCallback((r: number, c: number, at: CaretAt) => {
    const v = latest.current.value;
    const o = ownerAt(v, r, c);
    const pos = o ? { r: o.r, c: o.c } : { r, c };
    setRange(null);
    setActive(pos);
    setMountAt(typeof at === "string" ? at : "end");
    caret.current = at;
  }, []);

  // Place the caret once the cell's editor is there (next frame: a dev remount may replace it first).
  useEffect(() => {
    if (!caret.current || !cur) return;
    const formula = !!cur.cell.formula;
    const { r, c } = cur;
    const id = requestAnimationFrame(() => {
      const at = caret.current;
      if (!at) return;
      if (formula) { caret.current = null; cellEl(r, c)?.focus({ preventScroll: true }); return; }
      const view = editor.current?.view();
      if (!view) return;
      caret.current = null;
      // A fresh editor took the caret itself (autoFocus); only a click position is still to place.
      if (view.hasFocus() && typeof at === "string") return;
      view.focus();
      const doc = view.state.doc;
      const size = doc.content.size;
      let selection: TextSelection;
      if (at === "all") selection = TextSelection.create(doc, 0, size);
      else if (at === "start") selection = TextSelection.create(doc, 0);
      else if (at === "end") selection = TextSelection.create(doc, size);
      else selection = TextSelection.create(doc, Math.min(size, Math.max(0, view.posAtCoords({ left: at.x, top: at.y })?.pos ?? size)));
      view.dispatch(view.state.tr.setSelection(selection));
    });
    return () => cancelAnimationFrame(id);
  });

  /** Back to where the user was (after a toolbar or menu action). */
  const refocus = () => requestAnimationFrame(() => {
    const view = editor.current?.view();
    if (view) view.focus();
    else if (cur) cellEl(cur.r, cur.c)?.focus({ preventScroll: true });
  });

  useImperativeHandle(handleRef, () => ({
    focus: (at = "start") => {
      const order = cellOrder(latest.current.value);
      const [r, c] = at === "end" ? order[order.length - 1] : order[0];
      enter(r, c, at);
    },
  }), [enter]);

  // ---- moving between cells -------------------------------------------------------------------------

  function step(dir: 1 | -1): boolean {
    if (!cur) return false;
    const v = latest.current.value;
    const order = cellOrder(v);
    const i = order.findIndex(([r, c]) => r === cur.r && c === cur.c);
    if (dir > 0 && i === order.length - 1) {
      if (!canAddRow(v)) return true;
      change(insertRow(v, rowsOf(v)));
      setRange(null);
      setActive({ r: rowsOf(v), c: 0 });
      setMountAt("start");
      caret.current = "start";
      return true;
    }
    const next = order[i + dir];
    if (!next) return false;
    enter(next[0], next[1], "end");
    return true;
  }

  function vertical(dir: 1 | -1, at: CaretAt): boolean {
    if (!cur) return false;
    const r = dir < 0 ? cur.r - 1 : cur.r + (cur.cell.rowSpan ?? 1);
    if (r < 0 || r >= rows) return false;
    enter(r, cur.c, at);
    return true;
  }

  function horizontal(dir: 1 | -1): boolean {
    if (!cur) return false;
    const order = cellOrder(latest.current.value);
    const i = order.findIndex(([r, c]) => r === cur.r && c === cur.c);
    const next = order[i + dir];
    if (!next) return false;
    enter(next[0], next[1], dir > 0 ? "start" : "end");
    return true;
  }

  /** Keys in a cell's editor (and on a calculated cell). */
  function cellKeys(e: KeyboardEvent, view: EditorView | null): boolean {
    const mod = e.ctrlKey || e.metaKey;
    const plain = !mod && !e.altKey && !e.shiftKey;
    if (e.key === "Tab" && !mod && !e.altKey) return step(e.shiftKey ? -1 : 1) || true;
    if (mod && e.key === "Enter") { host.newBlockAfter(); return true; }
    if (mod && e.key === "ArrowUp") { if (!vertical(-1, "end")) host.focusPrev(); return true; }
    if (mod && e.key === "ArrowDown") { if (!vertical(1, "start")) host.focusNext(); return true; }
    if (plain && e.key === "ArrowUp" && (!view || view.endOfTextblock("up"))) { if (!vertical(-1, "end")) host.focusPrev(); return true; }
    if (plain && e.key === "ArrowDown" && (!view || view.endOfTextblock("down"))) { if (!vertical(1, "start")) host.focusNext(); return true; }
    if (plain && e.key === "ArrowLeft" && (!view || view.endOfTextblock("left"))) { if (!horizontal(-1)) host.focusPrev(); return true; }
    if (plain && e.key === "ArrowRight" && (!view || view.endOfTextblock("right"))) { if (!horizontal(1)) host.focusNext(); return true; }
    if (e.key === "Escape" && range) { setRange(null); return true; }
    return false;
  }

  // ---- mouse ----------------------------------------------------------------------------------------------

  const dragFrom = useRef<[number, number] | null>(null);
  useEffect(() => {
    const up = () => { dragFrom.current = null; };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  const anchorAt = (el: Element, below = true): Anchor => {
    const base = root.current!.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    return { left: b.left - base.left, top: (below ? b.bottom : b.top) - base.top + 4 };
  };

  function openCalc(r: number, c: number) {
    const el = cellEl(r, c);
    if (el) setPop({ kind: "calc", anchor: anchorAt(el), r, c });
  }

  function cellDown(e: React.MouseEvent, r: number, c: number, cell: TableCell) {
    if (e.button !== 0) return;
    if ((e.target as Element).closest(".ed-cell-menu-button")) return;
    if (e.shiftKey && cur) {
      e.preventDefault();
      setRange(rectOf([cur.r, cur.c], [r, c]));
      return;
    }
    dragFrom.current = [r, c];
    const isActive = cur && cur.r === r && cur.c === c;
    setRange(null);
    if (cell.formula) {
      e.preventDefault();
      enter(r, c, "end");
      openCalc(r, c);
      return;
    }
    // A click on the cell's own text: its editor places the caret. Elsewhere in the cell (padding, a
    // big merged cell) the browser would focus the document around the table instead.
    if (isActive && (e.target as Element).closest(".ed-inline")) return;
    e.preventDefault();
    enter(r, c, { x: e.clientX, y: e.clientY });
  }

  function cellEnter(r: number, c: number) {
    const from = dragFrom.current;
    if (!from || (from[0] === r && from[1] === c)) return;
    setRange(rectOf(from, [r, c]));
    window.getSelection()?.collapseToEnd?.();
  }

  function cellMenu(e: React.MouseEvent, r: number, c: number) {
    e.preventDefault();
    const inside = sel && r >= sel.r1 && r <= sel.r2 && c >= sel.c1 && c <= sel.c2;
    if (!inside) enter(r, c, "end");
    const base = root.current!.getBoundingClientRect();
    setPop({ kind: "menu", anchor: { left: e.clientX - base.left, top: e.clientY - base.top } });
  }

  // ---- focus within ----------------------------------------------------------------------------------------

  const onFocus = () => setFocused(true);
  const onBlur = (e: React.FocusEvent) => {
    const next = e.relatedTarget as Element | null;
    if (next && (root.current?.contains(next) || next.closest?.(".ed-keep-focus"))) return;
    const lost = e.target as Element;
    // Focus can drop to the body for a moment (an editor remounting, a popover closing): decide once it settles.
    setTimeout(() => {
      const now = document.activeElement;
      if (now && now !== document.body && (root.current?.contains(now) || now.closest(".ed-keep-focus"))) return;
      if ((!now || now === document.body) && !lost.isConnected && root.current?.isConnected) { refocus(); return; }
      setFocused(false);
      setPop(null);
      setRange(null);
      setActive(null);
    }, 0);
  };

  useEffect(() => {
    if (!pop || pop.kind === "menu" || pop.kind === "calc") return;
    const away = (e: PointerEvent) => { if (!(e.target as Element).closest?.(".ed-table-pop, .ed-table-popbutton")) setPop(null); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [pop]);

  // ---- column widths ------------------------------------------------------------------------------------------

  const [preview, setPreview] = useState<number[] | null>(null);
  const colWidths = preview ?? (value.colWidths?.length === cols ? value.colWidths : null);
  const [edges, setEdges] = useState<{ i: number; x: number; top: number; height: number }[]>([]);
  useLayoutEffect(() => {
    const table = tableEl.current, base = root.current?.getBoundingClientRect();
    if (!table || !base || !focused) { setEdges((e) => (e.length ? [] : e)); return; }
    const next: { i: number; x: number; top: number; height: number }[] = [];
    table.querySelectorAll<HTMLElement>("[data-rc]").forEach((el) => {
      const [r, c] = el.dataset.rc!.split(",").map(Number);
      const cell = value.cells[r]?.[c];
      if (!cell) return;
      const i = c + (cell.colSpan ?? 1) - 1;
      if (i >= cols - 1) return;
      const b = el.getBoundingClientRect();
      next.push({ i, x: b.right - base.left, top: b.top - base.top, height: b.height });
    });
    setEdges((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [focused, value, cols, preview, pop]);

  function startResize(e: React.PointerEvent, i: number) {
    e.preventDefault();
    e.stopPropagation();
    const table = tableEl.current;
    if (!table) return;
    const tb = table.getBoundingClientRect();
    // Current widths: from the cells' edges (any row with a real edge there), equal where unknown.
    const right = new Map<number, number>();
    table.querySelectorAll<HTMLElement>("[data-rc]").forEach((el) => {
      const [r, c] = el.dataset.rc!.split(",").map(Number);
      const cell = value.cells[r]?.[c];
      if (cell) right.set(c + (cell.colSpan ?? 1) - 1, el.getBoundingClientRect().right);
    });
    const widths: number[] = [];
    let left = tb.left;
    for (let c = 0; c < cols; c++) {
      const x = c === cols - 1 ? tb.right : right.get(c) ?? left + (tb.right - left) / (cols - c);
      widths.push(Math.max(1, x - left));
      left = x;
    }
    const sum = widths.reduce((a, b) => a + b, 0);
    const start = widths.map((w) => w / sum);
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    let last: number[] = start;
    const move = (ev: PointerEvent) => { last = resizeColumn({ ...latest.current.value, colWidths: start }, i, (ev.clientX - x0) / tb.width); setPreview(last); };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setPreview(null);
      change({ ...latest.current.value, colWidths: last });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  // ---- actions --------------------------------------------------------------------------------------------------

  const target = sel ?? { r1: 0, c1: 0, r2: 0, c2: 0 };
  const act = (next: TableData, active?: { r: number; c: number }) => {
    change(next);
    setPop(null);
    if (active) { setRange(null); setActive(active); setMountAt("end"); caret.current = "end"; } else refocus();
  };
  const patch = (fn: (cell: TableCell) => void) => { change(updateCells(latest.current.value, target, fn)); };
  const anchorCell = cur ?? { r: target.r1, c: target.c1 };

  type Action = "rowAbove" | "rowBelow" | "colLeft" | "colRight" | "deleteRow" | "deleteCol" | "merge" | "split"
    | "headerRow" | "headerCol" | "striped" | "compact" | "calc" | "deleteTable";
  function run(action: Action) {
    switch (action) {
      case "rowAbove": act(insertRow(value, target.r1), { r: anchorCell.r + 1, c: anchorCell.c }); return;
      case "rowBelow": act(insertRow(value, target.r2 + 1), { r: target.r2 + 1, c: anchorCell.c }); return;
      case "colLeft": act(insertCol(value, target.c1), { r: anchorCell.r, c: anchorCell.c + 1 }); return;
      case "colRight": act(insertCol(value, target.c2 + 1), { r: anchorCell.r, c: target.c2 + 1 }); return;
      case "deleteRow": act(deleteRows(value, target.r1, target.r2), { r: Math.max(0, Math.min(target.r1, rows - 2 - (target.r2 - target.r1))), c: 0 }); return;
      case "deleteCol": act(deleteCols(value, target.c1, target.c2), { r: anchorCell.r, c: Math.max(0, Math.min(target.c1, cols - 2 - (target.c2 - target.c1))) }); return;
      case "merge": act(mergeCells(value, target), { r: target.r1, c: target.c1 }); return;
      case "split": act(splitCells(value, target), { r: target.r1, c: target.c1 }); return;
      case "headerRow": act(value.headerRows ? withoutKey(value, "headerRows") : { ...value, headerRows: 1 }); return;
      case "headerCol": act(value.headerCols ? withoutKey(value, "headerCols") : { ...value, headerCols: 1 }); return;
      case "striped": act(withStyle(value, { striped: value.style?.striped ? undefined : true })); return;
      case "compact": act(withStyle(value, { compact: value.style?.compact ? undefined : true })); return;
      case "calc": setPop(null); openCalc(anchorCell.r, anchorCell.c); return;
      case "deleteTable": setPop(null); host.deleteBlock(); return;
    }
  }

  const can = {
    row: canAddRow(value), col: canAddCol(value),
    deleteRow: target.r2 - target.r1 + 1 < rows, deleteCol: target.c2 - target.c1 + 1 < cols,
    merge: many,
    split: hasMerged(value, target),
  };

  interface Spec { key: Action; label: string; icon?: MenuItem["icon"]; disabled?: boolean; danger?: boolean; checked?: boolean }
  const structureSpec: (Spec | "separator")[] = [
    { key: "rowAbove" as Action, label: t.insertRowAbove, disabled: !can.row },
    { key: "rowBelow" as Action, label: t.insertRowBelow, disabled: !can.row },
    { key: "colLeft" as Action, label: t.insertColLeft, disabled: !can.col },
    { key: "colRight" as Action, label: t.insertColRight, disabled: !can.col },
    "separator",
    { key: "deleteRow" as Action, label: t.deleteRow, danger: true, disabled: !can.deleteRow },
    { key: "deleteCol" as Action, label: t.deleteCol, danger: true, disabled: !can.deleteCol },
  ];
  const menuSpec: (Spec | "separator")[] = [
    ...structureSpec,
    "separator",
    { key: "merge" as Action, label: t.merge, icon: faObjectGroup, disabled: !can.merge },
    { key: "split" as Action, label: t.split, icon: faObjectUngroup, disabled: !can.split },
    { key: "headerRow" as Action, label: t.headerRow, icon: faHeading, checked: !!value.headerRows },
    { key: "headerCol" as Action, label: t.headerCol, icon: faTableColumns, checked: !!value.headerCols },
    "separator",
    { key: "calc" as Action, label: t.calcMenu },
    "separator",
    { key: "deleteTable" as Action, label: t.deleteTable, icon: faTrash, danger: true },
  ];

  // ---- render ----------------------------------------------------------------------------------------------------

  const headerRows = value.headerRows ?? 0;
  const headerCols = value.headerCols ?? 0;
  const style = value.style ?? {};
  const tableStyle = {
    ...(style.border ? { "--doc-table-border": borderCss(style.border) } : {}),
    ...(style.frame ? { "--doc-table-frame": borderCss(style.frame) } : {}),
    ...(style.headerBg ? { "--doc-table-header-bg": shadeBg(style.headerBg) } : {}),
  } as React.CSSProperties;
  const inSel = (r: number, c: number) => many && !!sel && r >= sel.r1 && r <= sel.r2 && c >= sel.c1 && c <= sel.c2;

  const row = (cells: (TableCell | null)[], r: number) => (
    <tr key={r}>
      {cells.map((cell, c) => {
        if (!cell) return null;
        const header = cell.header || r < headerRows || c < headerCols;
        const Tag = header ? "th" : "td";
        const isActive = !!cur && cur.r === r && cur.c === c;
        let content: React.ReactNode;
        let numeric = false, error = false;
        if (cell.formula) {
          const v = results.get(`${r},${c}`) ?? null;
          error = isError(v);
          numeric = typeof v === "number";
          content = <>{formatValue(v, cell, locale)}<span className="ed-calc-mark" title={t.calculated} aria-hidden>∑</span></>;
        } else if (isActive) {
          content = <InlineEditor key={`${r},${c}`} value={cell.text} onChange={(text) => setText(r, c, text)} onKeyDown={cellKeys}
            refNumber={refNumber} className="ed-cell-text" handleRef={editor} label={t.table} autoFocus={mountAt ?? undefined} />;
        } else {
          const n = cell.format ? readNumber(inlineText(cell.text)) : null;
          numeric = n !== null;
          content = n !== null ? formatValue(n, cell, locale) : <div className="ed-cell-text"><InlineView value={cell.text} refNumber={refNumber} /></div>;
        }
        const st = cellStyle(cell);
        if (numeric && !cell.align) st.textAlign = "right";
        const cls = ["ed-cell", numeric ? "num" : "", error ? "doc-formula-error" : "", inSel(r, c) ? "ed-sel" : "", isActive ? "ed-active" : "",
          cell.formula ? "ed-calc" : ""].filter(Boolean).join(" ");
        return (
          <Tag key={c} className={cls} style={Object.keys(st).length ? st : undefined} data-rc={`${r},${c}`}
            rowSpan={cell.rowSpan && cell.rowSpan > 1 ? cell.rowSpan : undefined}
            colSpan={cell.colSpan && cell.colSpan > 1 ? cell.colSpan : undefined}
            tabIndex={cell.formula ? -1 : undefined}
            onMouseDown={(e) => cellDown(e, r, c, cell)} onMouseEnter={() => cellEnter(r, c)} onContextMenu={(e) => cellMenu(e, r, c)}
            onKeyDown={cell.formula ? (e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openCalc(r, c); return; }
              const mod = e.ctrlKey || e.metaKey;
              if (mod && (e.key === "z" || e.key === "Z")) { e.preventDefault(); if (e.shiftKey) host.redo(); else host.undo(); return; }
              if (mod && (e.key === "y" || e.key === "Y")) { e.preventDefault(); host.redo(); return; }
              if (cellKeys(e.nativeEvent, null)) e.preventDefault();
            } : undefined}>
            {content}
            {isActive && !pop && (
              <button type="button" className="ed-cell-menu-button" aria-label={t.cellMenu} title={t.cellMenu} tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => { setPop({ kind: "menu", anchor: anchorAt(e.currentTarget) }); }}>
                <Icon icon={faEllipsis} />
              </button>
            )}
          </Tag>
        );
      })}
    </tr>
  );

  function setText(r: number, c: number, text: TableCell["text"]) {
    const v = latest.current.value;
    const cell = v.cells[r]?.[c];
    if (!cell || JSON.stringify(cell.text) === JSON.stringify(text)) return;
    change(updateCells(v, { r1: r, c1: c, r2: r, c2: c }, (x) => { x.text = text; delete x.formula; }));
  }

  const popButton = (kind: "structure" | "shade" | "border", icon: typeof faFillDrip, label: string) => (
    <button type="button" className={`ed-tb ed-table-popbutton${pop?.kind === kind ? " on" : ""}`} aria-label={label} title={label}
      aria-expanded={pop?.kind === kind} aria-haspopup="true" onClick={() => setPop(pop?.kind === kind ? null : { kind })}>
      <Icon icon={icon} />
    </button>
  );
  const calcCell = pop?.kind === "calc" ? value.cells[pop.r]?.[pop.c] : null;

  return (
    <div ref={root} className={`ed-table-editor${focused ? " focused" : ""}`} onFocus={onFocus} onBlur={onBlur}
      onKeyDown={(e) => { if (pop && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setPop(null); refocus(); } }}>
      {focused && (
        <div className="ed-table-tools" role="toolbar" aria-label={t.tools} onMouseDown={(e) => {
          // Buttons keep the caret in its cell; fields in the popovers take the focus.
          if ((e.target as Element).closest("button") && !(e.target as Element).closest(".ed-table-pop")) e.preventDefault();
        }}>
          <span className="ed-tb-group">
            {popButton("structure", faTableCells, t.structure)}
            {pop?.kind === "structure" && (
              <div className="ed-table-pop ed-table-menu" role="menu" aria-label={t.structure}>
                {structureSpec.map((item, i) => item === "separator" ? <hr key={i} /> : (
                  <button key={item.key} type="button" role="menuitem" data-key={item.key} className={item.danger ? "danger" : undefined}
                    disabled={item.disabled} onClick={() => run(item.key)}>{item.label}</button>
                ))}
              </div>
            )}
            <ToolButton icon={faObjectGroup} label={t.merge} onClick={() => run("merge")} disabled={!can.merge} />
            <ToolButton icon={faObjectUngroup} label={t.split} onClick={() => run("split")} disabled={!can.split} />
            <ToolButton icon={faHeading} label={t.headerRow} onClick={() => run("headerRow")} on={!!value.headerRows} />
            <ToolButton icon={faTableColumns} label={t.headerCol} onClick={() => run("headerCol")} on={!!value.headerCols} />
          </span>
          <span className="ed-tb-group">
            {popButton("shade", faFillDrip, t.shading)}
            {pop?.kind === "shade" && (
              <div className="ed-table-pop">
                <Swatches label={t.shading} current={cur?.cell.bg} kind="bg"
                  onPick={(s) => act(updateCells(value, target, (cell) => { if (s) cell.bg = s; else delete cell.bg; }))} />
              </div>
            )}
            {popButton("border", faBorderAll, t.borders)}
            {pop?.kind === "border" && <BorderPopover onApply={(preset, b) => change(setBorders(latest.current.value, target, preset, b))} />}
          </span>
          <span className="ed-tb-group">
            <ToolButton icon={faAlignLeft} label={t.align.left} onClick={() => patch((cell) => { cell.align = "left"; })} on={cur?.cell.align === "left"} />
            <ToolButton icon={faAlignCenter} label={t.align.center} onClick={() => patch((cell) => { cell.align = "center"; })} on={cur?.cell.align === "center"} />
            <ToolButton icon={faAlignRight} label={t.align.right} onClick={() => patch((cell) => { cell.align = "right"; })} on={cur?.cell.align === "right"} />
            <ToolButton icon={faArrowsUpToLine} label={t.vAlign.top} onClick={() => patch((cell) => { cell.vAlign = "top"; })} on={cur?.cell.vAlign === "top"} />
            <ToolButton icon={faGripLines} label={t.vAlign.middle} onClick={() => patch((cell) => { cell.vAlign = "middle"; })} on={cur?.cell.vAlign === "middle"} />
            <ToolButton icon={faArrowsDownToLine} label={t.vAlign.bottom} onClick={() => patch((cell) => { cell.vAlign = "bottom"; })} on={cur?.cell.vAlign === "bottom"} />
          </span>
          <span className="ed-tb-group">
            <button type="button" className="ed-tb ed-tb-text" aria-label={t.calc} title={t.calc} onClick={() => run("calc")}>∑</button>
            <ToolButton icon={faTableList} label={t.striped} onClick={() => run("striped")} on={!!style.striped} />
            <ToolButton icon={faCompress} label={t.compact} onClick={() => run("compact")} on={!!style.compact} />
          </span>
          <span className="ed-tb-group">
            <ToolButton icon={faTrash} label={t.deleteTable} onClick={() => run("deleteTable")} />
          </span>
        </div>
      )}

      <div className="doc-table-wrap">
        <table ref={tableEl} className={["doc-table", style.striped ? "striped" : "", style.compact ? "compact" : ""].filter(Boolean).join(" ")}
          style={tableStyle}>
          {colWidths && <colgroup>{colWidths.map((w, i) => <col key={i} style={{ width: `${(w * 100).toFixed(2)}%` }} />)}</colgroup>}
          {headerRows > 0 && <thead>{value.cells.slice(0, headerRows).map((cells, r) => row(cells, r))}</thead>}
          <tbody>{value.cells.slice(headerRows).map((cells, i) => row(cells, i + headerRows))}</tbody>
        </table>
      </div>

      {focused && edges.map((e, k) => (
        <span key={k} className="ed-col-resize" title={t.resizeColumn} aria-hidden
          style={{ left: e.x, top: e.top, height: e.height }} onPointerDown={(ev) => startResize(ev, e.i)} />
      ))}

      {pop?.kind === "menu" && (
        <SpecMenu spec={menuSpec} onRun={run} anchor={pop.anchor} label={t.cellMenu}
          onClose={() => { setPop(null); refocus(); }} />
      )}
      {pop?.kind === "calc" && calcCell && (
        <CalcPopover anchor={pop.anchor} cell={calcCell}
          onFormula={(formula) => change(updateCells(latest.current.value, { r1: pop.r, c1: pop.c, r2: pop.r, c2: pop.c }, (x) => {
            if (formula) { x.formula = formula.slice(0, MAX_FORMULA_LENGTH); x.text = []; } else { delete x.formula; x.text = []; }
          }))}
          onFormat={(f) => change(updateCells(latest.current.value, { r1: pop.r, c1: pop.c, r2: pop.r, c2: pop.c }, (x) => {
            if (f) x.format = f; else delete x.format;
          }))}
          onClose={() => { setPop(null); enter(pop.r, pop.c, "end"); }} />
      )}
      {/* For screen readers: the selected range, in words that need no addresses. */}
      <span className="sr-only" aria-live="polite">{many && sel ? fmt(t.sizeLabel, { rows: sel.r2 - sel.r1 + 1, cols: sel.c2 - sel.c1 + 1 }) : ""}</span>
    </div>
  );
}

function withoutKey<K extends keyof TableData>(t: TableData, key: K): TableData {
  const copy = { ...t };
  delete copy[key];
  return copy;
}

function withStyle(t: TableData, patch: NonNullable<TableData["style"]>): TableData {
  const style = { ...(t.style ?? {}), ...patch };
  for (const k of Object.keys(style) as (keyof typeof style)[]) if (style[k] === undefined) delete style[k];
  const rest = withoutKey(t, "style");
  return Object.keys(style).length ? { ...rest, style } : rest;
}

function SpecMenu<K extends string>({ spec, onRun, anchor, label, onClose }: {
  spec: ({ key: K; label: string; icon?: MenuItem["icon"]; disabled?: boolean; danger?: boolean; checked?: boolean } | "separator")[];
  onRun: (key: K) => void; anchor: Anchor; label: string; onClose: () => void;
}) {
  const items = spec.map((x): MenuItem | "separator" => (x === "separator" ? x : { ...x, onSelect: () => onRun(x.key) }));
  return <Menu items={items} anchor={anchor} label={label} className="ed-table-cellmenu" onClose={onClose} />;
}

function ToolButton({ icon, label, onClick, on, disabled }: {
  icon: Parameters<typeof Icon>[0]["icon"]; label: string; onClick: () => void; on?: boolean; disabled?: boolean;
}) {
  return (
    <button type="button" className={`ed-tb${on ? " on" : ""}`} aria-label={label} title={label}
      aria-pressed={on === undefined ? undefined : on} disabled={disabled} onClick={onClick}>
      <Icon icon={icon} />
    </button>
  );
}

// ---- popovers ---------------------------------------------------------------------------------------------------

function BorderPopover({ onApply }: { onApply: (preset: BorderPreset, border: CellBorder) => void }) {
  const { m } = useI18n();
  const t = m.editorTable;
  const [border, setBorder] = useState<CellBorder>({ style: "solid", width: 1 });
  return (
    <div className="ed-table-pop ed-table-borders">
      <div className="ed-border-presets">
        {(["all", "outer", "inner", "none"] as const).map((p) => (
          <button key={p} type="button" className={`ed-border-preset ed-border-${p}`} title={t.presets[p]} aria-label={t.presets[p]}
            onClick={() => onApply(p, border)}>
            <span className="ed-border-glyph" aria-hidden />
          </button>
        ))}
      </div>
      <div className="ed-border-line">
        <Select<CellBorder["style"]> label={t.borderStyle} value={border.style} onChange={(s) => setBorder({ ...border, style: s })}
          options={(["solid", "dashed", "dotted", "double", "none"] as const).map((s) => ({ value: s, label: t.lineStyles[s] }))} />
        <Select<"1" | "2" | "3"> label={t.borderWidth} value={String(border.width) as "1" | "2" | "3"}
          onChange={(w) => setBorder({ ...border, width: Number(w) as 1 | 2 | 3 })}
          options={(["1", "2", "3"] as const).map((w) => ({ value: w, label: `${w}px` }))} />
      </div>
      <Swatches label={t.borderColor} current={border.color} kind="fg" noneLabel={t.defaultColor}
        onPick={(s) => setBorder(s ? { ...border, color: s } : { style: border.style, width: border.width })} />
    </div>
  );
}

function Swatches({ label, current, kind, noneLabel, onPick }: {
  label: string; current?: Shade; kind: "bg" | "fg"; noneLabel?: string; onPick: (s: Shade | null) => void;
}) {
  const { m } = useI18n();
  const t = m.editorTable;
  const [hex, setHex] = useState(current && current.startsWith("#") ? current : "");
  const valid = sanitizeShade(hex.startsWith("#") ? hex : `#${hex}`);
  const ok = !!valid && valid.startsWith("#");
  return (
    <div className="ed-swatches" role="group" aria-label={label}>
      <div className="ed-swatch-row">
        <button type="button" className={`ed-swatch none${!current ? " on" : ""}`} title={noneLabel ?? t.noColor} aria-label={noneLabel ?? t.noColor} onClick={() => onPick(null)}>
          <Icon icon={faBan} />
        </button>
        {SHADES.map((s) => (
          <button key={s} type="button" className={`ed-swatch${current === s ? " on" : ""}`} title={t.shades[s]} aria-label={t.shades[s]}
            style={{ background: kind === "bg" ? shadeBg(s) : shadeFg(s) }} onClick={() => onPick(s)} />
        ))}
      </div>
      <SubForm className="ed-swatch-hex" onSubmit={() => { if (ok) onPick(valid); }}>
        <span className="ed-swatch-sample" style={{ background: ok ? valid : "transparent" }} aria-hidden />
        <input value={hex} onChange={(e) => setHex(e.target.value.trim())} placeholder="#rrggbb" aria-label={t.hex} maxLength={7} spellCheck={false} />
        <button type="button" data-submit className="secondary" disabled={!ok}>{t.apply}</button>
      </SubForm>
    </div>
  );
}

/** 계산…: a function over the cells in one direction, or a typed formula, plus the number format. */
function CalcPopover({ anchor, cell, onFormula, onFormat, onClose }: {
  anchor: Anchor;
  cell: TableCell;
  onFormula: (formula: string | null) => void;
  onFormat: (format: NumberFormat | null) => void;
  onClose: () => void;
}) {
  const { m, fmt, locale } = useI18n();
  const t = m.editorTable;
  const root = useRef<HTMLDivElement>(null);
  const current = parseCalc(cell.formula);
  const [custom, setCustom] = useState(cell.formula ?? "=");
  const customOk = !!parseFormula(custom);
  const f = cell.format;

  useEffect(() => {
    const away = (e: PointerEvent) => {
      const target = e.target as Element;
      if (root.current && !root.current.contains(target) && !target.closest?.(".select-list")) onClose();
    };
    document.addEventListener("pointerdown", away, true);
    root.current?.querySelector<HTMLElement>("button[aria-pressed=true], .ed-calc-grid button")?.focus();
    return () => document.removeEventListener("pointerdown", away, true);
  }, [onClose]);

  return (
    <div ref={root} className="ed-popover ed-keep-focus ed-calc-popover" role="dialog" aria-label={t.calc}
      style={{ left: anchor.left, top: anchor.top }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <table className="ed-calc-grid">
        <thead>
          <tr><th />{CALC_FUNCS.map((fn) => <th key={fn} scope="col">{t.funcs[fn]}</th>)}</tr>
        </thead>
        <tbody>
          {CALC_DIRS.map((dir) => (
            <tr key={dir}>
              <th scope="row">{t.dirs[dir]}</th>
              {CALC_FUNCS.map((fn) => {
                const on = current?.fn === fn && current.dir === dir;
                const label = fmt(t.calcItem, { dir: t.dirs[dir], fn: t.funcs[fn] });
                return (
                  <td key={fn}>
                    <button type="button" className={`ed-calc-item${on ? " on" : ""}`} aria-pressed={on} aria-label={label} title={label}
                      data-calc={`${fn}:${dir}`} onClick={() => { onFormula(calcFormula(fn, dir)); setCustom(calcFormula(fn, dir)); }}>
                      {on ? "✓" : "·"}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>

      <SubForm className="ed-calc-custom" onSubmit={() => { if (customOk) onFormula(custom.trim()); }}>
        <label>
          <span>{t.custom}</span>
          <input value={custom} onChange={(e) => setCustom(e.target.value)} className={customOk || custom === "=" ? undefined : "invalid"}
            spellCheck={false} autoComplete="off" maxLength={MAX_FORMULA_LENGTH} aria-label={t.custom} />
        </label>
        <button type="button" data-submit className="secondary" disabled={!customOk}>{t.apply}</button>
      </SubForm>

      <div className="ed-calc-format">
        <Select<"general" | NumberFormat["kind"]> label={t.numberFormat} value={f?.kind ?? "general"}
          onChange={(k) => onFormat(k === "general" ? null : {
            ...f, kind: k, ...(k === "currency" && !f?.currency ? { currency: locale === "ko" ? "KRW" : locale === "ja" ? "JPY" : "USD" } : {}),
          })}
          options={(["general", "number", "percent", "currency"] as const).map((k) => ({ value: k, label: t.kinds[k] }))} />
        {f && (
          <>
            <Select<string> label={t.decimals} value={f.decimals === undefined ? "auto" : String(f.decimals)}
              onChange={(d) => { const next = { ...f }; if (d === "auto") delete next.decimals; else next.decimals = Number(d); onFormat(next); }}
              options={[{ value: "auto", label: `${t.decimals}: ${t.auto}` }, ...[0, 1, 2, 3, 4, 5, 6].map((d) => ({ value: String(d), label: `${t.decimals}: ${d}` }))]} />
            {f.kind === "currency" && (
              <Select<string> label={t.currency} value={f.currency ?? "USD"} onChange={(c) => onFormat({ ...f, currency: c })}
                options={CURRENCIES.map((c) => ({ value: c, label: c }))} />
            )}
            <label className="check">
              <input type="checkbox" checked={f.grouping !== false}
                onChange={(e) => { const next = { ...f }; if (e.target.checked) delete next.grouping; else next.grouping = false; onFormat(next); }} />
              {t.grouping}
            </label>
          </>
        )}
      </div>

      {cell.formula && (
        <div className="ed-popover-actions">
          <button type="button" className="link-button danger" onClick={() => { onFormula(null); onClose(); }}>{t.removeCalc}</button>
        </div>
      )}
    </div>
  );
}
