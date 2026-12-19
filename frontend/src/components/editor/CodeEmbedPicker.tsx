"use client";

import { SubForm } from "./popovers";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { tokens, type Token } from "../doc/highlight";
import "@/styles/doc.css";
import "@/styles/editor-embed.css";

/**
 * Picks the lines of a file to embed: the whole file, numbered and highlighted. A click on a line
 * sets the start, shift-click the end; dragging or the two number fields choose a range too.
 */

type Range = { start: number; end: number };

/** The file's highlighted tokens, line by line (a token spanning lines is split). */
function splitLines(code: string, language: string): Token[][] {
  const lines: Token[][] = [[]];
  for (const tok of tokens(code, language)) {
    const parts = tok.text.split("\n");
    parts.forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ text: part, classes: tok.classes });
    });
  }
  // A final newline doesn't start another line.
  if (lines.length > 1 && lines[lines.length - 1].length === 0 && code.endsWith("\n")) lines.pop();
  return lines;
}

const Line = memo(function Line({ n, toks, selected }: { n: number; toks: Token[]; selected: boolean }) {
  return (
    <div className={`ed-embed-line${selected ? " selected" : ""}`} data-line={n}>
      <span className="ed-embed-num">{n}</span>
      <span className="ed-embed-text">
        {toks.length ? toks.map((t, i) => (t.classes.length ? <span key={i} className={t.classes.join(" ")}>{t.text}</span> : t.text)) : "\u200b"}
      </span>
    </div>
  );
});

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function CodeEmbedPicker({ code, language, title, initial, submitLabel, onPick, onClose }: {
  /** The whole file. */
  code: string;
  language: string;
  /** Shown in the dialog's head (path or file name). */
  title: string;
  /** 1-based, inclusive. */
  initial?: Range;
  submitLabel?: string;
  onPick: (lines: Range) => void;
  onClose: () => void;
}) {
  const { m } = useI18n();
  const t = m.editor.embed;
  const dialog = useRef<HTMLDialogElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => splitLines(code, language), [code, language]);
  const total = Math.max(1, lines.length);
  const [range, setRange] = useState<Range>(() => {
    if (!initial) return { start: 1, end: total };
    const start = clamp(Math.trunc(initial.start), 1, total);
    return { start, end: clamp(Math.trunc(initial.end), start, total) };
  });
  const [draft, setDraft] = useState({ start: String(range.start), end: String(range.end) });
  const anchor = useRef(range.start);
  const dragging = useRef(false);
  const downOnBackdrop = useRef(false);

  const apply = (r: Range) => {
    const start = clamp(Math.min(r.start, r.end), 1, total);
    const end = clamp(Math.max(r.start, r.end), 1, total);
    setRange({ start, end });
    setDraft({ start: String(start), end: String(end) });
  };

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (!d.open) d.showModal();
    const first = scroller.current?.querySelector<HTMLElement>(`[data-line="${range.start}"]`);
    if (first && scroller.current) scroller.current.scrollTop = Math.max(0, first.offsetTop - scroller.current.clientHeight / 3);
    return () => { if (d.open) d.close(); };
    // Opened once; the first selected line is shown then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const up = () => { dragging.current = false; };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  const lineOf = (target: EventTarget | null) => {
    const el = (target as HTMLElement | null)?.closest?.("[data-line]");
    return el ? Number(el.getAttribute("data-line")) : null;
  };

  const commitDraft = (which: "start" | "end") => {
    const v = Number.parseInt(draft[which], 10);
    if (!Number.isFinite(v)) { setDraft({ start: String(range.start), end: String(range.end) }); return; }
    if (which === "start") apply({ start: v, end: Math.max(clamp(v, 1, total), range.end) });
    else apply({ start: Math.min(range.start, clamp(v, 1, total)), end: v });
  };

  const typed = (which: "start" | "end", value: string) => {
    setDraft((d) => ({ ...d, [which]: value }));
    const v = Number.parseInt(value, 10);
    if (!Number.isFinite(v) || v < 1 || v > total) return;
    // Apply as soon as it makes a valid range; otherwise on blur.
    if (which === "start" && v <= range.end) setRange({ start: v, end: range.end });
    if (which === "end" && v >= range.start) setRange({ start: range.start, end: v });
  };

  return (
    <dialog
      ref={dialog}
      className="ed-embed-dialog"
      aria-labelledby="ed-embed-title"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onPointerDown={(e) => { downOnBackdrop.current = e.target === dialog.current; }}
      onClick={(e) => { if (e.target === dialog.current && downOnBackdrop.current) onClose(); }}
    >
      <SubForm className="ed-embed-form" onSubmit={() => onPick(range)}>
        <header className="ed-embed-head">
          <h2 id="ed-embed-title" className="ed-embed-title">{title}</h2>
          <span className="ed-embed-range">{t.lines.replace("{start}", String(range.start)).replace("{end}", String(range.end))}</span>
        </header>

        <div
          ref={scroller}
          className="ed-embed-code"
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            const n = lineOf(e.target);
            if (n === null) return;
            e.preventDefault();
            if (e.shiftKey) apply({ start: anchor.current, end: n });
            else { anchor.current = n; apply({ start: n, end: n }); }
            dragging.current = true;
          }}
          onMouseOver={(e) => {
            if (!dragging.current) return;
            const n = lineOf(e.target);
            if (n !== null) apply({ start: anchor.current, end: n });
          }}
        >
          <pre><code className="hljs">
            {lines.map((toks, i) => <Line key={i} n={i + 1} toks={toks} selected={i + 1 >= range.start && i + 1 <= range.end} />)}
          </code></pre>
        </div>

        <div className="ed-embed-controls">
          <label className="ed-embed-field">
            <span>{t.start}</span>
            <input type="number" inputMode="numeric" min={1} max={total} value={draft.start} aria-label={t.start}
              onChange={(e) => typed("start", e.target.value)} onBlur={() => commitDraft("start")}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitDraft("start"); } }} />
          </label>
          <label className="ed-embed-field">
            <span>{t.end}</span>
            <input type="number" inputMode="numeric" min={1} max={total} value={draft.end} aria-label={t.end}
              onChange={(e) => typed("end", e.target.value)} onBlur={() => commitDraft("end")}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitDraft("end"); } }} />
          </label>
          <button type="button" className="secondary ed-embed-whole" onClick={() => { anchor.current = 1; apply({ start: 1, end: total }); }}>
            {t.whole}
          </button>
          <span className="ed-embed-spacer" />
          <button type="button" className="secondary" onClick={onClose}>{m.common.cancel}</button>
          <button type="button" data-submit className="ed-embed-submit">{submitLabel ?? t.insert}</button>
        </div>
      </SubForm>
    </dialog>
  );
}
