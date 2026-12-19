import { isBreak, isRefMark, type Inline, type TextRun } from "@/lib/doc/schema";
import type { DocModel } from "./model";

/** What runs need: reference numbers, and (on the page, not in the lightbox) the citations' element ids. */
export type InlineModel = Pick<DocModel, "refs"> & Partial<Pick<DocModel, "citeIds">>;

/** http(s) links leave the site: no opener, no referrer. mailto: links need neither. */
export const linkRel = (href: string) => (/^https?:/i.test(href) ? "noopener noreferrer" : undefined);

function Run({ run }: { run: TextRun }) {
  let node: React.ReactNode = run.t;
  if (run.code) node = <code className="doc-inline-code">{node}</code>;
  if (run.s) node = <s>{node}</s>;
  if (run.u) node = <u>{node}</u>;
  if (run.i) node = <em>{node}</em>;
  if (run.b) node = <strong>{node}</strong>;
  if (run.href) node = <a href={run.href} rel={linkRel(run.href)}>{node}</a>;
  return node;
}

/**
 * Inline runs: text with its marks and links, line breaks, and citations as superscript numbers
 * that point at the reference list (#ref-<n>). Server-safe (no hooks).
 */
export function Inlines({ runs, model }: { runs: Inline[]; model: InlineModel | null }) {
  return runs.map((x, i) => {
    if (isBreak(x)) return <br key={i} />;
    if (isRefMark(x)) {
      const n = model?.refs.get(x.ref);
      if (n === undefined) return null;
      return (
        <sup key={i} className="doc-cite" id={model?.citeIds?.get(x)}>
          <a href={`#ref-${n}`} data-cite={n}>{n}</a>
        </sup>
      );
    }
    return <Run key={i} run={x} />;
  });
}
