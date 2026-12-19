import type { Node as PMNode } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { captionNumbers, equationNumbers, newId, refNumbers, thumbnailBlock, type CaptionKind, type Doc } from "../../lib/doc/schema";
import { tokens } from "../doc/highlight";
import { nodeToDoc } from "./convert";
import { fixLayout, placements, type RowShape } from "./layout";
import { schema } from "./schema";

// ---- document info: the post document and its numbers, recomputed per change --------------------------

export interface DocInfo {
  doc: Doc;
  refs: Map<string, number>;
  captions: Map<string, { kind: CaptionKind; n: number }>;
  equations: Map<string, number>;
  /** The post's thumbnail block (chosen, or the default one) and whether it was chosen. */
  thumbnail: { id: string; chosen: boolean } | null;
}
export const infoKey = new PluginKey<DocInfo>("docInfo");
const infoOf = (node: PMNode): DocInfo => {
  const doc = nodeToDoc(node);
  const thumb = thumbnailBlock(doc);
  return {
    doc, refs: refNumbers(doc), captions: captionNumbers(doc), equations: equationNumbers(doc),
    thumbnail: thumb ? { id: thumb.id, chosen: doc.thumbnail === thumb.id } : null,
  };
};
export const docInfo = (state: EditorState) => infoKey.getState(state)!;

export const infoPlugin = () => new Plugin<DocInfo>({
  key: infoKey,
  state: {
    init: (_, state) => infoOf(state.doc),
    apply: (tr, v, _old, state) => (tr.docChanged ? infoOf(state.doc) : v),
  },
});

// ---- ids and layout: every row and block has a unique id; spans and widths stay valid ----------------------

const rowShapes = (doc: PMNode): RowShape[] => {
  const out: RowShape[] = [];
  doc.forEach((row) => out.push({ n: row.childCount, spans: row.attrs.spans, widths: row.attrs.widths }));
  return out;
};
const sameArr = (a: number[] | null, b: number[] | null) => JSON.stringify(a) === JSON.stringify(b);

export function fixDocument(state: EditorState): Transaction | null {
  const tr = state.tr;
  const seen = new Set<string>();
  const layout = fixLayout(rowShapes(state.doc));
  let i = 0;
  state.doc.forEach((row, rowPos) => {
    let attrs = row.attrs;
    const want = layout[i++];
    if (!row.attrs.id || seen.has(row.attrs.id)) attrs = { ...attrs, id: newId() };
    if (!sameArr(row.attrs.spans, want.spans) || !sameArr(row.attrs.widths, want.widths)) attrs = { ...attrs, ...want };
    seen.add(attrs.id);
    if (attrs !== row.attrs) tr.setNodeMarkup(rowPos, undefined, attrs);
    row.forEach((block, offset) => {
      if (!("id" in block.attrs)) return;
      const id = block.attrs.id as string;
      if (!id || seen.has(id)) { const fresh = newId(); tr.setNodeAttribute(rowPos + 1 + offset, "id", fresh); seen.add(fresh); }
      else seen.add(id);
    });
  });
  return tr.docChanged ? tr.setMeta("addToHistory", false).setMeta("fix", true) : null;
}

export const fixPlugin = () => new Plugin({
  appendTransaction: (trs, _old, state) => (trs.some((t) => t.docChanged) ? fixDocument(state) : null),
});

// ---- decorations: grid placement, numbers, placeholders, highlighting ---------------------------------------

export interface Labels {
  caption: (kind: CaptionKind, n: number) => string;
  placeholder: { empty: string; caption: string; heading: string; list: string; quote: string };
  thumbnail: { chosen: string; auto: string };
}

const highlightCache = new WeakMap<PMNode, { lang: string; decos: { from: number; to: number; cls: string }[] }>();
function highlightOf(text: PMNode, lang: string) {
  const hit = highlightCache.get(text);
  if (hit && hit.lang === lang) return hit.decos;
  const decos: { from: number; to: number; cls: string }[] = [];
  let at = 0;
  for (const t of tokens(text.textContent, lang)) {
    if (t.classes.length) decos.push({ from: at, to: at + t.text.length, cls: t.classes.join(" ") });
    at += t.text.length;
  }
  highlightCache.set(text, { lang, decos });
  return decos;
}

