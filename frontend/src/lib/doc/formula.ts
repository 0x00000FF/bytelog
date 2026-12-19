/**
 * Table formulas: "=SUM(B2:B5)*1.1", "=IF(C3>100, \"over\", \"ok\")", "=ROUND(AVERAGE(B2:D2), 1)".
 * A small parser and evaluator of our own (no eval: the site's CSP forbids it, and table cells are
 * user content). Shared by the editor and the renderer so both show the same results.
 *
 * Grammar
 *   formula    = "=" compare
 *   compare    = concat [ ("=" | "<>" | "<" | "<=" | ">" | ">=") concat ]
 *   concat     = additive { "&" additive }
 *   additive   = term { ("+" | "-") term }
 *   term       = power { ("*" | "/") power }
 *   power      = unary [ "^" power ]
 *   unary      = ("-" | "+") unary | postfix
 *   postfix    = primary [ "%" ]
 *   primary    = number | string | TRUE | FALSE | cell | range | name "(" [ args ] ")" | "(" compare ")"
 *   cell       = [$]COL[$]ROW   (A1, $B$2; columns A..AZ)
 *   range      = cell ":" cell  (only as a function argument)
 *              | ABOVE | BELOW | LEFT | RIGHT
 *                 (like a word processor's table formulas: the cells above / below in the same
 *                  column, or left / right in the same row, from the formula's own cell; header
 *                  rows and columns are left out)
 *
 * Values are numbers, strings or booleans; errors are values too ("#REF!", "#DIV/0!", "#VALUE!",
 * "#NAME?", "#CYCLE!", "#ERROR!") and spread through whatever uses them, like a spreadsheet.
 * A referenced text cell counts as a number when it reads as one ("1,234.5", "12%", "-3"),
 * otherwise as text; an empty cell is 0 in arithmetic and skipped by SUM/AVERAGE/COUNT/MIN/MAX.
 */

import type { TableBlock, TableCell } from "./schema";
import { inlineText } from "./schema";

export type FormulaError = "#REF!" | "#DIV/0!" | "#VALUE!" | "#NAME?" | "#CYCLE!" | "#ERROR!" | "#NUM!";
export type Value = number | string | boolean | null | { error: FormulaError };

const err = (e: FormulaError): Value => ({ error: e });
export const isError = (v: Value): v is { error: FormulaError } => typeof v === "object" && v !== null && "error" in v;

// ---- tokens --------------------------------------------------------------------------------------

type Tok =
  | { k: "num"; v: number } | { k: "str"; v: string } | { k: "err"; v: FormulaError } | { k: "cell"; col: number; row: number }
  | { k: "name"; v: string } | { k: "op"; v: string } | { k: "(" } | { k: ")" } | { k: "," } | { k: ":" };

const colNumber = (letters: string) => [...letters].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
export const colName = (index: number): string =>
  index < 26 ? String.fromCharCode(65 + index) : colName(Math.floor(index / 26) - 1) + String.fromCharCode(65 + (index % 26));
export const cellName = (row: number, col: number) => `${colName(col)}${row + 1}`;

function tokenize(src: string): Tok[] | null {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    const rest = src.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/.exec(rest))) { out.push({ k: "num", v: Number(m[0]) }); i += m[0].length; continue; }
    if (ch === '"') {
      let j = i + 1, v = "";
      for (;;) {
        if (j >= src.length) return null;
        if (src[j] === '"') { if (src[j + 1] === '"') { v += '"'; j += 2; continue; } break; }
        v += src[j++];
      }
      out.push({ k: "str", v }); i = j + 1; continue;
    }
    // Error literals: what the editor writes for references to deleted cells (=SUM(#REF!)+B2).
    if ((m = /^#(REF!|DIV\/0!|VALUE!|NAME\?|CYCLE!|ERROR!|NUM!)/i.exec(rest))) {
      out.push({ k: "err", v: `#${m[1].toUpperCase()}` as FormulaError }); i += m[0].length; continue;
    }
    if ((m = /^\$?([A-Za-z]{1,2})\$?(\d{1,4})(?![A-Za-z0-9_(])/.exec(rest))) {
      out.push({ k: "cell", col: colNumber(m[1].toUpperCase()), row: Number(m[2]) - 1 }); i += m[0].length; continue;
    }
    if ((m = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(rest))) { out.push({ k: "name", v: m[0].toUpperCase() }); i += m[0].length; continue; }
    if ((m = /^(<=|>=|<>|[-+*/^%&=<>])/.exec(rest))) { out.push({ k: "op", v: m[0] }); i += m[0].length; continue; }
    if (ch === "(" || ch === ")" || ch === "," || ch === ":") { out.push({ k: ch } as Tok); i++; continue; }
    if (ch === ";") { out.push({ k: "," }); i++; continue; } // locales that separate arguments with ";"
    return null;
  }
  return out;
}

