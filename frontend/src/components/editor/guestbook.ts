import { Fragment, type Node as PMNode } from "prosemirror-model";
import { Plugin } from "prosemirror-state";
import { newId } from "@/lib/doc/schema";
import { schema } from "./schema";

/**
 * The guestbook's editor holds only what a guestbook entry may: plain paragraphs (line breaks
 * included) and, when `allowImages`, pictures without captions, one block per row. Its toolbar,
 * menus, keys and paste never make anything else; this is the net under them. Whatever still gets
 * in (dropped HTML, the browser's own editing) is made plain at once: marks and citations go,
 * headings, quotes, lists and code become paragraphs, other blocks are removed, rows are split.
 * The server refuses anything else regardless (GuestbookRules).
 */

const n = schema.nodes;

/** Text and line breaks only, without marks. */
function plainInline(content: Fragment): PMNode[] {
  const out: PMNode[] = [];
  content.forEach((node) => {
    if (node.isText) out.push(schema.text(node.text!));
    else if (node.type === n.hard_break) out.push(n.hard_break.create());
  });
  return out;
}

/** Text with newlines as paragraph content. */
function textWithBreaks(text: string): PMNode[] {
  const out: PMNode[] = [];
  text.split("\n").forEach((line, i) => {
    if (i) out.push(n.hard_break.create());
    if (line) out.push(schema.text(line));
  });
  return out;
}

/** What a block becomes in the guestbook: itself, a paragraph, or nothing. */
function plainBlock(block: PMNode, allowImages: boolean): PMNode | null {
  const id = (block.attrs.id as string) || newId();
  switch (block.type) {
    case n.paragraph:
    case n.heading:
    case n.quote: {
      const content = plainInline(block.content);
      const same = block.type === n.paragraph && content.length === block.childCount
        && content.every((c, i) => c.sameMarkup(block.child(i)) && c.text === block.child(i).text);
      return same ? block : n.paragraph.create({ id }, content);
    }
    case n.list: {
      const content: PMNode[] = [];
      block.forEach((item, _, i) => {
        if (i) content.push(n.hard_break.create());
        content.push(...plainInline(item.content));
      });
      return n.paragraph.create({ id }, content);
    }
    case n.code_block:
      return n.paragraph.create({ id }, textWithBreaks(block.firstChild?.textContent ?? ""));
    case n.image: {
      if (!allowImages) return null;
      const caption = block.lastChild;
      return caption?.type === n.caption && caption.content.size > 0 ? n.image.create(block.attrs, n.caption.create()) : block;
    }
    case n.upload:
      return allowImages ? block : null;
    default:
      return null;
  }
}

export const guestbookGuard = (allowImages: boolean) => new Plugin({
  appendTransaction: (trs, _old, state) => {
    if (!trs.some((t) => t.docChanged)) return null;
    const tr = state.tr;
    const doc = state.doc;
    // Rows to rewrite, last first so earlier positions stay put.
    const fixes: { from: number; to: number; rows: PMNode[] }[] = [];
    doc.forEach((row, rowPos) => {
      const blocks: PMNode[] = [];
      row.forEach((b) => { const p = plainBlock(b, allowImages); if (p) blocks.push(p); });
      const same = row.childCount === 1 && blocks.length === 1 && blocks[0] === row.firstChild && !row.attrs.spans && !row.attrs.widths;
      if (same) return;
      fixes.push({
        from: rowPos, to: rowPos + row.nodeSize,
        rows: blocks.map((b, i) => n.row.create({ id: i === 0 ? row.attrs.id : newId() }, b)),
      });
    });
    // A document keeps one row at least: an empty paragraph when nothing else is left.
    const left = doc.childCount - fixes.length + fixes.reduce((k, f) => k + f.rows.length, 0);
    if (left === 0 && fixes.length) fixes[0].rows = [n.row.create({ id: newId() }, n.paragraph.create({ id: newId() }))];
    for (const f of fixes.reverse()) {
      if (f.rows.length) tr.replaceWith(f.from, f.to, f.rows);
      else tr.delete(f.from, f.to);
    }
    for (const mark of Object.values(schema.marks)) tr.removeMark(0, tr.doc.content.size, mark);
    if ((tr.doc.attrs.refs as unknown[])?.length) tr.setDocAttribute("refs", []);
    if (tr.doc.attrs.thumbnail) tr.setDocAttribute("thumbnail", null);
    return tr.docChanged ? tr.setMeta("guestbook", true) : null;
  },
});
