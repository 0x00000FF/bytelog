"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { MAX_TEX_LENGTH } from "@/lib/doc/schema";
import { MathView, renderTex } from "@/components/doc/Math";
import "@/styles/editor-math.css";

/** The outer editor's commands, for keys pressed inside the TeX input. */
export interface MathHost {
  undo(): void;
  redo(): void;
  focusPrev(): void;
  focusNext(): void;
  newBlockAfter(): void;
  deleteBlock(): void;
}

type StructureKey = "frac" | "sqrt" | "root" | "sub" | "sup" | "sum" | "int" | "lim" | "matrix" | "cases";

/** Snippets: ⟨…⟩ marks a placeholder; the first one is selected after inserting (or takes the selection). */
const STRUCTURES: { key: StructureKey; glyph: string; snippet: string }[] = [
  { key: "frac", glyph: "a⁄b", snippet: "\\frac{⟨a⟩}{⟨b⟩}" },
  { key: "sqrt", glyph: "√x", snippet: "\\sqrt{⟨x⟩}" },
  { key: "root", glyph: "ⁿ√x", snippet: "\\sqrt[⟨n⟩]{⟨x⟩}" },
  { key: "sub", glyph: "xᵢ", snippet: "_{⟨i⟩}" },
  { key: "sup", glyph: "x²", snippet: "^{⟨2⟩}" },
  { key: "sum", glyph: "∑", snippet: "\\sum_{⟨i=1⟩}^{⟨n⟩}" },
  { key: "int", glyph: "∫", snippet: "\\int_{⟨a⟩}^{⟨b⟩}" },
  { key: "lim", glyph: "lim", snippet: "\\lim_{⟨x \\to 0⟩}" },
  { key: "matrix", glyph: "(⋯)", snippet: "\\begin{pmatrix} ⟨a⟩ & ⟨b⟩ \\\\ ⟨c⟩ & ⟨d⟩ \\end{pmatrix}" },
  { key: "cases", glyph: "{⋯", snippet: "\\begin{cases} ⟨a⟩ & ⟨x > 0⟩ \\\\ ⟨b⟩ & ⟨x \\le 0⟩ \\end{cases}" },
];

const GREEK: [string, string][] = [
  ["α", "\\alpha"], ["β", "\\beta"], ["γ", "\\gamma"], ["δ", "\\delta"], ["ε", "\\varepsilon"], ["θ", "\\theta"],
  ["λ", "\\lambda"], ["μ", "\\mu"], ["π", "\\pi"], ["σ", "\\sigma"], ["φ", "\\varphi"], ["ω", "\\omega"],
  ["Γ", "\\Gamma"], ["Δ", "\\Delta"], ["Θ", "\\Theta"], ["Λ", "\\Lambda"], ["Σ", "\\Sigma"], ["Φ", "\\Phi"], ["Ω", "\\Omega"],
];

const OPERATORS: [string, string][] = [
  ["±", "\\pm"], ["×", "\\times"], ["÷", "\\div"], ["≤", "\\le"], ["≥", "\\ge"], ["≠", "\\ne"], ["≈", "\\approx"],
  ["∞", "\\infty"], ["∂", "\\partial"], ["∇", "\\nabla"], ["→", "\\to"], ["⇒", "\\Rightarrow"], ["∈", "\\in"],
  ["∀", "\\forall"], ["∃", "\\exists"],
];

/** A snippet without its markers, and where its placeholders are. */
function expand(snippet: string): { text: string; holes: [number, number][] } {
  let text = "";
  const holes: [number, number][] = [];
  for (let i = 0; i < snippet.length; i++) {
    const ch = snippet[i];
    if (ch === "⟨") holes.push([text.length, text.length]);
    else if (ch === "⟩") holes[holes.length - 1][1] = text.length;
    else text += ch;
  }
  return { text, holes };
}

const PREVIEW_DELAY_MS = 100;