// ---- syntax tree -----------------------------------------------------------------------------------

type Node =
  | { t: "lit"; v: Value } | { t: "cell"; row: number; col: number }
  | { t: "range"; r1: number; c1: number; r2: number; c2: number }
  | { t: "dir"; dir: "ABOVE" | "BELOW" | "LEFT" | "RIGHT" }
  | { t: "un"; op: string; a: Node } | { t: "bin"; op: string; a: Node; b: Node } | { t: "pct"; a: Node }
  | { t: "call"; name: string; args: Node[] };

class Parser {
  private i = 0;
  private toks: Tok[];
  constructor(toks: Tok[]) { this.toks = toks; }
  private peek() { return this.toks[this.i]; }
  private isOp(...ops: string[]) { const t = this.peek(); return t?.k === "op" && ops.includes(t.v); }
  private take() { return this.toks[this.i++]; }

  parse(): Node | null {
    const n = this.compare();
    return n && this.i === this.toks.length ? n : null;
  }
  private compare(): Node | null {
    const a = this.concat();
    if (a && this.isOp("=", "<>", "<", "<=", ">", ">=")) {
      const op = (this.take() as { v: string }).v;
      const b = this.concat();
      return b ? { t: "bin", op, a, b } : null;
    }
    return a;
  }
  private binary(next: () => Node | null, ops: string[]): Node | null {
    let a = next();
    while (a && this.isOp(...ops)) {
      const op = (this.take() as { v: string }).v;
      const b = next();
      if (!b) return null;
      a = { t: "bin", op, a, b };
    }
    return a;
  }
  private concat = (): Node | null => this.binary(this.additive, ["&"]);
  private additive = (): Node | null => this.binary(this.term, ["+", "-"]);
  private term = (): Node | null => this.binary(this.power, ["*", "/"]);
  private power = (): Node | null => {
    const a = this.unary();
    if (a && this.isOp("^")) { this.take(); const b = this.power(); return b ? { t: "bin", op: "^", a, b } : null; }
    return a;
  };
  private unary = (): Node | null => {
    if (this.isOp("-", "+")) { const op = (this.take() as { v: string }).v; const a = this.unary(); return a ? { t: "un", op, a } : null; }
    let a = this.primary();
    while (a && this.isOp("%")) { this.take(); a = { t: "pct", a }; }
    return a;
  };
  private primary(): Node | null {
    const t = this.take();
    if (!t) return null;
    switch (t.k) {
      case "num": return { t: "lit", v: t.v };
      case "str": return { t: "lit", v: t.v };
      case "err": return { t: "lit", v: err(t.v) };
      case "cell": {
        if (this.peek()?.k === ":") {
          this.take();
          const u = this.take();
          if (u?.k !== "cell") return null;
          return { t: "range", r1: Math.min(t.row, u.row), c1: Math.min(t.col, u.col), r2: Math.max(t.row, u.row), c2: Math.max(t.col, u.col) };
        }
        return { t: "cell", row: t.row, col: t.col };
      }
      case "name": {
        if (t.v === "TRUE" || t.v === "FALSE") return { t: "lit", v: t.v === "TRUE" };
        if ((t.v === "ABOVE" || t.v === "BELOW" || t.v === "LEFT" || t.v === "RIGHT") && this.peek()?.k !== "(") return { t: "dir", dir: t.v };
        if (this.peek()?.k !== "(") return { t: "lit", v: err("#NAME?") };
        this.take();
        const args: Node[] = [];
        if (this.peek()?.k !== ")") {
          for (;;) {
            const a = this.compare();
            if (!a) return null;
            args.push(a);
            if (this.peek()?.k === ",") { this.take(); continue; }
            break;
          }
        }
        if (this.take()?.k !== ")") return null;
        return { t: "call", name: t.v, args };
      }
      case "(": {
        const a = this.compare();
        return a && this.take()?.k === ")" ? a : null;
      }
      default: return null;
    }
  }
}

