"use client";

import { baseKeymap, toggleMark } from "prosemirror-commands";
import { keymap } from "prosemirror-keymap";
import type { Node as PMNode } from "prosemirror-model";
import { EditorState, Plugin, PluginKey, TextSelection, type Command } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { createContext, useContext, useEffect, useImperativeHandle, useRef } from "react";
import type { Inline } from "../../lib/doc/schema";
import { inlineNodes, nodeInlines } from "./convert";
import { schema } from "./schema";
import { lineEdge } from "./keymap";

/**
 * Inline text outside the main editor's document (table cells): a small ProseMirror editor of its
 * own with the same marks, citations and line breaks. The main editor's toolbar, link and
 * citation popovers act on whichever editor has the focus (InlineHost).
 */

export type RefNumber = (refId: string) => number | undefined;

export interface InlineHost {
  /** The focused inline editor (null when it loses focus): the toolbar acts on it. */
  setActive: (view: EditorView | null) => void;
  openLink: (view: EditorView) => void;
  openCitation: (view: EditorView) => void;
  /** A citation in this editor clicked: its source. */
  editRef: (view: EditorView, pos: number) => void;
  undo: () => void;
  redo: () => void;
  /** After each change in an inline editor (the link bar follows its caret). */
  changed?: (docChanged: boolean) => void;
}
export const InlineHostContext = createContext<InlineHost | null>(null);

/** Mod-… bindings also as Ctrl-… (on macOS Mod is Cmd; Ctrl+B etc. work there too). */
export function withCtrl(keys: Record<string, Command>): Record<string, Command> {
  const out: Record<string, Command> = { ...keys };
  for (const [k, cmd] of Object.entries(keys)) if (k.startsWith("Mod-")) { const c = `Ctrl-${k.slice(4)}`; if (!(c in out)) out[c] = cmd; }
  return out;
}

/** Keys shared by every editor: marks, line break. */
export function markKeys(host: { openLink: (v: EditorView) => void; openCitation: (v: EditorView) => void }): Record<string, Command> {
  return {
    "Mod-b": toggleMark(schema.marks.b),
    "Mod-i": toggleMark(schema.marks.i),
    "Mod-u": toggleMark(schema.marks.u),
    "Mod-Shift-x": toggleMark(schema.marks.s),
    "Mod-e": toggleMark(schema.marks.code),
    "Mod-k": (_s, _d, view) => { if (view) host.openLink(view); return true; },
    "Mod-Shift-k": (_s, _d, view) => { if (view) host.openCitation(view); return true; },
  };
}

export const insertBreak: Command = (state, dispatch) => {
  if (dispatch) dispatch(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView());
  return true;
};

/** Citation numbers as decorations (data-n), read from a function that may change. */
export const citationKey = new PluginKey<{ numbers: RefNumber }>("citations");
export function citationPlugin(initial: RefNumber) {
  return new Plugin<{ numbers: RefNumber }>({
    key: citationKey,
    state: {
      init: () => ({ numbers: initial }),
      apply: (tr, v) => (tr.getMeta(citationKey) as { numbers: RefNumber } | undefined) ?? v,
    },
    props: {
      decorations(state) {
        const { numbers } = citationKey.getState(state)!;
        const decos: Decoration[] = [];
        state.doc.descendants((node, pos) => {
          if (node.type === schema.nodes.citation) {
            const n = numbers(node.attrs.ref as string);
            decos.push(Decoration.node(pos, pos + node.nodeSize, { "data-n": n ? String(n) : "?" }));
          }
        });
        return DecorationSet.create(state.doc, decos);
      },
    },
  });
}

const sameInlines = (a: Inline[], b: Inline[]) => JSON.stringify(a) === JSON.stringify(b);

export interface InlineEditorHandle {
  focus: (at?: "start" | "end" | "all") => void;
  view: () => EditorView | null;
}

