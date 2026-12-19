export const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Scrolls an element into view and highlights it for a moment. `block`: where it lands; "start"
 * leaves room for the sticky bars (the element's scroll-margin-top).
 */
export function flash(el: HTMLElement, scroll = true, block: ScrollLogicalPosition = "center") {
  if (scroll) el.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block });
  el.classList.remove("doc-flash");
  void el.offsetWidth;   // restart the animation
  el.classList.add("doc-flash");
  window.setTimeout(() => el.classList.remove("doc-flash"), 2000);
}
