import { baseKeymap, chainCommands, joinTextblockBackward } from "prosemirror-commands";
import { redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import type { Node as PMNode } from "prosemirror-model";
import { NodeSelection, TextSelection, type Command, type EditorState } from "prosemirror-state";
import { newId } from "../../lib/doc/schema";
import {
  allBlocks, blockById, currentBlock, deleteBlock, focusSibling, moveHorizontal, moveVertical, newBlockBelow, selectBlockById, setRows, withoutBlock,
} from "./commands";
import { insertBreak, markKeys, withCtrl } from "./inline";
import { schema, TEXT_BLOCKS } from "./schema";

/**
 * Keys of the main editor. Enter is a line break inside a block, Ctrl+Enter starts a new block,
 * Backspace in an empty block deletes it, Ctrl+↑/↓ go block by block, Alt+Shift+arrows move it.
 */

const n = schema.nodes;

export interface KeyHost {
  focusers: Map<string, (at: "start" | "end") => void>;
  openLink: Parameters<typeof markKeys>[0]["openLink"];
  openCitation: Parameters<typeof markKeys>[0]["openCitation"];
}

const inCode = (state: EditorState) => state.selection.$from.parent.type === n.code_text;

const enter: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if (inCode(state)) { dispatch?.(state.tr.insertText("\n").scrollIntoView()); return true; }
  if ($from.parent.type === n.list_item) {
    const list = $from.node($from.depth - 1);
    const item = $from.parent;
    if (item.content.size === 0) return exitList(state, dispatch);
    if (dispatch) {
      const tr = state.tr;
      if (!state.selection.empty) tr.deleteSelection();
      tr.split(tr.selection.from);
      dispatch(tr.scrollIntoView());
    }
    return list != null;
  }
  if ($from.parent.inlineContent) return insertBreak(state, dispatch);
  return false;
};

/** Enter on an empty list item: the item goes and a paragraph follows the list. */
const exitList: Command = (state, dispatch) => {
  const { $from } = state.selection;
  const loc = currentBlock(state);
  if (!loc || loc.block.type !== n.list) return false;
  const itemIndex = $from.index($from.depth - 1);
  const list = loc.block;
  if (!dispatch) return true;
  const items: PMNode[] = [];
  list.forEach((li, _, i) => { if (i !== itemIndex) items.push(li); });
  const para = n.paragraph.create({ id: newId() });
  const tr = state.tr;
  if (items.length === 0) {
    tr.replaceWith(loc.blockPos, loc.blockPos + list.nodeSize, para);
  } else {
    // Keep the items above in the list; the ones below follow in a list of their own.
    const before = items.slice(0, itemIndex);
    const after = items.slice(itemIndex);
    const rows: PMNode[] = [];
    tr.doc.forEach((r) => rows.push(r));
    const blocks: PMNode[] = [];
    loc.row.forEach((b, _, i) => blocks.push(i === loc.blockIndex ? (before.length ? list.type.create(list.attrs, before) : para) : b));
    rows[loc.rowIndex] = n.row.create(loc.row.attrs, blocks);
    const extra: PMNode[] = [];
    if (before.length) extra.push(n.row.create({ id: newId() }, [para]));
    if (after.length) extra.push(n.row.create({ id: newId() }, [list.type.create({ ...list.attrs, id: newId() }, after)]));
    rows.splice(loc.rowIndex + 1, 0, ...extra);
    setRows(tr, rows);
  }
  dispatch(selectBlockById(tr, para.attrs.id as string, "start"));
  return true;
};

