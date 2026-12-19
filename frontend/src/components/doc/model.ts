import type { Messages } from "@/i18n/messages";
import {
  blocksOf, captionNumbers, equationNumbers, inlinesOf, isRefMark, layoutGroups, refNumbers,
  type Block, type CaptionKind, type Doc, type ImageBlock, type Inline, type LayoutGroup, type RefMark,
} from "@/lib/doc/schema";

export type DocMessages = Messages["doc"];

/** What every block of one document needs while it renders (computed once, server or client alike). */
export interface DocModel {
  doc: Doc;
  t: DocMessages;
  /** The page's language, for numbers and dates. */
  locale: string;
  refs: Map<string, number>;
  captions: Map<string, { kind: CaptionKind; n: number }>;
  equations: Map<string, number>;
  /** The element id of each citation, in reading order (#cite-<n>-<k>). */
  citeIds: WeakMap<RefMark, string>;
  /** Each reference's citations, by ref id: element ids to link back to. */
  citedFrom: Map<string, string[]>;
  /** The images, in reading order (the lightbox steps through them). */
  images: ImageBlock[];
  groups: LayoutGroup[];
}

export function buildModel(doc: Doc, t: DocMessages, locale: string): DocModel {
  const refs = refNumbers(doc);
  const citeIds = new WeakMap<RefMark, string>();
  const citedFrom = new Map<string, string[]>();
  const images: ImageBlock[] = [];
  for (const block of blocksOf(doc)) {
    if (block.type === "image") images.push(block);
    for (const runs of inlinesOf(block))
      for (const x of runs) {
        if (!isRefMark(x)) continue;
        const n = refs.get(x.ref);
        if (n === undefined) continue;
        const list = citedFrom.get(x.ref) ?? [];
        const id = `cite-${n}-${list.length + 1}`;
        list.push(id);
        citedFrom.set(x.ref, list);
        citeIds.set(x, id);
      }
  }
  return {
    doc, t, locale, refs, captions: captionNumbers(doc), equations: equationNumbers(doc), citeIds, citedFrom, images,
    groups: layoutGroups(doc) ?? fallbackGroups(doc),
  };
}

/** A document whose spans don't add up still shows: every row on its own. */
function fallbackGroups(doc: Doc): LayoutGroup[] {
  return doc.rows.map((row) => ({
    rows: [row], columns: row.blocks.length, widths: undefined,
    placements: row.blocks.map((block: Block, c: number) => ({ block, row, column: c + 1, rowStart: 1, rowSpan: 1 })),
  }));
}

export const captionLabel = (t: DocMessages, kind: CaptionKind) =>
  kind === "figure" ? t.figure : kind === "table" ? t.table : kind === "code" ? t.code : t.video;

export type { Inline };