export function decorationsPlugin(labels: () => Labels) {
  return new Plugin({
    props: {
      decorations(state) {
        const info = docInfo(state);
        const decos: Decoration[] = [];
        const shapes = rowShapes(state.doc);
        const place = placements(shapes);
        const { selection } = state;
        const L = labels();
        const onlyEmpty = state.doc.childCount === 1 && state.doc.firstChild!.childCount === 1
          && state.doc.firstChild!.firstChild!.type === schema.nodes.paragraph && state.doc.firstChild!.firstChild!.content.size === 0;
        // Caption labels: a captioned block's number, or (empty caption) the number it would get.
        const KIND: Record<string, CaptionKind> = { image: "figure", table: "table", code_block: "code", video: "video" };
        const seen: Record<CaptionKind, number> = { figure: 0, table: 0, code: 0, video: 0 };
        let r = 0;
        state.doc.forEach((row, rowPos) => {
          const ps = place[r++] ?? [];
          row.forEach((block, offset, k) => {
            const pos = rowPos + 1 + offset;
            const p = ps[k];
            if (p) {
              decos.push(Decoration.node(pos, pos + block.nodeSize, {
                style: `grid-column: ${p.colStart} / ${p.colEnd}; grid-row: ${p.rowStart} / span ${p.rowSpan}`,
                class: `ed-placed${p.column === 0 ? " ed-first-col" : ""}${p.column === p.columns - 1 ? " ed-last-col" : ""}${p.rowSpan > 1 ? " ed-tall" : ""}`,
              }));
            }
            // Placeholders on empty text blocks (the caret's, or the only one).
            const t = block.type;
            if (block.isTextblock && block.content.size === 0) {
              const here = selection.empty && selection.from === pos + 1;
              const text = t === schema.nodes.heading ? L.placeholder.heading : t === schema.nodes.quote ? L.placeholder.quote
                : onlyEmpty || here ? L.placeholder.empty : null;
              if (text) decos.push(Decoration.node(pos, pos + block.nodeSize, { class: "ed-placeholder", "data-placeholder": text }));
            }
            if (t === schema.nodes.list && block.childCount === 1 && block.firstChild!.content.size === 0)
              decos.push(Decoration.node(pos + 1, pos + 1 + block.firstChild!.nodeSize, { class: "ed-placeholder", "data-placeholder": L.placeholder.list }));
            // Captions: their number ("그림 1") or a placeholder.
            block.forEach((child, childOffset) => {
              if (child.type !== schema.nodes.caption) return;
              const cpos = pos + 1 + childOffset;
              const kind = KIND[t.name];
              const num = info.captions.get(block.attrs.id as string);
              if (num) seen[kind] = num.n;
              const label = L.caption(kind, num ? num.n : seen[kind] + 1);
              decos.push(Decoration.node(cpos, cpos + child.nodeSize, num
                ? { class: "ed-caption-numbered", "data-label": label }
                : { class: "ed-caption-numbered ed-caption-empty", "data-label": label, "data-placeholder": L.placeholder.caption }));
            });
            if (info.thumbnail?.id === block.attrs.id)
              decos.push(Decoration.node(pos, pos + block.nodeSize, { class: "ed-thumb", "data-thumb": info.thumbnail!.chosen ? L.thumbnail.chosen : L.thumbnail.auto }));
            // Embedded code shows its source: no caret inside.
            if (t === schema.nodes.code_block && block.attrs.source && block.firstChild)
              decos.push(Decoration.node(pos + 1, pos + 1 + block.firstChild.nodeSize, { contenteditable: "false", class: "ed-embedded" }));
            if (t === schema.nodes.code_block && block.firstChild) {
              const start = pos + 2;
              for (const d of highlightOf(block.firstChild, block.attrs.language as string))
                decos.push(Decoration.inline(start + d.from, start + d.to, { class: d.cls }));
            }
          });
        });
        state.doc.descendants((node, pos) => {
          if (node.type === schema.nodes.citation) {
            const n = info.refs.get(node.attrs.ref as string);
            decos.push(Decoration.node(pos, pos + node.nodeSize, { "data-n": n ? String(n) : "?" }));
          }
          return !node.isTextblock || node.type.spec.code !== true;
        });
        return DecorationSet.create(state.doc, decos);
      },
    },
  });
}

