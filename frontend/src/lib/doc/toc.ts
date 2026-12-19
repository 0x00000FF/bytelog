import { blocksOf, inlineText, type Doc } from "./schema";

/** One entry of a post's table of contents: a heading block, as plain text. */
export interface TocItem {
  /** The heading block's id; the heading's element id is `headingId(id)` (the same in every translation). */
  id: string;
  /** 0 for the highest heading level the document uses, 1 for the next one used, and so on. */
  depth: number;
  text: string;
}

/** Fewer headings than this: no table of contents. */
export const TOC_MIN_HEADINGS = 2;

export const headingId = (blockId: string) => `h-${blockId}`;

/**
 * The headings of a document in reading order, for its table of contents. Marks, links and
 * citation numbers go; line breaks become spaces; empty headings are left out. Depths count only
 * the levels the document actually uses, from its highest (h2 and h4 alone indent once). A
 * document with fewer than two headings has none.
 */
export function docToc(doc: Doc): TocItem[] {
  const found: { id: string; level: number; text: string }[] = [];
  for (const block of blocksOf(doc)) {
    if (block.type !== "heading") continue;
    const text = inlineText(block.text).replace(/\s+/g, " ").trim();
    if (text) found.push({ id: block.id, level: block.level, text });
  }
  if (found.length < TOC_MIN_HEADINGS) return [];
  const levels = [...new Set(found.map((h) => h.level))].sort((a, b) => a - b);
  return found.map((h) => ({ id: h.id, depth: levels.indexOf(h.level), text: h.text }));
}
