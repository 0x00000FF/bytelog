import katex from "katex";
import { tokens } from "@/components/doc/highlight";
import { exifItems } from "@/components/doc/exif";
import { cellStyle } from "@/components/doc/DocTable";
import { borderCss } from "./table-style";
import type { Messages } from "@/i18n/messages";
import { evaluateTable, formatValue, isError, readNumber } from "./formula";
import { definesMacros } from "./tex";
import {
  blocksOf, captionNumbers, equationNumbers, inlineText, isBreak, isRefMark, refHref, refKind, refNumbers,
  type Block, type CaptionKind, type Doc, type Inline, type TableBlock,
} from "./schema";

/**
 * A document as static HTML for feed readers: the same structure and class names as the page's
 * renderer, but no scripts, no iframes (embeds become links), no interactive parts, every URL
 * absolute. Everything from the document is escaped; only KaTeX's own markup is inserted as is.
 * Blocks come in reading order (rows top to bottom, blocks left to right), one after another.
 */
export function docHtml(doc: Doc, opts: { base: string; locale: string; t: Messages["doc"] }): string {
  const { base, locale, t } = opts;
  const abs = (path: string) => new URL(path, base).toString();
  const refs = refNumbers(doc);
  const captions = captionNumbers(doc);
  const equations = equationNumbers(doc);
  const label = (k: CaptionKind) => (k === "figure" ? t.figure : k === "table" ? t.table : k === "code" ? t.code : t.video);

  const runs = (xs: Inline[]): string => {
    let out = "";
    let note: { text: string; html: string } | null = null;
    // Neighbouring runs with the same side note are one span, its note in the title.
    const close = () => {
      if (note) out += `<span title="${attr(note.text)}" style="text-decoration:underline dotted">${note.html}</span>`;
      note = null;
    };
    for (const x of xs) {
      if (isBreak(x)) { close(); out += "<br>"; continue; }
      if (isRefMark(x)) {
        close();
        const n = refs.get(x.ref);
        out += n === undefined ? "" : `<sup><a href="#ref-${n}">[${n}]</a></sup>`;
        continue;
      }
      let s = esc(x.t);
      if (x.code) s = `<code>${s}</code>`;
      if (x.s) s = `<s>${s}</s>`;
      if (x.u) s = `<u>${s}</u>`;
      if (x.i) s = `<em>${s}</em>`;
      if (x.b) s = `<strong>${s}</strong>`;
      if (x.href) s = `<a href="${attr(x.href)}" rel="noopener noreferrer">${s}</a>`;
      if (note && note.text !== x.note) close();
      if (x.note) { note ??= { text: x.note, html: "" }; note.html += s; }
      else out += s;
    }
    close();
    return out;
  };

  const caption = (block: Block, tag = "figcaption") => {
    const c = captions.get(block.id);
    const text = "caption" in block ? block.caption : undefined;
    // Centred in feed readers too; tables put it above themselves (see the table below).
    return c && text ? `<${tag} style="text-align:center"><strong>${esc(label(c.kind))} ${c.n}.</strong> ${runs(text)}</${tag}>` : "";
  };

  const style = (css: React.CSSProperties) => {
    const s = Object.entries(css).filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => `${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${fixed(String(v))}`).join(";");
    return s ? ` style="${attr(s)}"` : "";
  };

  const table = (b: TableBlock) => {
    const results = evaluateTable(b);
    const hr = b.headerRows ?? 0;
    const hc = b.headerCols ?? 0;
    const row = (cells: TableBlock["cells"][number], r: number) => `<tr>${cells.map((cell, c) => {
      if (!cell) return "";
      const th = cell.header || r < hr || c < hc;
      const tag = th ? "th" : "td";
      let content: string;
      if (cell.formula) {
        const v = results.get(`${r},${c}`) ?? null;
        content = isError(v) ? `<span style="color:#b3261e">${esc(formatValue(v, cell, locale))}</span>` : esc(formatValue(v, cell, locale));
      } else {
        const n = cell.format ? readNumber(inlineText(cell.text)) : null;
        content = n !== null ? esc(formatValue(n, cell, locale)) : runs(cell.text);
      }
      const span = `${cell.rowSpan && cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : ""}${cell.colSpan && cell.colSpan > 1 ? ` colspan="${cell.colSpan}"` : ""}`;
      const scope = th ? ` scope="${r < hr ? "col" : "row"}"` : "";
      const css = { border: b.style?.border ? borderCss(b.style.border) : "1px solid #ccc", padding: "4px 8px", ...cellStyle(cell) };
      return `<${tag}${scope}${span}${style(css)}>${content}</${tag}>`;
    }).join("")}</tr>`;
    return `<figure>${caption(b)}<table class="doc-table" style="border-collapse:collapse">`
      + (hr > 0 ? `<thead>${b.cells.slice(0, hr).map((cells, r) => row(cells, r)).join("")}</thead>` : "")
      + `<tbody>${b.cells.slice(hr).map((cells, i) => row(cells, i + hr)).join("")}</tbody></table></figure>`;
  };

  const block = (b: Block): string => {
    switch (b.type) {
      case "paragraph": return `<p>${runs(b.text)}</p>`;
      case "heading": return `<h${b.level}>${runs(b.text)}</h${b.level}>`;
      case "quote": return `<blockquote>${runs(b.text)}</blockquote>`;
      case "list": {
        const tag = b.ordered ? "ol" : "ul";
        return `<${tag}>${b.items.map((i) => `<li>${runs(i)}</li>`).join("")}</${tag}>`;
      }
      case "divider": return "<hr>";
      case "table": return table(b);
      case "image": {
        const exif = b.exif ? exifItems(b.exif, locale) : [];
        const cap = caption(b);
        const size = `${b.width ? ` width="${b.width}"` : ""}${b.height ? ` height="${b.height}"` : ""}`
          + (b.size ? ` style="width:${b.size}%;height:auto"` : "");
        return `<figure><img src="${attr(abs(`/api/files/${encodeURIComponent(b.file.id)}`))}" alt="${attr(b.alt)}"${size}>`
          + (cap || exif.length ? (cap ? cap.replace("</figcaption>", exif.length ? `<br><small>${esc(exif.join(" · "))}</small></figcaption>` : "</figcaption>")
            : `<figcaption><small>${esc(exif.join(" · "))}</small></figcaption>`) : "")
          + "</figure>";
      }
      case "video": {
        const s = b.source;
        const link = "file" in s
          ? `<a href="${attr(abs(`/api/files/${encodeURIComponent(s.file.id)}`))}">${esc(s.file.name)}</a>`
          : (() => {
            const url = s.embed.provider === "youtube" ? `https://www.youtube.com/watch?v=${encodeURIComponent(s.embed.id)}` : `https://vimeo.com/${encodeURIComponent(s.embed.id)}`;
            return `<a href="${attr(url)}" rel="noopener noreferrer">${esc(url)}</a>`;
          })();
        return `<figure><p>▶ ${link}</p>${caption(b)}</figure>`;
      }
      case "code": {
        const code = tokens(b.code, b.language).map((tk) => (tk.classes.length ? `<span class="${attr(tk.classes.join(" "))}">${esc(tk.text)}</span>` : esc(tk.text))).join("");
        const src = b.source;
        const name = b.filename || (src?.kind === "git" ? src.path : src?.kind === "file" ? src.file.name : "");
        const range = b.lines ? (b.lines.start === b.lines.end ? `L${b.lines.start}` : `L${b.lines.start}–L${b.lines.end}`) : "";
        const origin = src?.kind === "git"
          ? `<a href="${attr(src.url)}" rel="noopener noreferrer">${esc(src.commit ? `${src.repo} @${src.commit.slice(0, 7)}` : src.url)}</a>` : "";
        const bar = [name && `<code>${esc(name)}</code>`, range && esc(range), origin].filter(Boolean).join(" · ");
        return `<figure>${bar ? `<p>${bar}</p>` : ""}<pre><code class="hljs language-${attr(b.language)}">${code}</code></pre>${caption(b)}</figure>`;
      }
      case "file": {
        const size = `${new Intl.NumberFormat(locale).format(b.file.size)} B`;
        return `<p><a href="${attr(abs(`/api/files/${encodeURIComponent(b.file.id)}`))}">${esc(b.file.name)}</a> (${esc(size)})<br><small>SHA-256 <code>${esc(b.file.sha256)}</code></small></p>`;
      }
      case "link":
        return `<p><a href="${attr(b.url)}" rel="noopener noreferrer nofollow ugc">${esc(b.title || b.url)}</a>`
          + `${b.description ? `<br>${esc(b.description)}` : ""}${b.siteName ? `<br><small>${esc(b.siteName)}</small>` : ""}</p>`;
      case "plugin":
        return b.fallback.trim() ? b.fallback.trim().split(/\n{2,}/).map((t) => `<p>${esc(t).replace(/\n/g, "<br>")}</p>`).join("") : "";
      case "math": {
        const n = equations.get(b.id);
        let html: string;
        try {
          if (definesMacros(b.tex)) throw new Error("macros");
          html = katex.renderToString(b.tex, { displayMode: true, throwOnError: true, trust: false, strict: "warn", output: "htmlAndMathml", maxSize: 50, maxExpand: 1000 });
        } catch {
          html = `<pre><code>${esc(b.tex)}</code></pre>`;
        }
        return `<div class="doc-math">${html}${n !== undefined ? `<p style="text-align:right">(${n})</p>` : ""}</div>`;
      }
      default: return "";
    }
  };

  const parts = [...blocksOf(doc)].map(block);
  const ordered = [...doc.refs].sort((a, b) => (refs.get(a.id) ?? 0) - (refs.get(b.id) ?? 0));
  if (ordered.length > 0) {
    parts.push(`<h2>${esc(t.references)}</h2><ol>${ordered.map((r) => {
      const href = refHref(r);
      const link = (text: string) => (href ? `<a href="${attr(abs(href))}" rel="noopener noreferrer">${text}</a>` : text);
      const kind = refKind(r);
      let head: string;
      if (kind === "entry") head = link(esc(r.title || abs(href ?? "")));
      else if (kind === "web") head = [r.authors && esc(r.authors), link(esc(r.title || r.url || ""))].filter(Boolean).join(", ");
      else {
        const volumeIssue = r.volume ? (r.issue ? `${r.volume}(${r.issue})` : r.volume) : r.issue ? `(${r.issue})` : "";
        const pages = r.pageStart ? (r.pageEnd ? `${r.pageStart}–${r.pageEnd}` : r.pageStart) : "";
        head = [r.authors, r.date].filter(Boolean).map((x) => esc(x!))
          .concat(r.title ? [`<cite>${esc(r.title)}</cite>`] : [], [r.publisher, volumeIssue, pages].filter(Boolean).map((x) => esc(x!)),
            href ? [link(esc(r.doi ? `doi:${r.doi}` : href))] : [])
          .join(", ");
      }
      return `<li id="ref-${refs.get(r.id)}">${head}${r.note ? ` ${esc(r.note)}` : ""}</li>`;
    }).join("")}</ol>`);
  }
  return parts.join("\n");
}

/** Feed readers have no theme variables: the light tones, fixed. */
const FEED_SHADES: Record<string, { bg: string; fg: string }> = {
  gray: { bg: "#eeede9", fg: "#57534c" }, red: { bg: "#fbe4e1", fg: "#b3261e" }, orange: { bg: "#fcebd9", fg: "#a6520b" },
  yellow: { bg: "#fbf3cf", fg: "#7f6400" }, green: { bg: "#e2f2e6", fg: "#23703f" }, teal: { bg: "#ddf1ef", fg: "#136a63" },
  blue: { bg: "#e1ecfb", fg: "#1f5bb5" }, purple: { bg: "#ece5f8", fg: "#6440a8" }, pink: { bg: "#f9e3ef", fg: "#a3336f" },
};
const fixed = (css: string) => css
  .replace(/var\(--shade-(\w+)-(bg|fg)\)/g, (all, n: string, k: "bg" | "fg") => FEED_SHADES[n]?.[k] ?? all)
  .replace(/var\(--line\)/g, "#cccccc")
  .replace(/var\(--text\)/g, "#1f1d1a");

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const attr = (s: string) => esc(s).replace(/"/g, "&quot;");