/** Backspace: empty block → gone (focus the previous one); at the start of a block → never merge rows. */
function backspace(host: KeyHost): Command {
  return (state, dispatch, view) => {
    const sel = state.selection;
    const loc = currentBlock(state);
    if (!loc) return false;
    if (sel instanceof NodeSelection && sel.node === loc.block) {
      if (dispatch) deleteBlock(state, dispatch, loc, "prev");
      return true;
    }
    if (!sel.empty) return false;
    const { $from } = sel;
    if ($from.parentOffset > 0) return false;
    const block = loc.block;
    const parent = $from.parent;
    // Empty text block (or a list's only, empty item; or empty code): delete the block.
    const emptyBlock = (block.isTextblock && block.content.size === 0)
      || (block.type === n.list && block.childCount === 1 && block.firstChild!.content.size === 0)
      || (block.type === n.code_block && parent.type === n.code_text && parent.content.size === 0);
    if (emptyBlock) {
      if (dispatch) deleteBlock(state, dispatch, loc, "prev");
      if (view) setTimeout(() => focusAfterDelete(view, host), 0);
      return true;
    }
    if (block.type === n.list) {
      const index = $from.index($from.depth - 1);
      if (index > 0) {
        if (parent.content.size === 0 && dispatch) {
          // An empty item in the middle: remove it, caret to the end of the one above.
          const from = $from.before();
          const tr = state.tr.delete(from, from + parent.nodeSize);
          tr.setSelection(TextSelection.create(tr.doc, from - 1));
          dispatch(tr.scrollIntoView());
          return true;
        }
        return joinTextblockBackward(state, dispatch, view);
      }
      return true;
    }
    if (TEXT_BLOCKS.has(block.type.name)) {
      // A heading or quote first becomes a paragraph.
      if (block.type !== n.paragraph) {
        dispatch?.(state.tr.setNodeMarkup(loc.blockPos, n.paragraph, { id: block.attrs.id }));
        return true;
      }
      // Merge into the previous block when it is a paragraph, heading or quote; else just go there.
      const order = allBlocks(state.doc);
      const i = order.findIndex((b) => b.blockPos === loc.blockPos);
      const prev = order[i - 1];
      if (!prev) return true;
      if (TEXT_BLOCKS.has(prev.block.type.name)) {
        if (dispatch) {
          const id = prev.block.attrs.id as string;
          const at = prev.block.content.size;
          const merged = prev.block.type.create(prev.block.attrs, prev.block.content.append(block.content));
          const tr = setRows(state.tr, withoutBlock(state.doc, loc));
          const target = blockById(tr.doc, id)!;
          tr.replaceWith(target.blockPos, target.blockPos + target.block.nodeSize, merged);
          tr.setSelection(TextSelection.create(tr.doc, target.blockPos + 1 + at));
          dispatch(tr.scrollIntoView());
        }
        return true;
      }
      if (view) focusSibling(view, -1, host.focusers, loc);
      return true;
    }
    // Start of a caption, code or table text: stay inside the block.
    return true;
  };
}

/** After deleting an empty block, node views that hold their own inputs take the focus back. */
function focusAfterDelete(view: import("prosemirror-view").EditorView, host: KeyHost) {
  const loc = currentBlock(view.state);
  if (!loc) return;
  const f = host.focusers.get(loc.block.attrs.id as string);
  if (f && view.state.selection instanceof NodeSelection) f("end");
}

/** Delete at the end of a block: merge the next paragraph in, never across other kinds. */
const del: Command = (state, dispatch) => {
  const sel = state.selection;
  const loc = currentBlock(state);
  if (!loc) return false;
  if (sel instanceof NodeSelection && sel.node === loc.block) { if (dispatch) deleteBlock(state, dispatch, loc, "next"); return true; }
  if (!sel.empty) return false;
  const { $from } = sel;
  if ($from.parentOffset < $from.parent.content.size) return false;
  if (inCode(state) || $from.parent.type === n.caption) return true;
  if ($from.parent.type === n.list_item) {
    const list = $from.node($from.depth - 1);
    return $from.index($from.depth - 1) < list.childCount - 1 ? false : true;
  }
  return true;
};

const tabInCode: Command = (state, dispatch) => {
  if (!inCode(state)) return false;
  dispatch?.(state.tr.insertText("  ").scrollIntoView());
  return true;
};
const shiftTabInCode: Command = (state, dispatch) => {
  if (!inCode(state)) return false;
  const { $from } = state.selection;
  const text = $from.parent.textContent;
  const lineStart = text.lastIndexOf("\n", $from.parentOffset - 1) + 1;
  const spaces = /^ {1,2}/.exec(text.slice(lineStart))?.[0].length ?? 0;
  if (spaces && dispatch) dispatch(state.tr.delete($from.start() + lineStart, $from.start() + lineStart + spaces));
  return true;
};

/**
 * Home/End: the start/end of the caret's visual line inside its text block. (The browser's own
 * line boundaries are lost in the editor's grid layout and would run to the document's start.)
 */
