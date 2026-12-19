import katex from "katex";
import "katex/dist/katex.min.css";
import { MACRO_MESSAGE, definesMacros } from "@/lib/doc/tex";
import "@/styles/doc.css";

/**
 * Display equations (MathBlock): LaTeX through KaTeX, as HTML + MathML. Shared by the editor's
 * live preview and the published page (works on the server too: no hooks, no DOM). KaTeX needs no
 * eval and its fonts are bundled from the package, so it fits the site's CSP. `trust: false`
 * keeps \href, \url, \includegraphics and friends out.
 */

const OPTIONS: katex.KatexOptions = {
  displayMode: true,
  trust: false,
  strict: "warn",
  output: "htmlAndMathml",
  maxSize: 50,
  maxExpand: 1000,
};

export interface TexResult {
  /** KaTeX's markup; on a parse error, KaTeX's own rendering of the source with the error marked. */
  html: string;
  error?: { message: string; position?: number };
}

const cache = new Map<string, TexResult>();
const CACHE_MAX = 500;

/** Renders TeX to HTML; a parse error comes back with its message and position in `tex`. */
export function renderTex(tex: string): TexResult {
  const hit = cache.get(tex);
  if (hit) return hit;
  let result: TexResult;
  if (!tex.trim()) {
    result = { html: "" };
  } else if (definesMacros(tex)) {
    result = { html: "", error: { message: MACRO_MESSAGE } };
  } else {
    try {
      result = { html: katex.renderToString(tex, { ...OPTIONS, throwOnError: true }) };
    } catch (e) {
      const parse = e instanceof katex.ParseError ? e : null;
      let html = "";
      try {
        html = katex.renderToString(tex, { ...OPTIONS, throwOnError: false });
      } catch {
        /* nothing to show */
      }
      result = {
        html,
        error: {
          message: parse ? parse.rawMessage : e instanceof Error ? e.message : String(e),
          position: parse && Number.isInteger(parse.position) ? parse.position : undefined,
        },
      };
    }
  }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(tex, result);
  return result;
}

/**
 * One display equation, with its number "(n)" at the right when it has one. TeX that doesn't
 * parse is shown as its source (.doc-math-error).
 */
export function MathView({ tex, number }: { tex: string; number?: number }) {
  const { html, error } = renderTex(tex);
  return (
    <div className="doc-math">
      {error
        ? <pre className="doc-math-body doc-math-error">{tex}</pre>
        : <div className="doc-math-body" dangerouslySetInnerHTML={{ __html: html }} />}
      {number !== undefined && <span className="doc-math-number">({number})</span>}
    </div>
  );
}
