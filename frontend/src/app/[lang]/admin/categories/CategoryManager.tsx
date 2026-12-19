"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loading } from "@/components/Loading";
import { Select, type SelectOption } from "@/components/Select";
import {
  Icon, faBan, faCircleExclamation, faFloppyDisk, faGripVertical, faPlus, faTrash,
} from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { MAX_CATEGORY_DEPTH, checkMove, heightOf, moveInTree, subtreeIds } from "@/lib/categories";
import type { Category } from "@/lib/types";
import { useConfirm } from "@/components/ConfirmDialog";
import "@/styles/categories.css";

/** Pixels per level, in the rows and for the pointer's sideways offset. Matches --cat-indent. */
const INDENT = 24;
/** The pointer has to travel this far before a press on the handle becomes a drag. */
const DRAG_THRESHOLD = 4;
/** Distance from the viewport's edge where dragging starts scrolling. */
const SCROLL_EDGE = 56;
/** The ghost rides just below the pointer, so the drop line under the pointer stays in view. */
const GHOST_GAP = 14;

interface Drop {
  /** Gap among the other rows (0 = before the first). */
  gap: number;
  depth: number;
  parentId: number | null;
  index: number;
  allowed: boolean;
  /** Where the indicator line goes, relative to the list. */
  y: number;
  x: number;
}

interface PointerDrag {
  id: number;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  started: boolean;
  row: { left: number; top: number; width: number };
  drop: Drop | null;
}

interface KeyDrag {
  id: number;
  origin: { parentId: number | null; position: number };
  preview: Category[];
}

interface Edit { name: string; slug: string }

