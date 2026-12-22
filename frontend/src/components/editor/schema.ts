import { Schema, type DOMOutputSpec, type Node as PMNode } from "prosemirror-model";
import { cleanNote } from "../../lib/doc/schema";

/**
 * The editor's ProseMirror schema. It mirrors the post document (lib/doc/schema.ts): the document
 * is rows, a row holds one to three blocks side by side, text blocks hold inline content (text with
 * marks, citations, line breaks). The references live in the document's `refs` attribute, so adding
 * or removing one is part of undo history like any other edit. convert.ts maps it to and from `Doc`.
 */

const id = { default: "" };

/**
 * Blocks whose data lives in attributes (files, tables, equations…) carry them as JSON in the DOM
 * they are copied as, so copy and paste inside the editor keeps them. Pasted blocks are
 * sanitized again (BlockEditor's paste goes through convert.ts).
 */
const withAttrs = (kind: string, node: PMNode, extra: Record<string, string> = {}) => ({
  class: `ed-block ed-${kind}`, "data-block": node.attrs.id, "data-kind": kind, "data-attrs": JSON.stringify(node.attrs), ...extra,
});
const attrsFrom = (el: HTMLElement | string) => {
  if (typeof el === "string") return false;
  try { const a = JSON.parse(el.getAttribute("data-attrs") ?? ""); return a && typeof a === "object" ? a : false; } catch { return false; }
};
const kindRule = (kind: string) => ({ tag: `[data-kind="${kind}"]`, getAttrs: attrsFrom, priority: 60 });

const blockAttrs = (el: HTMLElement | string) => (typeof el === "string" ? {} : { id: el.getAttribute("data-block") ?? "" });