// ---- embedded code is read-only ----------------------------------------------------------------------------

/** Text of every embedded code block, by id. */
const embeddedTexts = (doc: PMNode) => {
  const out = new Map<string, string>();
  doc.forEach((row) => row.forEach((b) => { if (b.type === schema.nodes.code_block && b.attrs.source) out.set(b.attrs.id as string, b.firstChild?.textContent ?? ""); }));
  return out;
};

/** Edits to embedded code are refused, except the editor's own (meta "embed": a new range, a new fetch). */
export const embedGuard = () => new Plugin({
  filterTransaction(tr, state) {
    if (!tr.docChanged || tr.getMeta("embed") || tr.getMeta("history$")) return true;
    const before = embeddedTexts(state.doc);
    if (!before.size) return true;
    const after = embeddedTexts(tr.doc);
    for (const [id, text] of after) if (before.has(id) && before.get(id) !== text) return false;
    return true;
  },
});

// ---- references live while cited -------------------------------------------------------------------------

/** Ids of the references cited anywhere (text, captions, table cells). */
export function citedRefs(doc: PMNode): Set<string> {
  const out = new Set<string>();
  doc.descendants((node) => {
    if (node.type === schema.nodes.citation) out.add(node.attrs.ref as string);
    else if (node.type === schema.nodes.table) {
      for (const m of JSON.stringify(node.attrs.table ?? {}).matchAll(/"ref":"([^"]+)"/g)) out.add(m[1]);
    }
    return true;
  });
  return out;
}

/** When the last citation of a reference goes, so does the reference (in the same undo step). */
export const refPrunePlugin = () => new Plugin({
  appendTransaction(trs, old, state) {
    if (!trs.some((t) => t.docChanged)) return null;
    const refs = (state.doc.attrs.refs as { id: string }[]) ?? [];
    if (!refs.length) return null;
    const before = citedRefs(old.doc);
    if (!before.size) return null;
    const after = citedRefs(state.doc);
    const gone = refs.filter((r) => before.has(r.id) && !after.has(r.id));
    if (!gone.length) return null;
    return state.tr.setDocAttribute("refs", refs.filter((r) => !gone.includes(r)));
  },
});

// ---- the block being worked on -------------------------------------------------------------------------

/** Whether the editor (or its own UI) has the focus, and whether a block is being dragged. */
export const activeKey = new PluginKey<{ focused: boolean; dragging: boolean }>("active");

/** Marks the caret's block (`ed-active`) while the editor has the focus and nothing is dragged. */
export const activePlugin = () => new Plugin<{ focused: boolean; dragging: boolean }>({
  key: activeKey,
  state: {
    init: () => ({ focused: false, dragging: false }),
    apply: (tr, v) => {
      const meta = tr.getMeta(activeKey) as Partial<{ focused: boolean; dragging: boolean }> | undefined;
      return meta ? { ...v, ...meta } : v;
    },
  },
  props: {
    decorations(state) {
      const { focused, dragging } = activeKey.getState(state)!;
      if (!focused || dragging) return null;
      const sel = state.selection;
      const $from = sel.$from;
      let pos = -1, node: PMNode | null = null;
      if ($from.depth >= 2) { pos = $from.before(2); node = $from.node(2); }
      else if ($from.depth === 1 && $from.nodeAfter && sel.from === $from.pos) { pos = $from.pos; node = $from.nodeAfter; }
      if (!node || pos < 0) return null;
      return DecorationSet.create(state.doc, [Decoration.node(pos, pos + node.nodeSize, { class: "ed-active" })]);
    },
  },
});
