// Table model: structure operations keep the grid valid, formulas follow rows and columns.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newTable, sanitizeTable, isValidGrid, insertRow, insertCol, deleteRows, deleteCols, mergeCells, splitCells,
  expandRect, setBorders, shiftFormula, clearCells, resizeColumn, owners, hasMerged,
  calcFormula, parseCalc, cellOrder, CALC_FUNCS, CALC_DIRS, commitCellText, addressOf, formulaSuggestions, addTotalRow,
} from "../../src/components/editor/table/model.ts";
import { evaluateTable, parseFormula, cellName, readNumber } from "../../src/lib/doc/formula.ts";

const txt = (s) => (s ? [{ t: s }] : []);
const grid = (rows) => ({ cells: rows.map((r) => r.map((v) => (v === null ? null : typeof v === "object" ? v : { text: txt(String(v)) }))) });
const text = (t, r, c) => (t.cells[r][c]?.text ?? []).map((x) => x.t ?? (x.br ? "\n" : "")).join("");

test("newTable is a valid grid with a header row", () => {
  const t = newTable(3, 4);
  assert.equal(t.cells.length, 3);
  assert.equal(t.cells[0].length, 4);
  assert.equal(t.headerRows, 1);
  assert.ok(isValidGrid(t));
});

test("sanitizeTable cuts overlapping and runaway spans", () => {
  const t = sanitizeTable({ cells: [[{ text: [], colSpan: 5 }, { text: [] }], [{ text: [], rowSpan: 9 }, { text: [] }]] });
  assert.ok(isValidGrid(t));
  assert.equal(t.cells[0][0].colSpan, 2);
  assert.equal(t.cells[0][1], null);
  assert.equal(t.cells[1][0].rowSpan, undefined);
});

test("merge 2×2 then split keeps the grid valid", () => {
  let t = grid([["a", "b", "c"], ["d", "e", "f"], ["g", "h", "i"]]);
  t = mergeCells(t, { r1: 0, c1: 0, r2: 1, c2: 1 });
  assert.ok(isValidGrid(t));
  assert.equal(t.cells[0][0].rowSpan, 2);
  assert.equal(t.cells[0][0].colSpan, 2);
  assert.equal(text(t, 0, 0), "a\nb\nd\ne");
  assert.equal(t.cells[1][1], null);
  assert.ok(hasMerged(t, { r1: 1, c1: 1, r2: 1, c2: 1 }));
  t = splitCells(t, { r1: 1, c1: 1, r2: 1, c2: 1 });
  assert.ok(isValidGrid(t));
  assert.equal(t.cells[1][1].text.length, 0);
});

test("expandRect grows around merged cells", () => {
  const t = mergeCells(grid([["a", "b", "c"], ["d", "e", "f"]]), { r1: 0, c1: 1, r2: 1, c2: 2 });
  assert.deepEqual(expandRect(t, { r1: 1, c1: 0, r2: 1, c2: 1 }), { r1: 0, c1: 0, r2: 1, c2: 2 });
});

test("inserting rows and columns through merged cells grows them", () => {
  let t = mergeCells(grid([["a", "b"], ["c", "d"], ["e", "f"]]), { r1: 0, c1: 0, r2: 1, c2: 1 });
  t = insertRow(t, 1);
  assert.ok(isValidGrid(t));
  assert.equal(t.cells.length, 4);
  assert.equal(t.cells[0][0].rowSpan, 3);
  t = insertCol(t, 1);
  assert.ok(isValidGrid(t));
  assert.equal(t.cells[0].length, 3);
  assert.equal(t.cells[0][0].colSpan, 3);
  t = insertRow(t, 0);
  t = insertCol(t, 3);
  assert.ok(isValidGrid(t));
  assert.equal(t.cells[1][0].rowSpan, 3);
});