export function lineEdge(side: "start" | "end", extend: boolean): Command {
  return (state, dispatch, view) => {
    if (!view) return false;
    const { $head } = state.selection;
    if (!$head.parent.inlineContent) return false;
    const start = $head.start(), end = $head.end();
    let target: number;
    try {
      const caret = view.coordsAtPos($head.pos, side === "start" ? 1 : -1);
      const el = view.domAtPos(start).node as HTMLElement;
      const box = (el.nodeType === 1 ? el : el.parentElement!).getBoundingClientRect();
      const y = (caret.top + caret.bottom) / 2;
      const hit = view.posAtCoords({ left: side === "start" ? box.left + 1 : box.right - 1, top: y });
      target = hit ? Math.min(end, Math.max(start, hit.pos)) : side === "start" ? start : end;
      // posAtCoords may land on the neighbouring line at a wrap: keep to the caret's line.
      if (side === "start" && target > $head.pos) target = start;
      if (side === "end" && target < $head.pos) target = end;
    } catch {
      target = side === "start" ? start : end;
    }
    if (dispatch) {
      const anchor = extend ? state.selection.anchor : target;
      dispatch(state.tr.setSelection(TextSelection.create(state.doc, anchor, target)).scrollIntoView());
    }
    return true;
  };
}

/**
 * Mod-a selects the paragraph (heading, list item, caption, code…) the caret is in, never the whole
 * document; pressed again, or over several blocks or a selected block, it does nothing.
 */
const selectAllInBlock: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  if ($from.parent !== $to.parent || !$from.parent.inlineContent) return true;
  if (state.selection.from === $from.start() && state.selection.to === $from.end()) return true;
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, $from.start(), $from.end())));
  return true;
};

/** Formatting keys and the feature each needs; without it the key is swallowed, so the browser's own formatting does not happen either. */
const FORMAT_KEYS: Record<string, string> = {
  "Mod-b": "bold", "Mod-i": "italic", "Mod-u": "underline", "Mod-Shift-x": "strike", "Mod-e": "inlineCode", "Mod-k": "link", "Mod-Shift-k": "cite",
};
const swallow: Command = () => true;

/**
 * What the place allows (lib/editor-features): keys for formatting it doesn't allow, and moving a
 * block beside another (Alt+Shift+←/→) without side by side, do nothing — not even the browser's own.
 */
export function editorKeymap(host: KeyHost, { columns = true, features }: { columns?: boolean; features?: ReadonlySet<string> } = {}) {
  const blockNav = (dir: -1 | 1): Command => (_s, _d, view) => (view ? focusSibling(view, dir, host.focusers) : false);
  const sideways: Record<string, Command> = !columns
    ? { "Alt-Shift-ArrowLeft": swallow, "Alt-Shift-ArrowRight": swallow }
    : {
        "Alt-Shift-ArrowLeft": (state, dispatch) => moveHorizontal(state, dispatch ?? (() => {}), -1),
        "Alt-Shift-ArrowRight": (state, dispatch) => moveHorizontal(state, dispatch ?? (() => {}), 1),
      };
  const marks = markKeys(host);
  const formatting = Object.fromEntries(Object.entries(FORMAT_KEYS).map(([key, feature]) =>
    [key, !features || features.has(feature) ? marks[key] : swallow]));
  return [
    keymap(withCtrl({
      Enter: enter,
      "Shift-Enter": (state, dispatch) => (inCode(state) ? (dispatch?.(state.tr.insertText("\n")), true) : insertBreak(state, dispatch)),
      "Mod-Enter": (state, dispatch) => newBlockBelow(state, dispatch ?? (() => {})),
      Backspace: backspace(host),
      Delete: del,
      "Ctrl-ArrowUp": blockNav(-1),
      "Ctrl-ArrowDown": blockNav(1),
      "Mod-ArrowUp": blockNav(-1),
      "Mod-ArrowDown": blockNav(1),
      "Alt-Shift-ArrowUp": (state, dispatch) => moveVertical(state, dispatch ?? (() => {}), -1),
      "Alt-Shift-ArrowDown": (state, dispatch) => moveVertical(state, dispatch ?? (() => {}), 1),
      ...sideways,
      Home: lineEdge("start", false),
      End: lineEdge("end", false),
      "Shift-Home": lineEdge("start", true),
      "Shift-End": lineEdge("end", true),
      Tab: tabInCode,
      "Shift-Tab": shiftTabInCode,
      "Mod-a": selectAllInBlock,
      "Mod-z": undo,
      "Mod-Shift-z": redo,
      "Mod-y": redo,
      ...formatting,
    })),
    keymap({ ...baseKeymap, Backspace: chainCommands(baseKeymap.Backspace) }),
  ];
}