export function CategoryManager() {
  const { m, fmt, plur, num, errorText } = useI18n();
  const confirm = useConfirm();
  const t = m.admin.categories;
  const router = useRouter();
  const [cats, setCats] = useState<Category[] | null>(null);
  const [edits, setEdits] = useState<Record<number, Edit>>({});
  const [draft, setDraft] = useState<{ name: string; slug: string; parent: string }>({ name: "", slug: "", parent: "" });
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState<PointerDrag | null>(null);
  const [kb, setKb] = useState<KeyDrag | null>(null);
  const [said, setSaid] = useState("");

  const listRef = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<number, HTMLDivElement>());
  const handles = useRef(new Map<number, HTMLButtonElement>());
  const dragRef = useRef<PointerDrag | null>(null);
  const catsRef = useRef<Category[] | null>(null);
  const moveSeq = useRef(0);
  useLayoutEffect(() => { catsRef.current = cats; }, [cats]);

  useEffect(() => {
    api<Category[]>("/api/categories").then(setCats, () => setErrors([m.common.loadFailed]));
  }, [m]);

  const say = useCallback((text: string) => {
    // The same words twice in a row are still read out.
    setSaid((prev) => (prev === text ? `${text}\u00a0` : text));
  }, []);

  const placeOf = useCallback((list: Category[], id: number) => {
    const c = list.find((x) => x.id === id);
    if (!c) return "";
    const count = list.filter((x) => x.parentId === c.parentId).length;
    const parent = list.find((x) => x.id === c.parentId);
    return parent
      ? fmt(t.announce.placeIn, { parent: parent.name, n: c.position + 1, count })
      : fmt(t.announce.placeTop, { n: c.position + 1, count });
  }, [fmt, t]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErrors([]);
    try {
      await fn();
      setCats(await api<Category[]>("/api/categories"));
      router.refresh();
      return true;
    } catch (e) {
      setErrors(errorText(e, m.common.requestFailed));
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** Shows the move at once, then asks the API; a refusal puts the list back. */
  const commit = async (id: number, parentId: number | null, index: number) => {
    const before = catsRef.current;
    if (!before) return;
    const seq = ++moveSeq.current;
    const after = moveInTree(before, id, parentId, index);
    setCats(after);
    setErrors([]);
    const name = after.find((c) => c.id === id)?.name ?? "";
    say(fmt(t.announce.dropped, { name, place: placeOf(after, id) }));
    try {
      const tree = await api<Category[]>(`/api/admin/categories/${id}/move`, { method: "POST", json: { parentId, index } });
      if (seq === moveSeq.current) setCats(tree);
      router.refresh();
    } catch (e) {
      setErrors(errorText(e, m.common.requestFailed));
      if (seq === moveSeq.current) setCats(before);
      else api<Category[]>("/api/categories").then(setCats, () => {});
    }
  };

  // ---- pointer dragging ----------------------------------------------------------------------

  /** Where a drop at (x, y) would land: the gap between rows by height, the level by sideways offset. */
  const dropAt = useCallback((d: PointerDrag, x: number, y: number): Drop | null => {
    const list = catsRef.current;
    const box = listRef.current?.getBoundingClientRect();
    const self = list?.find((c) => c.id === d.id);
    if (!list || !box || !self) return null;
    const sub = subtreeIds(list, d.id);
    const others = list.filter((c) => c.id !== d.id);
    const rects = others.map((c) => rows.current.get(c.id)?.getBoundingClientRect());
    let gap = 0;
    rects.forEach((r) => { if (r && (r.top + r.bottom) / 2 < y) gap++; });
    const above = others[gap - 1];
    const below = others[gap];
    const before = others.slice(0, gap).filter((c) => !sub.has(c.id));
    const prev = before.at(-1);
    const next = others.slice(gap).find((c) => !sub.has(c.id));
    const minDepth = next ? next.depth : 1;
    const wanted = self.depth + Math.round((x - d.startX) / INDENT);
    let depth: number;
    let allowed = true;
    if (above && below && sub.has(above.id) && sub.has(below.id)) {
      // Between two of its own descendants.
      depth = Math.max(1, Math.min(wanted, above.depth + 1));
      allowed = false;
    } else if (above && sub.has(above.id)) {
      // Right after its own subtree: going deeper would nest it under one of its descendants.
      depth = Math.max(minDepth, Math.min(wanted, above.depth + 1));
      if (depth > self.depth) allowed = false;
    } else {
      depth = Math.max(minDepth, Math.min(wanted, prev ? prev.depth + 1 : 1));
    }
    if (depth + heightOf(list, d.id) - 1 > MAX_CATEGORY_DEPTH) allowed = false;
    let parentId: number | null = null;
    if (depth > 1) parentId = before.findLast((c) => c.depth === depth - 1)?.id ?? null;
    if (depth > 1 && parentId === null) allowed = false;
    const index = before.filter((c) => c.parentId === parentId).length;

    // Its own place is drawn above the row being dragged, which stays where it was.
    const own = rows.current.get(d.id)?.getBoundingClientRect();
    const lineAt = gap === list.indexOf(self) ? own?.top : gap < rects.length ? rects[gap]?.top : rects.at(-1)?.bottom ?? own?.bottom;
    const handle = handles.current.get(d.id)?.getBoundingClientRect();
    const base = (handle?.right ?? box.left) - box.left + 4;
    return { gap, depth, parentId, index, allowed, y: (lineAt ?? box.top) - box.top, x: base + (depth - 1) * INDENT };
  }, []);

  const update = useCallback((patch: Partial<PointerDrag>) => {
    const cur = dragRef.current;
    if (!cur) return;
    const next = { ...cur, ...patch };
    if (!next.started && Math.hypot(next.x - next.startX, next.y - next.startY) >= DRAG_THRESHOLD) next.started = true;
    if (next.started) next.drop = dropAt(next, next.x, next.y);
    dragRef.current = next;
    setDrag(next);
  }, [dropAt]);

  const endDrag = (cancelled: boolean) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (!d) return;
    try { handles.current.get(d.id)?.releasePointerCapture(d.pointerId); } catch { /* already released */ }
    if (!d.started) return;
    const list = catsRef.current ?? [];
    const self = list.find((c) => c.id === d.id);
    const name = self?.name ?? "";
    if (cancelled || !d.drop) { say(fmt(t.announce.cancelled, { name })); return; }
    if (!d.drop.allowed) { say(t.announce.notAllowed); return; }
    if (self && self.parentId === d.drop.parentId && self.position === d.drop.index) return;
    void commit(d.id, d.drop.parentId, d.drop.index);
  };
  /** The window listeners below call the current render's functions. */
  const latest = useRef({ endDrag, update });
  useLayoutEffect(() => { latest.current = { endDrag, update }; });

  // Escape cancels; near the top or bottom of the window the page scrolls along.
  const dragging = drag?.started ?? false;
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); latest.current.endDrag(true); } };
    let frame = 0;
    const tick = () => {
      const d = dragRef.current;
      if (d) {
        const step = d.y < SCROLL_EDGE ? -(SCROLL_EDGE - d.y) / 3 : d.y > window.innerHeight - SCROLL_EDGE ? (d.y - window.innerHeight + SCROLL_EDGE) / 3 : 0;
        if (step !== 0) {
          window.scrollBy(0, step);
          latest.current.update({});
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    window.addEventListener("keydown", onKey);
    document.body.classList.add("cat-dragging");
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKey);
      document.body.classList.remove("cat-dragging");
    };
  }, [dragging]);

  const onPointerDown = (c: Category) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || kb || dragRef.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const r = rows.current.get(c.id)?.getBoundingClientRect();
    const d: PointerDrag = {
      id: c.id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, started: false,
      row: { left: r?.left ?? 0, top: r?.top ?? 0, width: r?.width ?? 0 }, drop: null,
    };
    dragRef.current = d;
    setDrag(d);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (dragRef.current?.pointerId === e.pointerId) update({ x: e.clientX, y: e.clientY });
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (dragRef.current?.pointerId !== e.pointerId) return;
    update({ x: e.clientX, y: e.clientY });
    endDrag(false);
  };
  const onPointerCancel = (e: React.PointerEvent) => {
    if (dragRef.current?.pointerId === e.pointerId) endDrag(true);
  };

  // ---- keyboard moving -----------------------------------------------------------------------

  const kbId = kb?.id;
  const kbPreview = kb?.preview;
  useLayoutEffect(() => {
    if (kbId !== undefined) handles.current.get(kbId)?.focus();
  }, [kbId, kbPreview]);

  const onHandleKey = (c: Category) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const list = cats ?? [];
    if (!kb || kb.id !== c.id) {
      if ((e.key === " " || e.key === "Enter") && !kb && !dragRef.current) {
        e.preventDefault();
        setKb({ id: c.id, origin: { parentId: c.parentId, position: c.position }, preview: list });
        say(fmt(t.announce.picked, { name: c.name, place: placeOf(list, c.id) }));
      }
      return;
    }
    const p = kb.preview;
    const self = p.find((x) => x.id === c.id)!;
    const siblings = p.filter((x) => x.parentId === self.parentId);
    const parent = p.find((x) => x.id === self.parentId);
    let target: { parentId: number | null; index: number } | null | undefined;
    switch (e.key) {
      case "ArrowUp":
        target = self.position > 0 ? { parentId: self.parentId, index: self.position - 1 }
          : parent ? { parentId: parent.parentId, index: parent.position } : null;
        break;
      case "ArrowDown":
        target = self.position < siblings.length - 1 ? { parentId: self.parentId, index: self.position + 1 }
          : parent ? { parentId: parent.parentId, index: parent.position + 1 } : null;
        break;
      case "ArrowRight": {
        const prevSibling = siblings.find((x) => x.position === self.position - 1);
        target = prevSibling && checkMove(p, self.id, prevSibling.id) === "ok"
          ? { parentId: prevSibling.id, index: p.filter((x) => x.parentId === prevSibling.id).length } : null;
        break;
      }
      case "ArrowLeft":
        target = parent ? { parentId: parent.parentId, index: parent.position + 1 } : null;
        break;
      case " ":
      case "Enter": {
        e.preventDefault();
        setKb(null);
        if (self.parentId !== kb.origin.parentId || self.position !== kb.origin.position) void commit(self.id, self.parentId, self.position);
        else say(fmt(t.announce.dropped, { name: self.name, place: placeOf(p, self.id) }));
        return;
      }
      case "Escape":
        e.preventDefault();
        setKb(null);
        say(fmt(t.announce.cancelled, { name: self.name }));
        return;
      case "Tab":
        setKb(null);
        say(fmt(t.announce.cancelled, { name: self.name }));
        return;
      default:
        return;
    }
    e.preventDefault();
    if (!target) { say(t.announce.notAllowed); return; }
    const moved = moveInTree(p, self.id, target.parentId, target.index);
    setKb({ ...kb, preview: moved });
    say(placeOf(moved, self.id));
  };

  const onHandleBlur = (c: Category) => () => {
    // Rows move in the DOM while they are moved; only a real loss of focus ends the move.
    setTimeout(() => {
      setKb((cur) => (cur && cur.id === c.id && document.activeElement !== handles.current.get(c.id) ? null : cur));
    }, 0);
  };

  // ---- rendering -----------------------------------------------------------------------------

  const shown = kb?.preview ?? cats;
  const dragSub = drag?.started && cats ? subtreeIds(cats, drag.id) : null;
  const editOf = (c: Category): Edit => edits[c.id] ?? { name: c.name, slug: c.slug };
  const setEdit = (c: Category, patch: Partial<Edit>) => setEdits((all) => ({ ...all, [c.id]: { ...editOf(c), ...patch } }));
  const dragged = drag?.started ? cats?.find((c) => c.id === drag.id) : undefined;
  const draggedKids = dragSub ? dragSub.size - 1 : 0;

  const remove = async (c: Category) => {
    const list = cats ?? [];
    const children = list.filter((x) => x.parentId === c.id).length;
    const message = [
      fmt(t.confirmDelete, { name: c.name }),
      ...(children > 0 ? [plur(t.deleteChildren, children)] : []),
      ...(c.postCount > 0 ? [plur(t.deletePosts, c.postCount)] : []),
    ].join(" ");
    if (!(await confirm({ message, confirmLabel: m.common.delete, danger: true }))) return;
    await run(() => api(`/api/categories/${encodeURIComponent(c.slug)}`, { method: "DELETE" }));
  };

  const parentOptions: SelectOption<string>[] = [
    { value: "", label: t.topLevel },
    ...(cats ?? []).filter((c) => c.depth < MAX_CATEGORY_DEPTH).map((c) => ({
      value: String(c.id),
      text: c.name,
      label: <span className="category-option" style={{ "--depth": c.depth } as React.CSSProperties}>{c.name}</span>,
    })),
  ];

  return (
    <div className="category-manager">
      <div className={`cat-tree${drag?.started ? " is-dragging" : ""}`} ref={listRef}>
        <div className="cat-head" aria-hidden="true">
          <span />
          <span>{t.name}</span>
          <span>{t.slug}</span>
          <span className="num">{t.posts}</span>
          <span />
        </div>
        {shown === null && <div className="cat-loading"><Loading /></div>}
        {(shown ?? []).map((c) => {
          const e = editOf(c);
          const classes = ["cat-row"];
          if (dragSub?.has(c.id)) classes.push("drag-source");
          if (kb?.id === c.id) classes.push("lifted");
          return (
            <div
              key={c.id}
              className={classes.join(" ")}
              data-id={c.id}
              data-depth={c.depth}
              style={{ "--depth": c.depth } as React.CSSProperties}
              ref={(el) => { if (el) rows.current.set(c.id, el); else rows.current.delete(c.id); }}
            >
              <button
                type="button"
                className="cat-handle"
                aria-label={fmt(t.moveOf, { name: c.name })}
                aria-pressed={kb?.id === c.id}
                ref={(el) => { if (el) handles.current.set(c.id, el); else handles.current.delete(c.id); }}
                onPointerDown={onPointerDown(c)}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerCancel}
                onKeyDown={onHandleKey(c)}
                onBlur={onHandleBlur(c)}
              >
                <Icon icon={faGripVertical} />
              </button>
              <div className="cat-name">
                {Array.from({ length: c.depth - 1 }, (_, i) => <span key={i} className="cat-guide" aria-hidden="true" />)}
                <input value={e.name} onChange={(ev) => setEdit(c, { name: ev.target.value })} aria-label={t.name} />
              </div>
              <div className="cat-slug">
                <input value={e.slug} onChange={(ev) => setEdit(c, { slug: ev.target.value })} aria-label={t.slug} />
              </div>
              <div className="num">{num(c.postCount)}</div>
              <div className="row-actions">
                <button type="button" className="icon-button save" disabled={busy} aria-label={fmt(m.admin.saveOf, { name: c.name })}
                  onClick={async () => {
                    if (await run(() => api(`/api/categories/${encodeURIComponent(c.slug)}`, { method: "PUT", json: { name: e.name, slug: e.slug } })))
                      setEdits((all) => { const rest = { ...all }; delete rest[c.id]; return rest; });
                  }}>
                  <Icon icon={faFloppyDisk} />
                </button>
                <button type="button" className="icon-button" disabled={busy} aria-label={fmt(m.admin.deleteOf, { name: c.name })}
                  onClick={() => void remove(c)}>
                  <Icon icon={faTrash} />
                </button>
              </div>
            </div>
          );
        })}
        {drag?.started && drag.drop && (
          <div
            className={`cat-drop-line${drag.drop.allowed ? "" : " refused"}`}
            style={{ top: drag.drop.y, left: drag.drop.x }}
            aria-hidden="true"
          >
            {!drag.drop.allowed && <Icon icon={faBan} className="cat-drop-ban" />}
          </div>
        )}
      </div>

      {drag?.started && dragged && (
        <div
          className={`cat-ghost${drag.drop && !drag.drop.allowed ? " refused" : ""}`}
          style={{ left: drag.row.left + drag.x - drag.startX, top: drag.y + GHOST_GAP, width: Math.min(drag.row.width, 420) }}
          aria-hidden="true"
        >
          <Icon icon={faGripVertical} className="cat-ghost-grip" />
          <span className="cat-ghost-name">{dragged.name}</span>
          {draggedKids > 0 && <span className="count">+{num(draggedKids)}</span>}
        </div>
      )}

      <div className="sr-only" role="status" aria-live="assertive">{said}</div>

      <form method="post" noValidate
        className="row new-category"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await run(() => api("/api/categories", {
            method: "POST",
            json: { name: draft.name, ...(draft.slug.trim() ? { slug: draft.slug } : {}), ...(draft.parent ? { parentId: Number(draft.parent) } : {}) },
          }));
          if (ok) setDraft({ name: "", slug: "", parent: draft.parent });
        }}
      >
        <input placeholder={t.newName} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        <input placeholder={t.slugOptional} value={draft.slug} onChange={(e) => setDraft({ ...draft, slug: e.target.value })} />
        <Select className="category-parent-select" label={t.parent} value={draft.parent}
          onChange={(v) => setDraft({ ...draft, parent: v })} options={parentOptions} />
        <button type="submit" disabled={busy}><Icon icon={faPlus} /> {m.common.add}</button>
      </form>

      {errors.length > 0 && (
        <ul className="error">{errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}</ul>
      )}
    </div>
  );
}
