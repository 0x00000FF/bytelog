import type { Fragment, Node as PMNode } from "prosemirror-model";
import { Plugin } from "prosemirror-state";
import { newId } from "@/lib/doc/schema";
import type { Features } from "@/lib/editor-features";
import { schema } from "./schema";

/**
 * Each editor holds only what its place allows (lib/editor-features): a post, a comment or the
 * guestbook. Its toolbar, menus, keys and paste offer nothing else; this is the net under them.
 * The server refuses anything else regardless.
 */

const n = schema.nodes;

/** Text with newlines as paragraph content. */
function textWithBreaks(text: string): PMNode[] {
  const out: PMNode[] = [];
  text.split("\n").forEach((line, i) => {
    if (i) out.push(n.hard_break.create());
    if (line) out.push(schema.text(line));
  });
  return out;
}

/** Inline content without the marks and citations the editor may not make here. */
function keepInline(content: Fragment, f: Features): PMNode[] {
  const out: PMNode[] = [];
  content.forEach((node) => {
    if (node.type === n.citation) { if (f.has("cite")) out.push(node); return; }
    if (node.isText) {
      const marks = node.marks.filter((m) => MARK_FEATURE[m.type.name] && f.has(MARK_FEATURE[m.type.name]));
      out.push(marks.length === node.marks.length ? node : schema.text(node.text!, marks));
    } else out.push(node);
  });
  return out;
}

const MARK_FEATURE: Record<string, string> = { b: "bold", i: "italic", u: "underline", s: "strike", code: "inlineCode", link: "link", note: "note" };

const sameContent = (a: PMNode, b: PMNode[]) => b.length === a.childCount && b.every((c, i) => c === a.child(i));

/** A block's caption, kept or emptied. */
function withCaption(block: PMNode, f: Features): PMNode {
  if (f.has("caption")) return block;
  const caption = block.lastChild;
  if (caption?.type !== n.caption || caption.content.size === 0) return block;
  const kids: PMNode[] = [];
  block.forEach((c) => kids.push(c === caption ? n.caption.create() : c));
  return block.type.create(block.attrs, kids);
}

/** What a block becomes where the features are `f`: itself, a paragraph, or nothing. */
function allowedBlock(block: PMNode, f: Features, allowImages: boolean): PMNode | null {
  const id = (block.attrs.id as string) || newId();
  const para = (content: PMNode[]) => n.paragraph.create({ id }, content);
  const inline = () => { const c = keepInline(block.content, f); return sameContent(block, c) ? block : block.type.create(block.attrs, c); };
  switch (block.type) {
    case n.paragraph:
      return inline();
    case n.heading:
    case n.quote:
      return f.has(block.type === n.heading ? "heading" : "quote") ? inline() : para(keepInline(block.content, f));
    case n.list: {
      if (f.has("list")) {
        const items: PMNode[] = [];
        block.forEach((item) => { const c = keepInline(item.content, f); items.push(sameContent(item, c) ? item : item.type.create(item.attrs, c)); });
        return items.every((it, i) => it === block.child(i)) ? block : block.type.create(block.attrs, items);
      }
      const content: PMNode[] = [];
      block.forEach((item, _, i) => {
        if (i) content.push(n.hard_break.create());
        content.push(...keepInline(item.content, f));
      });
      return para(content);
    }
    case n.code_block: {
      const git = (block.attrs.source as { kind?: string } | null)?.kind === "git";
      return f.has(git ? "embed" : "code") ? withCaption(block, f) : para(textWithBreaks(block.firstChild?.textContent ?? ""));
    }
    case n.math:
      return f.has("math") ? block : para(textWithBreaks(block.attrs.tex as string));
    case n.link_card:
      return f.has("linkCard") ? block : para(block.attrs.url ? [schema.text(block.attrs.url as string)] : []);
    case n.plugin:
      return f.has(`plugin:${block.attrs.plugin}`) ? block : para(textWithBreaks(block.attrs.fallback as string));
    case n.divider:
      return f.has("divider") ? block : null;
    case n.table:
      return f.has("table") ? withCaption(block, f) : null;
    case n.image:
      return f.has("image") && allowImages ? withCaption(block, f) : null;
    case n.video:
      return f.has("video") ? withCaption(block, f) : null;
    case n.file:
      return f.has("file") ? block : null;
    case n.upload:
      return (f.has("image") && allowImages) || f.has("file") || f.has("video") ? block : null;
    default:
      return null;
  }
}

/**
 * The net under the editor's toolbar, menus, keys and paste: whatever still gets in that `f` does
 * not allow (pasted HTML, the browser's own editing) is made plain at once — blocks become
 * paragraphs or go, marks and citations go, rows split when side by side is off, captions empty.
 */
export const featureGuard = (f: Features, { allowImages = true, thumbnail = true }: { allowImages?: boolean; thumbnail?: boolean } = {}) => new Plugin({
  appendTransaction: (trs, _old, state) => {
    if (!trs.some((t) => t.docChanged)) return null;
    const tr = state.tr;
    const doc = state.doc;
    const columns = f.has("columns");
    // Rows to rewrite, last first so earlier positions stay put.
    const fixes: { from: number; to: number; rows: PMNode[] }[] = [];
    doc.forEach((row, rowPos) => {
      const blocks: PMNode[] = [];
      row.forEach((b) => { const p = allowedBlock(b, f, allowImages); if (p) blocks.push(p); });
      const unchanged = blocks.length === row.childCount && blocks.every((b, i) => b === row.child(i));
      if (unchanged && (columns || (row.childCount === 1 && !row.attrs.spans && !row.attrs.widths))) return;
      fixes.push({
        from: rowPos, to: rowPos + row.nodeSize,
        rows: columns && blocks.length
          ? [n.row.create(blocks.length === row.childCount ? row.attrs : { id: row.attrs.id }, blocks)]
          : blocks.map((b, i) => n.row.create({ id: i === 0 ? row.attrs.id : newId() }, b)),
      });
    });
    // A document keeps one row at least: an empty paragraph when nothing else is left.
    const left = doc.childCount - fixes.length + fixes.reduce((k, x) => k + x.rows.length, 0);
    if (left === 0 && fixes.length) fixes[0].rows = [n.row.create({ id: newId() }, n.paragraph.create({ id: newId() }))];
    for (const x of fixes.reverse()) {
      if (x.rows.length) tr.replaceWith(x.from, x.to, x.rows);
      else tr.delete(x.from, x.to);
    }
    for (const [mark, feature] of Object.entries(MARK_FEATURE)) if (!f.has(feature)) tr.removeMark(0, tr.doc.content.size, schema.marks[mark]);
    if (!f.has("cite") && (tr.doc.attrs.refs as unknown[])?.length) tr.setDocAttribute("refs", []);
    if (!thumbnail && tr.doc.attrs.thumbnail) tr.setDocAttribute("thumbnail", null);
    return tr.docChanged ? tr.setMeta("featureGuard", true) : null;
  },
});