test("deleting rows and columns shrinks or moves merged cells", () => {
  let t = mergeCells(grid([["a", "b", "c"], ["d", "e", "f"], ["g", "h", "i"], ["j", "k", "l"]]), { r1: 0, c1: 0, r2: 2, c2: 1 });
  let u = deleteRows(t, 0, 0); // the merged cell starts in the deleted row: moves down, two rows left
  assert.ok(isValidGrid(u));
  assert.equal(u.cells[0][0].rowSpan, 2);
  assert.equal(text(u, 0, 0).startsWith("a"), true);
  u = deleteRows(t, 1, 1);
  assert.ok(isValidGrid(u));
  assert.equal(u.cells[0][0].rowSpan, 2);
  u = deleteCols(t, 0, 0);
  assert.ok(isValidGrid(u));
  assert.equal(u.cells[0][0].colSpan, undefined);
  assert.equal(u.cells[0][0].rowSpan, 3);
  u = deleteCols(t, 1, 2);
  assert.ok(isValidGrid(u));
  assert.equal(u.cells[0].length, 1);
  // never everything
  assert.equal(deleteRows(t, 0, 3), t);
  assert.equal(deleteCols(t, 0, 2), t);
});

test("random structure operations keep the grid valid", () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  let t = newTable(4, 4);
  for (let i = 0; i < 400; i++) {
    const rows = t.cells.length, cols = t.cells[0].length;
    const r = rnd(rows), c = rnd(cols), r2 = Math.min(rows - 1, r + rnd(3)), c2 = Math.min(cols - 1, c + rnd(3));
    switch (rnd(7)) {
      case 0: if (rows < 10) t = insertRow(t, rnd(rows + 1)); break;
      case 1: if (cols < 10) t = insertCol(t, rnd(cols + 1)); break;
      case 2: t = deleteRows(t, r, r2); break;
      case 3: t = deleteCols(t, c, c2); break;
      case 4: t = mergeCells(t, { r1: r, c1: c, r2, c2 }); break;
      case 5: t = splitCells(t, { r1: r, c1: c, r2, c2 }); break;
      default: t = setBorders(t, { r1: r, c1: c, r2, c2 }, "outer", { style: "solid", width: 2 });
    }
    assert.ok(isValidGrid(t), `step ${i}`);
    assert.ok(owners(t).every((row) => row.every(([a]) => a >= 0)));
  }
});

test("formulas follow inserted and deleted rows and columns", () => {
  const ins = (axis, at, count = 1) => ({ axis, at, count, kind: "insert" });
  const del = (axis, at, count = 1) => ({ axis, at, count, kind: "delete" });
  assert.equal(shiftFormula("=SUM(B2:B4)", ins("row", 2)), "=SUM(B2:B5)");
  assert.equal(shiftFormula("=SUM(B2:B4)", ins("row", 1)), "=SUM(B3:B5)");
  assert.equal(shiftFormula("=SUM(B2:B4)", ins("row", 4)), "=SUM(B2:B4)");
  assert.equal(shiftFormula("=$B$2*C3", ins("col", 0)), "=$C$2*D3");
  assert.equal(shiftFormula('=A1&"A1"', ins("col", 0)), '=B1&"A1"');
  assert.equal(shiftFormula("=B3+1", del("row", 2)), "=#REF!+1");
  assert.equal(shiftFormula("=B4+1", del("row", 2)), "=B3+1");
  assert.equal(shiftFormula("=SUM(B2:B4)", del("row", 2)), "=SUM(B2:B3)");
  assert.equal(shiftFormula("=SUM(B2:B4)", del("row", 1, 3)), "=SUM(#REF!)");
  assert.equal(shiftFormula("=SUM(A1:C1)", del("col", 0)), "=SUM(A1:B1)");
  assert.equal(shiftFormula("=ROUND(AVERAGE(B2:D2), 1)", del("col", 3)), "=ROUND(AVERAGE(B2:C2), 1)");
  assert.equal(shiftFormula("=LOG10(A1)", ins("col", 0)), "=LOG10(B1)");
});

test("table operations shift formulas and evaluation follows", () => {
  let t = grid([["x", "1"], ["y", "2"], ["z", "3"], ["sum", { text: [], formula: "=SUM(B1:B3)" }]]);
  assert.equal(evaluateTable(t).get("3,1"), 6);
  t = insertRow(t, 1);
  t.cells[1][1] = { text: txt("10") };
  assert.equal(t.cells[4][1].formula, "=SUM(B1:B4)");
  assert.equal(evaluateTable(t).get("4,1"), 16);
  t = deleteRows(t, 0, 0);
  assert.equal(t.cells[3][1].formula, "=SUM(B1:B3)");
  assert.equal(evaluateTable(t).get("3,1"), 15);
  t = insertCol(t, 0);
  assert.equal(t.cells[3][2].formula, "=SUM(C1:C3)");
});

