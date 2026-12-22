// Callout: an example ByteLog editor plugin. The core shows <callout-box> on the page and
// <callout-box-editor> in the editor, each inside a shadow root with this plugin's style.css, and
// gives them `data` (this block's data) and `bytelog` (the host: locale, colorScheme, ui.confirm).
const MARKS = { info: "i", tip: "✓", warn: "!" };
const LABELS = {
  ko: { info: "정보", tip: "팁", warn: "주의", text: "내용" },
  en: { info: "Info", tip: "Tip", warn: "Warning", text: "Text" },
  ja: { info: "情報", tip: "ヒント", warn: "注意", text: "内容" },
};
const labels = (el) => LABELS[el.bytelog?.locale] ?? LABELS.en;
const clean = (d) => ({ tone: ["info", "tip", "warn"].includes(d?.tone) ? d.tone : "info", text: typeof d?.text === "string" ? d.text.slice(0, 2000) : "" });

class CalloutBox extends HTMLElement {
  #data = clean({});
  set data(v) { this.#data = clean(v); this.render(); }
  get data() { return this.#data; }
  connectedCallback() { this.render(); }
  render() {
    if (!this.isConnected) return;
    const box = document.createElement("div");
    box.className = "callout";
    box.dataset.tone = this.#data.tone;
    box.setAttribute("role", "note");
    const mark = document.createElement("span");
    mark.className = "callout-mark";
    mark.setAttribute("aria-label", labels(this)[this.#data.tone]);
    mark.textContent = MARKS[this.#data.tone];
    const text = document.createElement("p");
    text.className = "callout-text";
    text.textContent = this.#data.text; // text only: never innerHTML
    box.append(mark, text);
    this.replaceChildren(box);
  }
}

class CalloutBoxEditor extends HTMLElement {
  #data = clean({});
  #area = null;
  #buttons = [];
  set data(v) { this.#data = clean(v); this.sync(); }
  get data() { return this.#data; }
  connectedCallback() {
    if (this.#area) return;
    const l = labels(this);
    const tones = document.createElement("div");
    tones.className = "tones";
    this.#buttons = ["info", "tip", "warn"].map((tone) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = l[tone];
      b.addEventListener("click", () => this.change({ ...this.#data, tone }));
      tones.append(b);
      return [tone, b];
    });
    this.#area = document.createElement("textarea");
    this.#area.setAttribute("aria-label", l.text);
    this.#area.maxLength = 2000;
    this.#area.addEventListener("input", () => this.change({ ...this.#data, text: this.#area.value }));
    this.append(tones, this.#area);
    this.sync();
  }
  sync() {
    if (!this.#area) return;
    if (this.#area.value !== this.#data.text) this.#area.value = this.#data.text;
    for (const [tone, b] of this.#buttons) b.setAttribute("aria-pressed", String(tone === this.#data.tone));
  }
  change(next) {
    this.#data = clean(next);
    this.sync();
    this.dispatchEvent(new CustomEvent("bytelog-change", { detail: { data: this.#data, fallback: this.#data.text } }));
  }
}

customElements.define("callout-box", CalloutBox);
customElements.define("callout-box-editor", CalloutBoxEditor);
