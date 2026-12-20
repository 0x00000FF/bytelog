import { isBreak, isRefMark, isText, type Inline, type TextRun } from "@/lib/doc/schema";
import type { DocModel } from "./model";

/** What runs need: reference numbers, and (on the page, not in the lightbox) the citations' element ids. */
export type InlineModel = Pick<DocModel, "refs"> & Partial<Pick<DocModel, "citeIds">>;

/** http(s) links leave the site: a new tab, no opener, no referrer. mailto: and #anchors stay as they are. */
export const outbound = (href: string) =>
  /^https?:/i.test(href) ? ({ target: "_blank", rel: "noopener noreferrer" } as const) : {};

function Run({ run }: { run: TextRun }) {
  let node: React.ReactNode = run.t;
  if (run.code) node = <code className="doc-inline-code">{node}</code>;
  if (run.s) node = <s>{node}</s>;
  if (run.u) node = <u>{node}</u>;
  if (run.i) node = <em>{node}</em>;
  if (run.b) node = <strong>{node}</strong>;
  if (run.href) node = <a href={run.href} {...outbound(run.href)}>{node}</a>;
  return node;
}

/**
 * Inline runs: text with its marks and links, line breaks, and citations as superscript numbers
 * that point at the reference list (#ref-<n>). Neighbouring runs with the same side note are one
 * dotted span that carries the note (shown on hover or tap, see DocInteractive). Server-safe (no hooks).
 */
export function Inlines({ runs, model }: { runs: Inline[]; model: InlineModel | null }) {
  const out: React.ReactNode[] = [];
  for (let i = 0; i < runs.length; i++) {
    const x = runs[i];
    if (isBreak(x)) { out.push(<br key={i} />); continue; }
    if (isRefMark(x)) {
      const n = model?.refs.get(x.ref);
      if (n === undefined) continue;
      out.push(
        <sup key={i} className="doc-cite" id={model?.citeIds?.get(x)}>
          <a href={`#ref-${n}`} data-cite={n}>{n}</a>
        </sup>,
      );
      continue;
    }
    if (!x.note) { out.push(<Run key={i} run={x} />); continue; }
    const start = i;
    const inside: React.ReactNode[] = [];
    for (; i < runs.length; i++) {
      const y = runs[i];
      if (!isText(y) || y.note !== x.note) break;
      inside.push(<Run key={i} run={y} />);
    }
    i--;
    out.push(<span key={start} className="doc-note" tabIndex={0} data-note={x.note}>{inside}</span>);
  }
  return out;
}
