import { inlineText, inlinesOf, newId, type Block, type TableCell } from "../../lib/doc/schema";
import {
  enParagraphs, jaText, koDefinitions, koItems, koParagraphs, koTable, zhArticle, type KoLength,
} from "../../lib/doc/lorem";

/** Placeholder text as post blocks (the editor's lorem ipsum popover). */

export type KoForm = "paragraphs" | "table" | "list" | "ordered" | "definitions";
export type ZhLength = 100 | 200 | 300 | 500 | 1000;

export type LoremOptions =
  | { lang: "ko"; count: number; length: KoLength; form: KoForm; cut: number; columns?: number }
  | { lang: "ja"; mode: "paragraphs" | "sentences" | "words"; count: number; sample: boolean }
  | { lang: "zh"; length: ZhLength }
  | { lang: "en"; count: number };

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number.isFinite(n) ? n : min)));

const paragraph = (t: string): Block => ({ id: newId(), type: "paragraph", text: t ? [{ t }] : [] });
const cell = (t: string): TableCell => ({ text: t ? [{ t }] : [] });

export function loremBlocks(o: LoremOptions, rand: () => number = Math.random): Block[] {
  switch (o.lang) {
    case "ko": {
      const count = clamp(o.count, 1, 10);
      const cut = clamp(o.cut, 0, 100_000);
      switch (o.form) {
        case "paragraphs": return koParagraphs(count, o.length, cut, rand).map(paragraph);
        case "table": {
          const rows = koTable(count, clamp(o.columns ?? 3, 1, 8), rand);
          return [{ id: newId(), type: "table", cells: rows.map((r) => r.map(cell)), headerRows: 1 }];
        }
        case "list": case "ordered":
          return [{ id: newId(), type: "list", ordered: o.form === "ordered", items: koItems(count, cut, rand).map((t) => [{ t }]) }];
        case "definitions":
          return [{
            id: newId(), type: "list", ordered: false,
            items: koDefinitions(count, rand).map(([term, desc]) => [{ t: term, b: true }, { t: ` — ${desc}` }]),
          }];
      }
      return [];
    }
    case "ja": {
      const count = clamp(o.count, 1, o.mode === "words" ? 500 : o.mode === "sentences" ? 50 : 10);
      return jaText(o.mode, count, o.sample, rand).map(paragraph);
    }
    case "zh": {
      const { title, paragraphs } = zhArticle(o.length, rand);
      return [{ id: newId(), type: "heading", level: 2, text: [{ t: title }] }, ...paragraphs.map(paragraph)];
    }
    case "en": return enParagraphs(clamp(o.count, 1, 10), rand).map(paragraph);
  }
}

/** The blocks' text, cut to about `max` characters. */
export function loremPreview(blocks: Block[], max = 200): string {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.type === "table") parts.push(b.cells.map((r) => r.map((c) => (c ? inlineText(c.text) : "")).join(" | ")).join("\n"));
    else for (const runs of inlinesOf(b)) parts.push(inlineText(runs));
  }
  const text = parts.join("\n");
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
