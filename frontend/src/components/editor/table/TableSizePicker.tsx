"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import "@/styles/editor.css";
import "@/styles/editor-table.css";

const MAX = 10;

/**
 * Picks a new table's size on a grid (up to 10 × 10): hover or arrows to size it, click or Enter
 * to insert. Escape or a click outside closes it.
 */
export function TableSizePicker({ anchor, onPick, onClose }: {
  anchor: { left: number; top: number };
  onPick: (rows: number, cols: number) => void;
  onClose: () => void;
}) {
  const { m, fmt } = useI18n();
  const t = m.editorTable;
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<[number, number]>([3, 3]);

  useEffect(() => {
    root.current?.focus();
    const away = (e: PointerEvent) => { if (root.current && !root.current.contains(e.target as Node)) onClose(); };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [onClose]);

  const [rows, cols] = size;
  return (
    <div ref={root} className="ed-popover ed-keep-focus ed-table-size" role="dialog" aria-label={t.size} tabIndex={-1}
      style={{ left: anchor.left, top: anchor.top }}
      onKeyDown={(e) => {
        const move: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
        if (e.key in move) {
          e.preventDefault();
          const [dr, dc] = move[e.key];
          setSize([Math.min(MAX, Math.max(1, rows + dr)), Math.min(MAX, Math.max(1, cols + dc))]);
        } else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(rows, cols); }
        else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
      }}>
      <div className="ed-table-size-grid" role="grid" aria-label={t.size}>
        {Array.from({ length: MAX }, (_, r) => (
          <div key={r} className="ed-table-size-row" role="row">
            {Array.from({ length: MAX }, (_, c) => {
              const label = fmt(t.sizeLabel, { rows: r + 1, cols: c + 1 });
              return (
                <button key={c} type="button" role="gridcell" tabIndex={-1} aria-label={label} data-size={`${r + 1}x${c + 1}`}
                  className={`ed-table-size-cell${r < rows && c < cols ? " on" : ""}`}
                  onPointerEnter={() => setSize([r + 1, c + 1])} onFocus={() => setSize([r + 1, c + 1])}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onPick(r + 1, c + 1)} />
              );
            })}
          </div>
        ))}
      </div>
      <div className="ed-table-size-label" aria-live="polite">{fmt(t.sizeLabel, { rows, cols })}</div>
    </div>
  );
}
