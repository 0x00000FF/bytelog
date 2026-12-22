// Paper's widget: <paper-progress>, a thin bar at the top of the window that fills as a post is
// read. Shadow DOM (nothing outside it changes), one passive scroll listener, at most one update
// per frame.
class PaperProgress extends HTMLElement {
  #bar = null;
  #frame = 0;
  #update = () => {
    this.#frame = 0;
    const doc = document.documentElement;
    const max = doc.scrollHeight - innerHeight;
    this.#bar.style.transform = `scaleX(${max > 0 ? Math.min(1, scrollY / max) : 0})`;
  };
  #schedule = () => { if (!this.#frame) this.#frame = requestAnimationFrame(this.#update); };
  connectedCallback() {
    if (!this.shadowRoot) {
      const root = this.attachShadow({ mode: "open" });
      const style = new CSSStyleSheet();
      style.replaceSync(`:host { position: fixed; inset: 0 0 auto 0; height: 3px; z-index: 50; pointer-events: none; }
        div { height: 100%; background: var(--t-progress, var(--accent)); transform-origin: 0 50%; transform: scaleX(0); }`);
      root.adoptedStyleSheets = [style];
      this.#bar = document.createElement("div");
      root.append(this.#bar);
    }
    addEventListener("scroll", this.#schedule, { passive: true });
    addEventListener("resize", this.#schedule, { passive: true });
    this.#schedule();
  }
  disconnectedCallback() {
    removeEventListener("scroll", this.#schedule);
    removeEventListener("resize", this.#schedule);
    if (this.#frame) cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }
}
customElements.define("paper-progress", PaperProgress);
