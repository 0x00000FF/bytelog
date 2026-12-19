import type { Category, CategoryRef } from "./types";

/** Levels a category tree may have; a top-level category is level 1. Matches the API. */
export const MAX_CATEGORY_DEPTH = 3;

/**
 * Rebuilds the API's list shape from parent links and sibling positions: each category right
 * before its children, depth from the root (1), dense positions and post totals that include
 * descendants. Unknown parents are treated as top level.
 */
export function normalizeTree(list: readonly Category[]): Category[] {
  const ids = new Set(list.map((c) => c.id));
  const byParent = new Map<number | null, Category[]>();
  for (const c of list) {
    const p = c.parentId !== null && ids.has(c.parentId) ? c.parentId : null;
    byParent.set(p, [...(byParent.get(p) ?? []), c]);
  }
  const out: Category[] = [];
  const walk = (parentId: number | null, depth: number) => {
    const kids = (byParent.get(parentId) ?? []).slice().sort((a, b) => a.position - b.position || (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id - b.id));
    kids.forEach((c, i) => {
      out.push({ ...c, parentId, position: i, depth, totalPostCount: c.postCount });
      walk(c.id, depth + 1);
    });
  };
  walk(null, 1);
  const byId = new Map(out.map((c) => [c.id, c]));
  for (let i = out.length - 1; i >= 0; i--) {
    const parent = out[i].parentId === null ? undefined : byId.get(out[i].parentId!);
    if (parent) parent.totalPostCount += out[i].totalPostCount;
  }
  return out;
}

/** The ids of a category and everything under it. */
export function subtreeIds(list: readonly Category[], id: number): Set<number> {
  const set = new Set([id]);
  for (const c of normalizeTree(list)) if (c.parentId !== null && set.has(c.parentId)) set.add(c.id);
  return set;
}

/** Levels in the subtree under `id`, the category itself counted: 1 for a leaf. */
export function heightOf(list: readonly Category[], id: number): number {
  const sub = subtreeIds(list, id);
  const own = list.find((c) => c.id === id)?.depth ?? 1;
  return Math.max(...list.filter((c) => sub.has(c.id)).map((c) => c.depth)) - own + 1;
}

export type MoveCheck = "ok" | "cycle" | "too_deep";

/** Whether `id` may go under `parentId`, by the same rules the API applies. */
export function checkMove(list: readonly Category[], id: number, parentId: number | null): MoveCheck {
  if (parentId !== null && subtreeIds(list, id).has(parentId)) return "cycle";
  const parentDepth = parentId === null ? 0 : list.find((c) => c.id === parentId)?.depth ?? 0;
  return parentDepth + heightOf(list, id) > MAX_CATEGORY_DEPTH ? "too_deep" : "ok";
}

/** The list after moving `id` (with its subtree) under `parentId` at `index` among the new siblings. */
export function moveInTree(list: readonly Category[], id: number, parentId: number | null, index: number): Category[] {
  const moving = list.find((c) => c.id === id);
  if (!moving) return [...list];
  const siblings = list.filter((c) => c.parentId === parentId && c.id !== id).sort((a, b) => a.position - b.position);
  const at = Math.max(0, Math.min(index, siblings.length));
  siblings.splice(at, 0, moving);
  const place = new Map(siblings.map((c, i) => [c.id, i]));
  return normalizeTree(list.map((c) => (c.id === id
    ? { ...c, parentId, position: place.get(c.id)! }
    : place.has(c.id) ? { ...c, position: place.get(c.id)! } : c)));
}

/** Ancestors of a category, top level first (the category itself not included). */
export function ancestorsOf(list: readonly Category[], slug: string): Category[] {
  const byId = new Map(list.map((c) => [c.id, c]));
  const out: Category[] = [];
  let cur = list.find((c) => c.slug === slug);
  for (let guard = 0; cur && cur.parentId !== null && guard < list.length; guard++) {
    cur = byId.get(cur.parentId);
    if (cur) out.unshift(cur);
  }
  return out;
}

/** "Parent / Child / Grandchild". */
export const categoryPath = (list: readonly Category[], c: Category) =>
  [...ancestorsOf(list, c.slug), c].map((x) => x.name).join(" / ");

/** A category reference with its ancestors attached, for showing the full path. */
export function withPath(list: readonly Category[] | null, ref: CategoryRef | null): CategoryRef | null {
  if (!ref || !list) return ref;
  return { ...ref, ancestors: ancestorsOf(list, ref.slug).map(({ slug, name }) => ({ slug, name })) };
}