/** The parsed formula, or null when it isn't one ("=" missing, syntax error, too long). */
export function parseFormula(src: string): Node | null {
  const s = src.trim();
  if (!s.startsWith("=") || s.length > 500) return null;
  const toks = tokenize(s.slice(1));
  return toks ? new Parser(toks).parse() : null;
}

// ---- evaluation --------------------------------------------------------------------------------------

/** "1,234.5" → 1234.5, "12%" → 0.12, "-3" → -3; anything else is text. */
export function readNumber(text: string): number | null {
  const s = text.trim().replace(/[\s,_]/g, "");
  const m = /^([-+]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?)(%?)$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return m[5] ? n / 100 : n;
}

const toNumber = (v: Value): number | { error: FormulaError } => {
  if (isError(v)) return v;
  if (v === null) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = readNumber(v);
  return n === null ? { error: "#VALUE!" } : n;
};
const toText = (v: Value) => (v === null ? "" : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : String(v));
const finite = (n: number): Value => (Number.isFinite(n) ? n : err("#NUM!"));

/**
 * Evaluates every formula cell of a table. Returns the value of each cell by "row,col" for
 * formula cells (and nothing for the others). Unknown functions give #NAME?, references off the
 * table #REF!, loops #CYCLE!.
 */
/** Cell reads one table's formulas may add up to, and how deep formulas may lean on each other. */
const MAX_WORK = 200_000;
const MAX_DEPTH = 400;

