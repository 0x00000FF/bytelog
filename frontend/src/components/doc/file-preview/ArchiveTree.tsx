"use client";

import { useMemo, useState } from "react";
import { useI18n } from "@/i18n/client";
import type { ArchiveListing } from "@/lib/doc/schema";
import { formatBytes } from "@/lib/format";
import { Icon, faChevronRight, faFile, faFolder } from "../../icons";

interface TreeNode {
  name: string;
  path: string;
  dir: boolean;
  /** Files: their size; folders: the sum of everything under them. */
  size: number;
  children: TreeNode[];
}

/** Paths ("a/b/c.txt", "a/b/") as a tree; folders that only appear in paths are made up. */
export function buildTree(entries: ArchiveListing["entries"]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", dir: true, size: 0, children: [] };
  const dirs = new Map<string, TreeNode>([["", root]]);
  const dirFor = (path: string): TreeNode => {
    const found = dirs.get(path);
    if (found) return found;
    const cut = path.lastIndexOf("/");
    const parent = dirFor(cut < 0 ? "" : path.slice(0, cut));
    const node: TreeNode = { name: path.slice(cut + 1), path, dir: true, size: 0, children: [] };
    parent.children.push(node);
    dirs.set(path, node);
    return node;
  };
  for (const e of entries) {
    const parts = e.path.split("/").filter((p) => p && p !== ".");
    if (parts.length === 0) continue;
    const path = parts.join("/");
    if (e.dir) { dirFor(path); continue; }
    const parent = dirFor(parts.slice(0, -1).join("/"));
    parent.children.push({ name: parts[parts.length - 1], path, dir: false, size: e.size, children: [] });
  }
  const finish = (n: TreeNode): number => {
    if (!n.dir) return n.size;
    n.children.sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : a.name.localeCompare(b.name)));
    n.size = n.children.reduce((s, c) => s + finish(c), 0);
    return n.size;
  };
  finish(root);
  return root.children;
}

export function ArchiveTree({ archive }: { archive: ArchiveListing }) {
  const { m, plur } = useI18n();
  const tree = useMemo(() => buildTree(archive.entries), [archive.entries]);
  // Top-level folders start open; a closed folder's contents are rendered once it is opened.
  const [seen, setSeen] = useState<Set<string>>(() => new Set(tree.filter((n) => n.dir).map((n) => n.path)));
  const opened = (path: string) => setSeen((s) => (s.has(path) ? s : new Set(s).add(path)));

  const render = (nodes: TreeNode[], depth: number) => (
    <ul className="doc-archive-tree">
      {nodes.map((n) => n.dir ? (
        <li key={n.path} className="doc-archive-dir">
          <details open={depth === 0} onToggle={(e) => { if (e.currentTarget.open) opened(n.path); }}>
            <summary>
              <Icon icon={faChevronRight} className="doc-archive-chevron" />
              <Icon icon={faFolder} className="doc-archive-icon" />
              <span className="doc-archive-name">{n.name}</span>
              <span className="doc-archive-size">{formatBytes(n.size)}</span>
            </summary>
            {seen.has(n.path) && n.children.length > 0 && render(n.children, depth + 1)}
          </details>
        </li>
      ) : (
        <li key={n.path} className="doc-archive-file">
          <Icon icon={faFile} className="doc-archive-icon" />
          <span className="doc-archive-name">{n.name}</span>
          <span className="doc-archive-size">{formatBytes(n.size)}</span>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="doc-archive">
      {render(tree, 0)}
      <div className="doc-archive-total">
        <span>{archive.format}</span>
        <span>{plur(m.fileCard.entries, archive.totalEntries)}</span>
        <span>{formatBytes(archive.totalSize)}</span>
      </div>
      {archive.truncated && <p className="doc-archive-truncated">{plur(m.fileCard.truncated, archive.entries.length)}</p>}
    </div>
  );
}