/**
 * A display equation's editor: TeX on the left of the eye, KaTeX right under it, live. A parse
 * error is shown in place (message, and the spot marked in the input) while the last good render
 * stays visible, dimmed. History belongs to the outer editor: every change goes out through
 * `onChange` and undo/redo keys are handed to `host`.
 */
export function MathEditor({ tex, numbered, number, onChange, host, autoFocus = false }: {
  tex: string;
  numbered: boolean;
  /** Its equation number when numbered (from equationNumbers(doc)), live. */
  number?: number;
  onChange: (patch: { tex?: string; numbered?: boolean }) => void;
  host: MathHost;
  autoFocus?: boolean;
}) {
  const { m } = useI18n();
  const t = m.editorMath;
  const input = useRef<HTMLTextAreaElement>(null);
  const pendingSelection = useRef<{ value: string; start: number; end: number } | null>(null);
  const hostRef = useRef(host);
  useEffect(() => { hostRef.current = host; });

  // What is typed here, kept locally so the caret never jumps while the outer editor catches up;
  // a different `tex` from outside (undo, redo) replaces it.
  const [value, setValue] = useState(tex);
  const [sent, setSent] = useState(tex);
  if (tex !== sent) {
    setSent(tex);
    setValue(tex);
  }

  const [preview, setPreview] = useState(() => ({ tex, error: renderTex(tex).error }));
  const [good, setGood] = useState(() => (renderTex(tex).error ? "" : tex));
  useEffect(() => {
    if (value === preview.tex) return;
    const timer = setTimeout(() => {
      const r = renderTex(value);
      setPreview({ tex: value, error: r.error });
      if (!r.error) setGood(value);
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [value, preview.tex]);

  const change = (next: string, selection?: { start: number; end: number }) => {
    const v = next.slice(0, MAX_TEX_LENGTH);
    if (selection) pendingSelection.current = { value: v, ...selection };
    setValue(v);
    setSent(v);
    if (v !== tex) onChange({ tex: v });
  };

  // Grow with the text; restore the caret after a palette insert.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
    const sel = pendingSelection.current;
    if (sel && sel.value === value) {
      pendingSelection.current = null;
      el.focus();
      el.setSelectionRange(sel.start, sel.end);
    }
  }, [value]);

  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);

  // Undo/redo from the browser's menu (or a gesture) goes to the outer editor as well.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const onBeforeInput = (e: InputEvent) => {
      if (e.inputType === "historyUndo") { e.preventDefault(); hostRef.current.undo(); }
      else if (e.inputType === "historyRedo") { e.preventDefault(); hostRef.current.redo(); }
    };
    el.addEventListener("beforeinput", onBeforeInput);
    return () => el.removeEventListener("beforeinput", onBeforeInput);
  }, []);

  /** Inserts at the caret (replacing the selection); a snippet's first placeholder ends up selected. */
  function insert(snippet: string, command = false) {
    const el = input.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const selected = value.slice(start, end);
    const before = value.slice(0, start);
    const after = value.slice(end);
    if (command) {
      // "\alpha" right before a letter would read as another command: keep them apart.
      const text = /^[A-Za-z]/.test(after) ? `${snippet} ` : snippet;
      const caret = start + snippet.length;
      change(before + text + after, { start: caret, end: caret });
      return;
    }
    let { text, holes } = expand(snippet);
    if (selected && holes.length) {
      // The selection goes into the first placeholder; the next one is selected.
      const [a, b] = holes[0];
      text = text.slice(0, a) + selected + text.slice(b);
      const shift = selected.length - (b - a);
      holes = holes.slice(1).map(([x, y]) => [x + shift, y + shift]);
    }
    const [hs, he] = holes[0] ?? [text.length, text.length];
    change(before + text + after, { start: start + hs, end: start + he });
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    const el = e.currentTarget;
    if (mod && !e.altKey && key === "z") { e.preventDefault(); if (e.shiftKey) host.redo(); else host.undo(); return; }
    if (mod && !e.altKey && !e.shiftKey && key === "y") { e.preventDefault(); host.redo(); return; }
    if (mod && !e.altKey && !e.shiftKey && e.key === "ArrowUp") {
      if (el.selectionStart === 0 && el.selectionEnd === 0) { e.preventDefault(); host.focusPrev(); }
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.key === "ArrowDown") { e.preventDefault(); host.focusNext(); return; }
    if (mod && e.key === "Enter") { e.preventDefault(); host.newBlockAfter(); return; }
    if (e.key === "Backspace" && !mod && !e.altKey && value === "") { e.preventDefault(); host.deleteBlock(); return; }
    if (e.key === "Tab" && !mod && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      const s = el.selectionStart;
      change(value.slice(0, s) + "  " + value.slice(el.selectionEnd), { start: s + 2, end: s + 2 });
    }
  }

  const error = preview.error;
  // Mark the error's spot only while it belongs to what is in the input.
  const mark = error && error.position !== undefined && preview.tex === value ? Math.min(error.position, value.length) : null;
  const stale = !!error && !!good && good !== value;
  const shown = error ? good : preview.tex;
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();

  return (
    <div className={`ed-math${error ? " has-error" : ""}`}>
      <div className="ed-math-palette" role="toolbar" aria-label={t.palette}>
        <div className="ed-math-group" role="group" aria-label={t.groups.structures}>
          {STRUCTURES.map((s) => (
            <button key={s.key} type="button" className="ed-math-key" title={t.structures[s.key]} aria-label={t.structures[s.key]}
              onMouseDown={keepFocus} onClick={() => insert(s.snippet)}>
              {s.glyph}
            </button>
          ))}
        </div>
        <div className="ed-math-group" role="group" aria-label={t.groups.greek}>
          {GREEK.map(([glyph, cmd]) => (
            <button key={cmd} type="button" className="ed-math-key" title={cmd} aria-label={cmd}
              onMouseDown={keepFocus} onClick={() => insert(cmd, true)}>
              {glyph}
            </button>
          ))}
        </div>
        <div className="ed-math-group" role="group" aria-label={t.groups.operators}>
          {OPERATORS.map(([glyph, cmd]) => (
            <button key={cmd} type="button" className="ed-math-key" title={cmd} aria-label={cmd}
              onMouseDown={keepFocus} onClick={() => insert(cmd, true)}>
              {glyph}
            </button>
          ))}
        </div>
        <label className="check ed-math-numbered">
          <input type="checkbox" checked={numbered} onChange={(e) => onChange({ numbered: e.target.checked })} />
          {t.numbered}{numbered && number !== undefined && <span className="ed-math-n">({number})</span>}
        </label>
      </div>

      <div className="ed-math-field">
        <div className="ed-math-backdrop" aria-hidden="true">
          {mark === null ? value : (
            <>
              {value.slice(0, mark)}
              <mark className={mark >= value.length ? "end" : undefined}>{value.slice(mark, mark + 1) || " "}</mark>
              {value.slice(mark + 1)}
            </>
          )}
          {"\n"}
        </div>
        <textarea
          ref={input}
          className="ed-math-input"
          aria-label={t.input}
          aria-invalid={error ? true : undefined}
          placeholder={t.placeholder}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          rows={1}
          maxLength={MAX_TEX_LENGTH}
          value={value}
          onChange={(e) => change(e.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>

      {error && (
        <p className="ed-math-error" role="status">
          <span className="ed-math-error-label">{t.error}</span> {error.message}
        </p>
      )}

      <div className={`ed-math-preview${stale ? " stale" : ""}`} aria-label={t.preview}>
        {shown ? <MathView tex={shown} number={numbered ? number : undefined} /> : null}
      </div>
    </div>
  );
}