test("border presets set the right sides", () => {
  const t = setBorders(newTable(3, 3), { r1: 0, c1: 0, r2: 1, c2: 1 }, "outer", { style: "solid", width: 2 });
  assert.ok(t.cells[0][0].borders.top && t.cells[0][0].borders.left && !t.cells[0][0].borders.right);
  assert.ok(t.cells[1][1].borders.bottom && t.cells[1][1].borders.right && !t.cells[1][1].borders.top);
  assert.equal(t.cells[2][2].borders, undefined);
  const inner = setBorders(newTable(2, 2), { r1: 0, c1: 0, r2: 1, c2: 1 }, "inner", { style: "dashed", width: 1 });
  assert.deepEqual(Object.keys(inner.cells[0][0].borders).sort(), ["bottom", "right"]);
  const none = setBorders(t, { r1: 0, c1: 0, r2: 2, c2: 2 }, "none", { style: "solid", width: 1 });
  assert.ok(none.cells.flat().every((c) => !c.borders));
});

test("clear and resize", () => {
  const t = clearCells(grid([["a", { text: txt("b"), formula: "=1" }]]), { r1: 0, c1: 0, r2: 0, c2: 1 });
  assert.equal(t.cells[0][1].formula, undefined);
  assert.equal(t.cells[0][0].text.length, 0);
  const w = resizeColumn(newTable(2, 3), 0, 0.1);
  assert.ok(Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 1e-3);
  assert.ok(w[0] > w[1]);
  assert.deepEqual(resizeColumn(newTable(2, 2), 0, -5), [0.03, 0.97]);
});

test("calculations: Word-style formulas round-trip", () => {
  for (const fn of CALC_FUNCS) for (const dir of CALC_DIRS) assert.deepEqual(parseCalc(calcFormula(fn, dir)), { fn, dir });
  assert.deepEqual(parseCalc("= sum( above )"), { fn: "SUM", dir: "ABOVE" });
  assert.equal(parseCalc("=SUM(ABOVE)*1.1"), null);
  assert.equal(parseCalc("=SUM(B2:B4)"), null);
  assert.equal(parseCalc(undefined), null);
});

test("a total above stays right when rows are added or removed", () => {
  let t = grid([["item", "price"], ["a", "100"], ["b", "250"], ["total", { text: [], formula: calcFormula("SUM", "ABOVE") }]]);
  t.headerRows = 1;
  assert.equal(evaluateTable(t).get("3,1"), 350);
  t = insertRow(t, 3);
  t.cells[3][1] = { text: txt("50") };
  assert.equal(t.cells[4][1].formula, "=SUM(ABOVE)");
  assert.equal(evaluateTable(t).get("4,1"), 400);
  t = deleteRows(t, 1, 1);
  assert.equal(evaluateTable(t).get("3,1"), 300);
  assert.equal(shiftFormula("=AVERAGE(LEFT)+A1", { axis: "col", at: 0, count: 1, kind: "insert" }), "=AVERAGE(LEFT)+B1");
});

test("cell order skips covered slots", () => {
  const t = mergeCells(grid([["a", "b", "c"], ["d", "e", "f"]]), { r1: 0, c1: 0, r2: 1, c2: 1 });
  assert.deepEqual(cellOrder(t), [[0, 0], [0, 2], [1, 2]]);
});

test("typed text: a readable =… becomes the formula, anything else stays text", () => {
  let t = commitCellText(newTable(2, 2), 1, 1, "=SUM(ABOVE)", parseFormula);
  assert.equal(t.cells[1][1].formula, "=SUM(ABOVE)");
  assert.equal(t.cells[1][1].text.length, 0);
  t = commitCellText(t, 1, 1, "=SUM(", parseFormula);
  assert.equal(t.cells[1][1].formula, undefined);
  assert.equal(t.cells[1][1].text[0].t, "=SUM(");
  t = commitCellText(t, 1, 1, "메모", parseFormula);
  assert.deepEqual(t.cells[1][1].text, [{ t: "메모" }]);
  t = commitCellText(t, 1, 1, "  ", parseFormula);
  assert.deepEqual(t.cells[1][1].text, []);
  assert.equal(commitCellText(t, 1, 1, "=", parseFormula).cells[1][1].formula, undefined);
});