export function InlineEditor({
  value, onChange, onKeyDown, autoFocus, className, refNumber, placeholder, handleRef, label,
}: {
  value: Inline[];
  onChange: (value: Inline[]) => void;
  /** Called first for every key; return true when handled. */
  onKeyDown?: (e: KeyboardEvent, view: EditorView) => boolean;
  autoFocus?: "start" | "end" | "all";
  className?: string;
  refNumber?: RefNumber;
  placeholder?: string;
  handleRef?: React.Ref<InlineEditorHandle>;
  label?: string;
}) {
  const host = useContext(InlineHostContext);
  const mount = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const latest = useRef({ onChange, onKeyDown, host, value });
  useEffect(() => { latest.current = { onChange, onKeyDown, host, value }; });

  useImperativeHandle(handleRef, () => ({
    focus: (at = "end") => {
      const view = viewRef.current;
      if (!view) return;
      view.focus();
      const doc = view.state.doc;
      const sel = at === "all" ? TextSelection.create(doc, 0, doc.content.size)
        : TextSelection.create(doc, at === "start" ? 0 : doc.content.size);
      view.dispatch(view.state.tr.setSelection(sel));
    },
    view: () => viewRef.current,
  }), []);

  useEffect(() => {
    const el = mount.current!;
    const relay = {
      openLink: (v: EditorView) => latest.current.host?.openLink(v),
      openCitation: (v: EditorView) => latest.current.host?.openCitation(v),
    };
    const state = EditorState.create({
      doc: schema.nodes.caption.create(null, inlineNodes(latest.current.value)),
      plugins: [
        citationPlugin(refNumber ?? (() => undefined)),
        keymap(withCtrl({
          Enter: insertBreak,
          "Shift-Enter": insertBreak,
          Home: lineEdge("start", false),
          End: lineEdge("end", false),
          "Shift-Home": lineEdge("start", true),
          "Shift-End": lineEdge("end", true),
          "Mod-z": () => { latest.current.host?.undo(); return true; },
          "Mod-Shift-z": () => { latest.current.host?.redo(); return true; },
          "Mod-y": () => { latest.current.host?.redo(); return true; },
          ...markKeys(relay),
        })),
        keymap(baseKeymap),
      ],
    });
    const view = new EditorView({ mount: el }, {
      state,
      attributes: { class: "ed-inline", role: "textbox", ...(label ? { "aria-label": label } : {}), ...(placeholder ? { "data-placeholder": placeholder } : {}) },
      handleKeyDown: (v, e) => latest.current.onKeyDown?.(e, v) ?? false,
      handleClick: (v, _pos, event) => {
        const el = (event.target as HTMLElement).closest?.("sup.ed-cite");
        if (!el || !v.dom.contains(el)) return false;
        let pos = v.posAtDOM(el, 0);
        if (v.state.doc.nodeAt(pos)?.type !== schema.nodes.citation) pos -= 1;
        if (v.state.doc.nodeAt(pos)?.type !== schema.nodes.citation) return false;
        latest.current.host?.editRef(v, pos);
        return true;
      },
      handleDOMEvents: {
        focus: (v) => { latest.current.host?.setActive(v); return false; },
        blur: (v) => {
          // Keep it active while focus moves into the toolbar or a popover (they hand it back).
          setTimeout(() => { if (!v.hasFocus() && !document.activeElement?.closest(".ed-keep-focus")) latest.current.host?.setActive(null); }, 0);
          return false;
        },
      },
      dispatchTransaction(tr) {
        const next = view.state.apply(tr);
        view.updateState(next);
        view.dom.classList.toggle("ed-empty", next.doc.content.size === 0);
        if (tr.docChanged) latest.current.onChange(nodeInlines(next.doc));
        latest.current.host?.changed?.(tr.docChanged);
      },
    });
    view.dom.classList.toggle("ed-empty", view.state.doc.content.size === 0);
    viewRef.current = view;
    if (autoFocus) {
      view.focus();
      const doc = view.state.doc;
      view.dispatch(view.state.tr.setSelection(autoFocus === "all"
        ? TextSelection.create(doc, 0, doc.content.size)
        : TextSelection.create(doc, autoFocus === "start" ? 0 : doc.content.size)));
    }
    return () => {
      if (latest.current.host && view.hasFocus()) latest.current.host.setActive(null);
      view.destroy();
      viewRef.current = null;
    };
    // The editor is made once; value changes from outside are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Outside changes (undo, another view): replace the content, keep the caret where it fits.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || sameInlines(nodeInlines(view.state.doc), value)) return;
    const { from } = view.state.selection;
    const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, inlineNodes(value));
    tr.setSelection(TextSelection.create(tr.doc, Math.min(from, tr.doc.content.size)));
    view.updateState(view.state.apply(tr));
    view.dom.classList.toggle("ed-empty", view.state.doc.content.size === 0);
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (view) view.dispatch(view.state.tr.setMeta(citationKey, { numbers: refNumber ?? (() => undefined) }));
  }, [refNumber]);

  return <div ref={mount} className={className} />;
}

/** Inline runs, read-only (table cells not being edited). */
export function InlineView({ value, refNumber }: { value: Inline[]; refNumber?: RefNumber }) {
  return <>{value.map((x, i) => renderInline(x, i, refNumber))}</>;
}

function renderInline(x: Inline, key: number, refNumber?: RefNumber): React.ReactNode {
  if ("br" in x) return <br key={key} />;
  if ("ref" in x) return <sup key={key} className="ed-cite" data-n={refNumber?.(x.ref) ?? "?"} />;
  let node: React.ReactNode = x.t;
  if (x.code) node = <code>{node}</code>;
  if (x.s) node = <s>{node}</s>;
  if (x.u) node = <u>{node}</u>;
  if (x.i) node = <em>{node}</em>;
  if (x.b) node = <strong>{node}</strong>;
  if (x.href) node = <a href={x.href} rel="noopener noreferrer nofollow" onClick={(e) => e.preventDefault()}>{node}</a>;
  return <span key={key}>{node}</span>;
}

/** Text of a node's inline content, for quick checks. */
export const nodeText = (node: PMNode) => node.textContent;
