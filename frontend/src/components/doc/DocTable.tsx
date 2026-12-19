import { evaluateTable, formatValue, isError, readNumber } from "@/lib/doc/formula";
import { inlineText, type CellBorder, type TableBlock, type TableCell } from "@/lib/doc/schema";
import { borderCss, shadeBg, shadeFg } from "@/lib/doc/table-style";
import { Inlines } from "./Inlines";
import { Caption } from "./Caption";
import type { DocModel } from "./model";

export { shadeBg, shadeFg };
const isHex = (s: string) => /^#[0-9a-f]{6}$/i.test(s);
const edge = (b: CellBorder | undefined) => (b ? borderCss(b) : undefined);

/** Black or white, whichever reads better on a fixed background colour. */
export function contrastText(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#ffffff";
}

export function cellStyle(cell: TableCell): React.CSSProperties {
  const style: React.CSSProperties = {};
  if (cell.bg) style.background = shadeBg(cell.bg);
  if (cell.color) style.color = shadeFg(cell.color);
  else if (cell.bg && isHex(cell.bg)) style.color = contrastText(cell.bg);
  if (cell.align) style.textAlign = cell.align;
  if (cell.vAlign) style.verticalAlign = cell.vAlign;
  const b = cell.borders;
  if (b?.top) style.borderTop = edge(b.top);
  if (b?.right) style.borderRight = edge(b.right);
  if (b?.bottom) style.borderBottom = edge(b.bottom);
  if (b?.left) style.borderLeft = edge(b.left);
  return style;
}

/**
 * A table on its full grid: merged cells with rowspan/colspan, header rows in <thead> (and header
 * columns as row headers) with scope, shades, borders, number formats in the page's language and
 * formulas evaluated here (the formula shows on hover).
 */
export function DocTable({ block, model }: { block: TableBlock; model: DocModel }) {
  const results = evaluateTable(block);
  const headerRows = block.headerRows ?? 0;
  const headerCols = block.headerCols ?? 0;
  const style = block.style ?? {};
  const tableStyle = {
    ...(style.border ? { "--doc-table-border": edge(style.border) } : {}),
    ...(style.frame ? { "--doc-table-frame": edge(style.frame) } : {}),
    ...(style.headerBg ? { "--doc-table-header-bg": shadeBg(style.headerBg) } : {}),
  } as React.CSSProperties;
  const caption = model.captions.get(block.id);

  const row = (cells: (TableCell | null)[], r: number) => (
    <tr key={r}>
      {cells.map((cell, c) => {
        if (!cell) return null;
        const header = cell.header || r < headerRows || c < headerCols;
        const Tag = header ? "th" : "td";
        const scope = !header ? undefined
          : r < headerRows ? ((cell.colSpan ?? 1) > 1 ? "colgroup" : "col")
          : (cell.rowSpan ?? 1) > 1 ? "rowgroup" : "row";
        let content: React.ReactNode;
        let numeric = false;
        let error = false;
        if (cell.formula) {
          const v = results.get(`${r},${c}`) ?? null;
          error = isError(v);
          numeric = typeof v === "number";
          content = formatValue(v, cell, model.locale);
        } else {
          const n = cell.format ? readNumber(inlineText(cell.text)) : null;
          numeric = n !== null;
          content = n !== null ? formatValue(n, cell, model.locale) : <Inlines runs={cell.text} model={model} />;
        }
        const cls = [numeric ? "num" : "", error ? "doc-formula-error" : ""].filter(Boolean).join(" ") || undefined;
        const st = cellStyle(cell);
        if (numeric && !cell.align) st.textAlign = "right";
        return (
          <Tag key={c} scope={scope} rowSpan={cell.rowSpan && cell.rowSpan > 1 ? cell.rowSpan : undefined}
            colSpan={cell.colSpan && cell.colSpan > 1 ? cell.colSpan : undefined}
            className={cls} style={Object.keys(st).length ? st : undefined} title={cell.formula}>
            {content}
          </Tag>
        );
      })}
    </tr>
  );

  const classes = ["doc-table", style.striped ? "striped" : "", style.compact ? "compact" : ""].filter(Boolean).join(" ");
  return (
    <figure className="doc-table-figure" id={`b-${block.id}`}>
      {/* A table's caption goes above it, centred; other figures have theirs below. */}
      {block.caption && caption && <Caption as="figcaption" className="doc-caption-top" kind="table" n={caption.n} runs={block.caption} model={model} />}
      <div className="doc-table-wrap">
        <table className={classes} style={tableStyle}>
          {block.colWidths && block.colWidths.length === (block.cells[0]?.length ?? 0) && (
            <colgroup>{block.colWidths.map((w, i) => <col key={i} style={{ width: `${(w * 100).toFixed(2)}%` }} />)}</colgroup>
          )}
          {headerRows > 0 && <thead>{block.cells.slice(0, headerRows).map((cells, r) => row(cells, r))}</thead>}
          <tbody>{block.cells.slice(headerRows).map((cells, i) => row(cells, i + headerRows))}</tbody>
        </table>
      </div>
    </figure>
  );
}
