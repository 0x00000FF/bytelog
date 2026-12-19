import { SHADES, type CellBorder, type Shade } from "./schema";

/**
 * How table shades and borders look, for the editor's table and the published page alike.
 * Named shades follow the site's theme (their own light and dark tones, CSS variables in
 * styles/doc.css); "#rrggbb" is used as given. A border without a colour takes the text colour.
 */
export const isShadeName = (s: string): s is (typeof SHADES)[number] => (SHADES as readonly string[]).includes(s);

export const shadeBg = (s: Shade) => (isShadeName(s) ? `var(--shade-${s}-bg)` : s);
export const shadeFg = (s: Shade) => (isShadeName(s) ? `var(--shade-${s}-fg)` : s);

/** One cell edge as CSS (a double line needs 3px to show as two). */
export const borderCss = (b: CellBorder) =>
  b.style === "none" ? "none" : `${b.style === "double" ? Math.max(3, b.width) : b.width}px ${b.style} ${b.color ? shadeFg(b.color) : "var(--text)"}`;