export function evaluateTable(table: TableBlock): Map<string, Value> {
  const rows = table.cells.length;
  const cols = rows ? table.cells[0].length : 0;
  const results = new Map<string, Value>();
  const state = new Map<string, "busy" | "done">();
  const parsed = new Map<string, Node | null>();

  const cellAt = (r: number, c: number): TableCell | null | undefined => table.cells[r]?.[c];
  const headerRows = table.headerRows ?? 0;
  const headerCols = table.headerCols ?? 0;
  // The formula cell being evaluated, for ABOVE / BELOW / LEFT / RIGHT.
  const at: [number, number][] = [];
  // What one table may cost: a formula may name the same range over and over, and cells may lean
  // on each other in long chains. Past the budget every further formula is an error, at once.
  let work = 0;
  const spent = () => ++work > MAX_WORK;

  const valueOf = (r: number, c: number): Value => {
    if (r < 0 || c < 0 || r >= rows || c >= cols) return err("#REF!");
    const cell = cellAt(r, c);
    if (!cell) return null; // covered by a merged cell: empty
    if (!cell.formula) {
      const text = inlineText(cell.text).trim();
      if (!text) return null;
      return readNumber(text) ?? text;
    }
    const key = `${r},${c}`;
    if (state.get(key) === "busy") return err("#CYCLE!");
    if (state.get(key) === "done") return results.get(key) ?? null;
    if (spent()) {
      results.set(key, err("#ERROR!"));
      state.set(key, "done");
      return err("#ERROR!");
    }
    if (at.length >= MAX_DEPTH) return err("#ERROR!");
    state.set(key, "busy");
    if (!parsed.has(key)) parsed.set(key, parseFormula(cell.formula));
    const node = parsed.get(key);
    at.push([r, c]);
    const v = node ? evalNode(node) : err("#ERROR!");
    at.pop();
    // A cycle anywhere in the chain marks every cell on it.
    results.set(key, v);
    state.set(key, "done");
    return v;
  };

  /** ABOVE / BELOW / LEFT / RIGHT as a range from the current formula cell (empty when there is none). */
  const dirRange = (dir: Extract<Node, { t: "dir" }>["dir"]): Extract<Node, { t: "range" }> | null => {
    const [r, c] = at[at.length - 1] ?? [0, 0];
    switch (dir) {
      case "ABOVE": return r - 1 >= headerRows ? { t: "range", r1: headerRows, c1: c, r2: r - 1, c2: c } : null;
      case "BELOW": return r + 1 < rows ? { t: "range", r1: r + 1, c1: c, r2: rows - 1, c2: c } : null;
      case "LEFT": return c - 1 >= headerCols ? { t: "range", r1: r, c1: headerCols, r2: r, c2: c - 1 } : null;
      default: return c + 1 < cols ? { t: "range", r1: r, c1: c + 1, r2: r, c2: cols - 1 } : null;
    }
  };

  const rangeValues = (n: Extract<Node, { t: "range" }>): Value[] | { error: FormulaError } => {
    if (n.r2 >= rows || n.c2 >= cols) return { error: "#REF!" };
    const out: Value[] = [];
    for (let r = n.r1; r <= n.r2; r++) {
      for (let c = n.c1; c <= n.c2; c++) {
        if (spent()) return { error: "#ERROR!" };
        out.push(valueOf(r, c));
      }
    }
    return out;
  };

  /** Arguments flattened (ranges expanded), for the aggregate functions. */
  const flatArgs = (args: Node[]): Value[] | { error: FormulaError } => {
    const out: Value[] = [];
    for (const a of args) {
      if (a.t === "dir") {
        const range = dirRange(a.dir);
        if (!range) continue;
        const vs = rangeValues(range);
        if (!Array.isArray(vs)) return vs;
        for (const v of vs) out.push(v);
      } else if (a.t === "range") {
        const vs = rangeValues(a);
        if (!Array.isArray(vs)) return vs;
        for (const v of vs) out.push(v);
      } else out.push(evalNode(a));
    }
    return out;
  };

  const numbersOf = (vs: Value[]): number[] | { error: FormulaError } => {
    const out: number[] = [];
    for (const v of vs) {
      if (isError(v)) return v;
      if (typeof v === "number") out.push(v);
      else if (typeof v === "boolean") out.push(v ? 1 : 0);
      // text and empty cells are skipped, like a spreadsheet
    }
    return out;
  };

  const evalNode = (n: Node): Value => {
    switch (n.t) {
      case "lit": return n.v;
      case "cell": return valueOf(n.row, n.col);
      case "range": case "dir": return err("#VALUE!"); // a range outside a function
      case "pct": { const a = toNumber(evalNode(n.a)); return isError(a) ? a : a / 100; }
      case "un": { const a = toNumber(evalNode(n.a)); return isError(a) ? a : n.op === "-" ? -a : a; }
      case "bin": {
        const av = evalNode(n.a), bv = evalNode(n.b);
        if (isError(av)) return av;
        if (isError(bv)) return bv;
        if (n.op === "&") return toText(av) + toText(bv);
        if (["=", "<>", "<", "<=", ">", ">="].includes(n.op)) {
          const an = typeof av === "string" ? null : toNumber(av), bn = typeof bv === "string" ? null : toNumber(bv);
          const cmp = an !== null && bn !== null && !isError(an) && !isError(bn)
            ? an - bn
            : toText(av).localeCompare(toText(bv));
          switch (n.op) {
            case "=": return cmp === 0;
            case "<>": return cmp !== 0;
            case "<": return cmp < 0;
            case "<=": return cmp <= 0;
            case ">": return cmp > 0;
            default: return cmp >= 0;
          }
        }
        const a = toNumber(av), b = toNumber(bv);
        if (isError(a)) return a;
        if (isError(b)) return b;
        switch (n.op) {
          case "+": return finite(a + b);
          case "-": return finite(a - b);
          case "*": return finite(a * b);
          case "/": return b === 0 ? err("#DIV/0!") : finite(a / b);
          default: return finite(a ** b);
        }
      }
      case "call": return call(n.name, n.args);
    }
  };

  const call = (name: string, args: Node[]): Value => {
    const aggregate = (f: (ns: number[]) => Value): Value => {
      const vs = flatArgs(args);
      if (!Array.isArray(vs)) return vs;
      const ns = numbersOf(vs);
      return Array.isArray(ns) ? f(ns) : ns;
    };
    const arg = (i: number) => (args[i] ? (args[i].t === "range" || args[i].t === "dir" ? err("#VALUE!") : evalNode(args[i])) : null);
    const num = (i: number) => toNumber(arg(i));
    switch (name) {
      case "SUM": return aggregate((ns) => finite(ns.reduce((s, x) => s + x, 0)));
      case "PRODUCT": return aggregate((ns) => finite(ns.reduce((s, x) => s * x, 1)));
      case "AVERAGE": case "AVG": return aggregate((ns) => (ns.length ? finite(ns.reduce((s, x) => s + x, 0) / ns.length) : err("#DIV/0!")));
      case "MIN": return aggregate((ns) => (ns.length ? ns.reduce((m, x) => (x < m ? x : m)) : 0));
      case "MAX": return aggregate((ns) => (ns.length ? ns.reduce((m, x) => (x > m ? x : m)) : 0));
      case "MEDIAN": return aggregate((ns) => {
        if (!ns.length) return err("#NUM!");
        const s = [...ns].sort((x, y) => x - y), m = s.length >> 1;
        return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
      });
      case "COUNT": return aggregate((ns) => ns.length);
      case "COUNTA": {
        const vs = flatArgs(args);
        return Array.isArray(vs) ? vs.filter((v) => v !== null && v !== "").length : vs;
      }
      case "ROUND": case "ROUNDUP": case "ROUNDDOWN": {
        const x = num(0), d = args[1] ? num(1) : 0;
        if (isError(x)) return x;
        if (isError(d)) return d;
        const f = 10 ** Math.trunc(d);
        const scaled = x * f;
        const r = name === "ROUND" ? Math.sign(scaled) * Math.round(Math.abs(scaled) + Number.EPSILON)
          : name === "ROUNDUP" ? Math.sign(scaled) * Math.ceil(Math.abs(scaled)) : Math.trunc(scaled);
        return finite(r / f);
      }
      case "ABS": { const x = num(0); return isError(x) ? x : Math.abs(x); }
      case "SQRT": { const x = num(0); return isError(x) ? x : x < 0 ? err("#NUM!") : Math.sqrt(x); }
      case "MOD": {
        const a = num(0), b = num(1);
        if (isError(a)) return a;
        if (isError(b)) return b;
        return b === 0 ? err("#DIV/0!") : a - b * Math.floor(a / b);
      }
      case "POWER": { const a = num(0), b = num(1); return isError(a) ? a : isError(b) ? b : finite(a ** b); }
      case "IF": {
        if (args.length < 2 || args.length > 3) return err("#VALUE!");
        const c = arg(0);
        if (isError(c)) return c;
        const truthy = typeof c === "string" ? c.length > 0 : !!toNumber(c);
        return truthy ? arg(1) : args[2] ? arg(2) : false;
      }
      case "AND": case "OR": {
        const vs = flatArgs(args);
        if (!Array.isArray(vs)) return vs;
        const bs: boolean[] = [];
        for (const v of vs) { if (isError(v)) return v; if (v !== null) bs.push(typeof v === "string" ? v.length > 0 : !!toNumber(v)); }
        return name === "AND" ? bs.every(Boolean) : bs.some(Boolean);
      }
      case "NOT": { const v = arg(0); return isError(v) ? v : !toNumber(v); }
      case "CONCAT": {
        const vs = flatArgs(args);
        if (!Array.isArray(vs)) return vs;
        const e = vs.find(isError);
        return e ?? vs.map(toText).join("");
      }
      default: return err("#NAME?");
    }
  };

  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      if (table.cells[r][c]?.formula) valueOf(r, c);
  return results;
}

/** A value as cell text, with the cell's number format (locale: the page's language). */
export function formatValue(v: Value, cell: Pick<TableCell, "format">, locale: string): string {
  if (isError(v)) return v.error;
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "string") return v;
  const f = cell.format;
  const digits = f?.decimals;
  const opts: Intl.NumberFormatOptions = {
    useGrouping: f?.grouping ?? true,
    ...(digits !== undefined ? { minimumFractionDigits: digits, maximumFractionDigits: digits } : { maximumFractionDigits: 10 }),
  };
  if (f?.kind === "percent") return new Intl.NumberFormat(locale, { ...opts, style: "percent" }).format(v);
  if (f?.kind === "currency" && f.currency)
    // "narrowSymbol": ¥51,700 rather than JP¥51,700 on a Korean page.
    return new Intl.NumberFormat(locale, { ...opts, style: "currency", currency: f.currency, currencyDisplay: "narrowSymbol" }).format(v);
  return new Intl.NumberFormat(locale, opts).format(v);
}