test("addresses of picked cells and ranges", () => {
  const t = mergeCells(newTable(4, 3), { r1: 1, c1: 1, r2: 2, c2: 2 });
  assert.equal(addressOf(t, [1, 0], [1, 0], cellName), "A2");
  assert.equal(addressOf(t, [1, 0], [3, 0], cellName), "A2:A4");
  assert.equal(addressOf(t, [2, 2], [2, 2], cellName), "B2");   // inside a merged cell: its top-left
  assert.equal(addressOf(t, [3, 2], [0, 0], cellName), "A1:C4");
});

test("formula autocomplete follows the word at the caret", () => {
  const names = (text, caret = text.length) => formulaSuggestions(text, caret)?.items.map((x) => x.name) ?? null;
  assert.deepEqual(names("=su"), ["SUM"]);
  assert.equal(formulaSuggestions("=su", 3).start, 1);
  assert.ok(names("=").includes("SUM") && names("=").includes("ABOVE"));
  assert.deepEqual(names("=SUM(AB").sort(), ["ABOVE", "ABS"]);
  assert.equal(names("=SUM(ABOVE)"), null);
  assert.equal(names("=B2"), null);
  assert.equal(names("=12+3"), null);
  assert.equal(names("abc"), null);
  assert.equal(names('="su'), null);
  assert.equal(formulaSuggestions("=SUM(", 5).items.find((x) => x.name === "SUM").insert, "SUM(");
  assert.equal(formulaSuggestions("=SUM(", 5).items.find((x) => x.name === "ABOVE").insert, "ABOVE");
});

test("a total row sums the columns with numbers", () => {
  const isNumber = (cell) => !!cell.formula || readNumber(cell.text.map((x) => x.t ?? "").join("")) !== null;
  let t = grid([["item", "price", "qty"], ["a", "100", "x"], ["b", "250", "y"]]);
  t.headerRows = 1;
  t = addTotalRow(t, "합계", isNumber);
  assert.equal(t.cells.length, 4);
  assert.deepEqual(t.cells[3][0].text, [{ t: "합계" }]);
  assert.equal(t.cells[3][1].formula, "=SUM(ABOVE)");
  assert.equal(t.cells[3][2].formula, undefined);
  assert.equal(evaluateTable(t).get("3,1"), 350);
  assert.ok(isValidGrid(t));
});

test("a formula that names a range over and over stops at the work budget", () => {
  const rows = Array.from({ length: 38 }, () => Array.from({ length: 52 }, () => 1));
  rows[0][0] = { text: [], formula: `=COUNT(${Array(61).fill("A2:AZ38").join(",")})` };
  for (let c = 1; c < 52; c++) rows[0][c] = { text: [], formula: rows[0][0].formula };
  const started = Date.now();
  const results = evaluateTable(grid(rows));
  assert.ok(Date.now() - started < 1000);
  assert.equal(results.get("0,0"), 61 * 37 * 52);          // within the budget: still right
  assert.deepEqual(results.get("0,51"), { error: "#ERROR!" }); // past it: an error, at once
});

test("formulas leaning on each other in a long chain end in an error, not a crash", () => {
  const rows = Array.from({ length: 2000 }, (_, r) => [{ text: [], formula: r === 1999 ? "=1" : `=A${r + 2}+1` }]);
  const results = evaluateTable(grid(rows));
  assert.deepEqual(results.get("0,0"), { error: "#ERROR!" });
  assert.equal(results.get("1999,0"), 1);
  assert.equal(results.get("1700,0"), 300);
});

test("MIN and MAX take a whole table's worth of numbers", () => {
  const rows = Array.from({ length: 40 }, (_, r) => Array.from({ length: 50 }, (_, c) => r * 50 + c));
  rows[0][0] = { text: [], formula: `=MAX(${Array(50).fill("B1:AX40").join(",")})-MIN(B2:AX40)` };
  assert.equal(evaluateTable(grid(rows)).get("0,0"), 1999 - 51);
});
