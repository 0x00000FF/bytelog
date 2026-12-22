import { createElement, type ComponentType } from "react";
import { parseDocument } from "htmlparser2";
import type { ChildNode, Element } from "domhandler";

/**
 * A theme template's HTML output as React elements, through an allowlist: the template is the
 * admin's chosen code, but it prints what visitors and authors wrote, so whatever it outputs (even
 * through `raw`) can't run script, load from elsewhere or reach outside the page's look.
 *
 * Kept: structural and text elements, the theme's own widget tags (<themeid-…>), and slot markers
 * the core fills (ThemeSlot). Dropped with their contents: script, style, iframes, forms, SVG and
 * anything that embeds or executes. Other unknown elements give up their tag but keep their text.
 * Attributes: a short list; data- attributes and ids only in one fixed namespace (data-t-…, t-…),
 * never the core's hooks; every URL checked (links: this site, #, http(s), mailto; pictures: this
 * site only), no event handlers, no inline style. Links within the site become client navigations.
 */

const ELEMENTS = new Set([
  "a", "abbr", "address", "article", "aside", "b", "bdi", "bdo", "blockquote", "br", "caption", "cite", "code", "col", "colgroup",
  "dd", "del", "details", "dfn", "div", "dl", "dt", "em", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hgroup", "hr", "i", "img", "ins", "kbd", "li", "main", "mark", "nav", "ol", "p", "picture", "pre", "q", "rp", "rt",
  "ruby", "s", "samp", "section", "small", "span", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th",
  "thead", "time", "tr", "u", "ul", "var", "wbr",
]);
/** Gone with everything inside. */
const DROPPED = new Set([
  "script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "form", "input", "button", "select", "textarea",
  "option", "template", "noscript", "svg", "math", "link", "meta", "base", "head", "title", "audio", "video", "source", "track",
  "canvas", "portal", "dialog", "slot", "fencedframe", "xmp", "plaintext", "noembed", "noframes",
]);
const VOID = new Set(["br", "hr", "img", "wbr", "col"]);

const GLOBAL_ATTRS: Record<string, string> = { class: "className", id: "id", title: "title", lang: "lang", dir: "dir", role: "role", hidden: "hidden" };
const ELEMENT_ATTRS: Record<string, Record<string, string>> = {
  a: { href: "href" },
  img: { src: "src", alt: "alt", width: "width", height: "height", loading: "loading", decoding: "decoding" },
  time: { datetime: "dateTime" },
  td: { colspan: "colSpan", rowspan: "rowSpan" },
  th: { colspan: "colSpan", rowspan: "rowSpan", scope: "scope" },
  col: { span: "span" },
  colgroup: { span: "span" },
  details: { open: "open" },
  ol: { start: "start", reversed: "reversed" },
  li: { value: "value" },
  abbr: { title: "title" },
};

export const MAX_NODES = 4000;
export const MAX_DEPTH = 48;
const MAX_ATTR = 2000;

export interface ConvertOptions {
  /** Theme id: its widget tags are <id-…>. */
  themeId: string;
  /** The secret the template engine's slot tag puts on its markers (no printed text can forge one). */
  slotKey: string;
  /** Slots this region has. */
  slots: readonly string[];
  /** The theme ships widgets (a script): only then may its own <id-…> tags appear. */
  widgets?: boolean;
  /** Draws a slot (components/ThemeSlots' ThemeSlot). */
  Slot: ComponentType<{ name: string }>;
  /** A link within the site (next/link). */
  Link: ComponentType<{ href: string; children?: React.ReactNode }>;
}

export interface Converted { nodes: React.ReactNode[]; slotsUsed: Set<string> }