export const schema = new Schema({
  nodes: {
    doc: { content: "row+", attrs: { refs: { default: [] }, thumbnail: { default: null } } },

    /**
     * Rows are laid out by the editor's grid (display: contents here; every block is placed on the
     * editor's grid by a decoration, see layout.ts), so a block can run down beside the next rows.
     */
    row: {
      content: "block{1,3}",
      attrs: { id, widths: { default: null }, spans: { default: null } },
      isolating: true,
      parseDOM: [{ tag: "div.ed-row", getAttrs: (el) => ({ id: (el as HTMLElement).getAttribute("data-row") ?? "" }) }],
      toDOM: (node): DOMOutputSpec => ["div", { class: "ed-row", "data-row": node.attrs.id }, 0],
    },

    paragraph: {
      group: "block textual",
      content: "inline*",
      attrs: { id },
      parseDOM: [{ tag: "p", getAttrs: blockAttrs }],
      toDOM: (node) => ["p", { class: "ed-block ed-paragraph", "data-block": node.attrs.id }, 0],
    },

    heading: {
      group: "block textual",
      content: "inline*",
      attrs: { id, level: { default: 2 } },
      defining: true,
      parseDOM: [
        { tag: "h1", attrs: { level: 2 } }, { tag: "h2", attrs: { level: 2 } },
        { tag: "h3", attrs: { level: 3 } }, { tag: "h4", attrs: { level: 4 } },
        { tag: "h5", attrs: { level: 4 } }, { tag: "h6", attrs: { level: 4 } },
      ],
      toDOM: (node) => [`h${node.attrs.level}`, { class: "ed-block ed-heading", "data-block": node.attrs.id }, 0],
    },

    quote: {
      group: "block textual",
      content: "inline*",
      attrs: { id },
      defining: true,
      parseDOM: [{ tag: "blockquote" }],
      toDOM: (node) => ["blockquote", { class: "ed-block ed-quote", "data-block": node.attrs.id }, 0],
    },

    list: {
      group: "block",
      content: "list_item+",
      attrs: { id, ordered: { default: false } },
      parseDOM: [{ tag: "ul", attrs: { ordered: false } }, { tag: "ol", attrs: { ordered: true } }],
      toDOM: (node) => [node.attrs.ordered ? "ol" : "ul", { class: "ed-block ed-list", "data-block": node.attrs.id }, 0],
    },
    list_item: {
      content: "inline*",
      defining: true,
      parseDOM: [{ tag: "li" }],
      toDOM: () => ["li", 0],
    },

    divider: {
      group: "block",
      atom: true,
      selectable: true,
      attrs: { id },
      parseDOM: [{ tag: "hr" }],
      toDOM: (node) => ["div", { class: "ed-block ed-divider", "data-block": node.attrs.id }, ["hr"]],
    },

    /**
     * A table: the grid (cells, spans, formulas, look) is the `table` attribute, edited by the
     * table node view (table/TableEditor.tsx); the caption is real editor content.
     */
    table: {
      group: "block",
      content: "caption",
      attrs: { id, table: { default: null } },
      isolating: true,
      parseDOM: [kindRule("table")],
      toDOM: (node) => ["div", withAttrs("table", node), 0],
    },

    /** A display equation (TeX), edited by its node view (MathEditor). */
    math: {
      group: "block",
      atom: true,
      selectable: true,
      attrs: { id, tex: { default: "" }, numbered: { default: false } },
      parseDOM: [kindRule("math")],
      toDOM: (node) => ["div", withAttrs("math", node)],
    },

    /** A block an editor plugin draws and edits (its node view hosts the plugin's editor element). */
    plugin: {
      group: "block",
      atom: true,
      selectable: true,
      attrs: { id, plugin: { default: "" }, block: { default: "" }, v: { default: 1 }, data: { default: {} }, fallback: { default: "" }, stale: { default: false } },
      parseDOM: [kindRule("plugin")],
      toDOM: (node) => ["div", withAttrs("plugin", node)],
    },

    /** A link card; `pending` while the server reads the page (never saved). */
    link_card: {
      group: "block",
      atom: true,
      selectable: true,
      attrs: {
        id, url: { default: "" }, title: { default: null }, description: { default: null }, siteName: { default: null },
        image: { default: null }, fetchedAt: { default: null }, pending: { default: false },
      },
      parseDOM: [kindRule("link")],
      toDOM: (node) => ["div", withAttrs("link", node), ["a", { href: node.attrs.url }, node.attrs.title || node.attrs.url]],
    },

    image: {
      group: "block",
      content: "caption",
      attrs: {
        id, file: { default: null }, alt: { default: "" }, width: { default: null }, height: { default: null }, exif: { default: null },
        size: { default: null },
      },
      isolating: true,
      parseDOM: [kindRule("image")],
      toDOM: (node) => ["figure", withAttrs("image", node), 0],
    },

    video: {
      group: "block",
      content: "caption",
      attrs: { id, source: { default: null }, poster: { default: null } },
      isolating: true,
      parseDOM: [kindRule("video")],
      toDOM: (node) => ["figure", withAttrs("video", node), 0],
    },

    code_block: {
      group: "block",
      content: "code_text caption",
      /** Embedded code (`source` set) is read-only: it shows lines `lines` of the source's file. */
      attrs: { id, language: { default: "plaintext" }, filename: { default: "" }, lines: { default: null }, source: { default: null } },
      isolating: true,
      parseDOM: [kindRule("code")],
      toDOM: (node) => ["div", withAttrs("code", node), 0],
    },
    code_text: {
      content: "text*",
      marks: "",
      code: true,
      defining: true,
      parseDOM: [{ tag: "pre", preserveWhitespace: "full" }],
      toDOM: () => ["pre", ["code", { class: "hljs" }, 0]],
    },

    /** The caption of an image, video, table or code block: numbered (그림 1, 표 2…) when not empty. */
    caption: {
      content: "inline*",
      isolating: true,
      parseDOM: [{ tag: "figcaption" }, { tag: "caption" }],
      toDOM: () => ["figcaption", { class: "ed-caption" }, 0],
    },

    file: {
      group: "block",
      atom: true,
      selectable: true,
      attrs: { id, file: { default: null }, archive: { default: null } },
      parseDOM: [kindRule("file")],
      toDOM: (node) => ["div", withAttrs("file", node), node.attrs.file?.name ?? ""],
    },

    /** A file still uploading; replaced by an image, video or file block when it is done, never saved. */
    upload: {
      group: "block",
      atom: true,
      selectable: false,
      attrs: { id, name: { default: "" } },
      toDOM: (node) => ["div", { class: "ed-block ed-upload", "data-block": node.attrs.id, contenteditable: "false" },
        ["span", { class: "ed-upload-spinner" }], ["span", node.attrs.name]],
    },

    text: { group: "inline" },

    hard_break: {
      inline: true,
      group: "inline",
      selectable: false,
      parseDOM: [{ tag: "br" }],
      toDOM: () => ["br"],
    },

    /** A citation; its number comes from a decoration (data-n), counted in reading order. */
    citation: {
      inline: true,
      group: "inline",
      atom: true,
      selectable: true,
      attrs: { ref: { default: "" } },
      toDOM: (node) => ["sup", { class: "ed-cite", "data-ref": node.attrs.ref }],
    },
  },

  marks: {
    link: {
      attrs: { href: {} },
      inclusive: false,
      parseDOM: [{ tag: "a[href]", getAttrs: (el) => { const href = safeHref((el as HTMLElement).getAttribute("href") ?? ""); return href ? { href } : false; } }],
      toDOM: (mark) => ["a", { href: mark.attrs.href, rel: "noopener noreferrer nofollow" }, 0],
    },
    /** A side note on the text: dotted underline, shown on hover or tap where the post is read. */
    note: {
      attrs: { text: {} },
      inclusive: false,
      parseDOM: [{ tag: "span[data-note]", getAttrs: (el) => { const text = cleanNote((el as HTMLElement).dataset.note ?? ""); return text ? { text } : false; } }],
      toDOM: (mark) => ["span", { class: "ed-note", "data-note": mark.attrs.text, title: mark.attrs.text }, 0],
    },
    b: {
      parseDOM: [{ tag: "strong" }, { tag: "b" }, { style: "font-weight", getAttrs: (v) => /^(bold(er)?|[6-9]\d{2})$/.test(v) && null }],
      toDOM: () => ["strong", 0],
    },
    i: { parseDOM: [{ tag: "em" }, { tag: "i" }, { style: "font-style=italic" }], toDOM: () => ["em", 0] },
    u: { parseDOM: [{ tag: "u" }, { style: "text-decoration=underline" }], toDOM: () => ["u", 0] },
    s: { parseDOM: [{ tag: "s" }, { tag: "del" }, { tag: "strike" }, { style: "text-decoration=line-through" }], toDOM: () => ["s", 0] },
    code: { parseDOM: [{ tag: "code" }], toDOM: () => ["code", 0] },
  },
});

export type NodeName = keyof typeof schema.nodes;

/** Links may point only to http(s) or mailto; anything else is not a link. */
export function safeHref(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  if (/^mailto:/i.test(t)) return /^mailto:[^\s<>"]+$/i.test(t) && t.length <= 2048 ? t : null;
  try {
    const u = new URL(t);
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password && u.href.length <= 2048 ? u.href : null;
  } catch {
    return null;
  }
}

/** Blocks whose content is one run of inline text (they can turn into one another). */
export const TEXT_BLOCKS = new Set(["paragraph", "heading", "quote"]);

export const isBlock = (node: PMNode) => node.type.spec.group?.split(" ").includes("block") ?? false;