/** A link the page may carry, or null. */
export function safeHref(raw: string): { href: string; internal: boolean } | null {
  const v = raw.trim();
  if (!v || v.length > MAX_ATTR || /[\u0000-\u001f\u007f]/.test(v)) return null;
  if (v.startsWith("#")) return { href: v, internal: false };
  if (v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/\\")) return { href: v, internal: true };
  try {
    const u = new URL(v);
    if (u.protocol === "http:" || u.protocol === "https:") return u.username || u.password ? null : { href: u.href, internal: false };
    if (u.protocol === "mailto:") return { href: v, internal: false };
  } catch { /* not a URL */ }
  return null;
}

/**
 * A picture's address: this site's pictures only (files, post thumbnails, link previews, the site
 * icon, the theme's own files), never any other same-site address a GET could act on.
 */
const PICTURE_PATHS = /^\/api\/(files\/|entries\/[A-Za-z0-9]{1,40}\/thumbnail(\?|$)|link-previews\/|site\/icon\/|extensions\/theme\/)/;
export const safeSrc = (raw: string) => {
  const v = raw.trim();
  return PICTURE_PATHS.test(v) && !v.includes("..") && v.length <= MAX_ATTR && !/[\u0000-\u0020\u007f\\]/.test(v) ? v : null;
};

function attrsOf(el: Element, tag: string, widget: boolean, own: RegExp, ownId: RegExp): Record<string, string | boolean> | null {
  const out: Record<string, string | boolean> = {};
  const allowed = ELEMENT_ATTRS[tag] ?? {};
  let n = 0;
  for (const [rawName, value] of Object.entries(el.attribs)) {
    if (++n > 32) break;
    const name = rawName.toLowerCase();
    if (value.length > MAX_ATTR) continue;
    // The theme's own data attributes only: the core's (data-external-go, data-anchor, data-cite,
    // data-block…) drive its behaviour and must never be imitated.
    if (own.test(name) || /^aria-[a-z]{1,30}$/.test(name)) { out[name] = value; continue; }
    const prop = GLOBAL_ATTRS[name] ?? (widget ? undefined : allowed[name]);
    if (!prop) continue;
    // Ids in the theme's own namespace too: the core's ids are link targets (#ref-1, #h-…) and hooks.
    if (name === "id") { if (ownId.test(value)) out.id = value; continue; }
    if (name === "href") {
      const h = safeHref(value);
      if (!h) continue;
      out.href = h.href;
      if (!h.internal && !h.href.startsWith("#") && !h.href.startsWith("mailto:")) { out.target = "_blank"; out.rel = "noopener noreferrer nofollow"; }
      else if (h.internal) out["data-internal"] = true;
    } else if (name === "src") {
      const s = safeSrc(value);
      if (s) out.src = s; else return null;
    } else if (name === "hidden" || name === "open" || name === "reversed") out[prop] = true;
    else if (name === "dir") { if (/^(ltr|rtl|auto)$/.test(value)) out.dir = value; }
    else if (name === "loading") { if (/^(lazy|eager)$/.test(value)) out.loading = value; }
    else if (name === "decoding") { if (/^(async|sync|auto)$/.test(value)) out.decoding = value; }
    else if (["width", "height", "colspan", "rowspan", "span", "start", "value"].includes(name)) { if (/^\d{1,5}$/.test(value)) out[prop] = value; }
    else out[prop] = value;
  }
  return out;
}

/** The template's output as React nodes; which slots it placed (each once, the first time). */
export function htmlToReact(html: string, opts: ConvertOptions): Converted {
  const doc = parseDocument(html, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true, recognizeSelfClosing: false });
  const widget = opts.widgets ? new RegExp(`^${opts.themeId}-[a-z0-9-]{1,40}$`) : /(?!)/;
  // One fixed namespace, whatever the theme is called: no id can make data-external-…, ref-…, etc.
  const own = /^data-t-[a-z0-9-]{1,40}$/;
  const ownId = /^t-[A-Za-z0-9_-]{1,60}$/;
  const slotsUsed = new Set<string>();
  let count = 0;

  const walk = (nodes: ChildNode[], depth: number): React.ReactNode[] => {
    const out: React.ReactNode[] = [];
    for (const node of nodes) {
      if (++count > MAX_NODES) break;
      const key = count;
      if (node.type === "text") { if (node.data) out.push(node.data); continue; }
      if (node.type !== "tag") continue; // comments, directives, CDATA, <script>/<style> parse as their own types
      const tag = node.name;
      if (tag === "bytelog-slot") {
        const name = node.attribs["data-name"];
        if (node.attribs["data-k"] === opts.slotKey && name && opts.slots.includes(name) && !slotsUsed.has(name)) {
          slotsUsed.add(name);
          out.push(createElement(opts.Slot, { key, name }));
        }
        continue;
      }
      if (DROPPED.has(tag)) continue;
      const isWidget = widget.test(tag);
      if (!ELEMENTS.has(tag) && !isWidget) {
        if (depth < MAX_DEPTH) out.push(...walk(node.children, depth + 1));
        continue;
      }
      const props = attrsOf(node, tag, isWidget, own, ownId);
      if (!props) continue;
      const children = VOID.has(tag) || depth >= MAX_DEPTH ? [] : walk(node.children, depth + 1);
      if (tag === "a" && props["data-internal"]) {
        const { "data-internal": _internal, href, ...rest } = props;
        void _internal;
        out.push(createElement(opts.Link, { key, href: href as string, ...rest }, ...children));
        continue;
      }
      out.push(VOID.has(tag) ? createElement(tag, { key, ...props }) : createElement(tag, { key, ...props }, ...children));
    }
    return out;
  };
  return { nodes: walk(doc.children, 0), slotsUsed };
}
