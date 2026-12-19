"use client";

import { useState } from "react";
import { niceTicks } from "./LineChart";
import { useI18n } from "@/i18n/client";
import { useWidth } from "./useWidth";
import "./charts.css";

const H = 200, PAD = { top: 12, right: 8, bottom: 26, left: 44 };

/**
 * One series of columns: <= 24px thick with air between, 4px rounded data end, square at the
 * baseline, per-bar tooltip, no legend (the title says what is plotted), and a table view.
 */
export function BarChart({ title, labels, values, color = "var(--series-1)", valueName }: {
  title: string; labels: string[]; values: number[]; color?: string; valueName?: string;
}) {
  const { m, num } = useI18n();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const [plotRef, W] = useWidth<HTMLDivElement>();
  const name = valueName ?? m.charts.views;
  const ticks = niceTicks(Math.max(0, ...values));
  const top = ticks[ticks.length - 1] || 1;
  const slot = (W - PAD.left - PAD.right) / values.length;
  const bar = Math.min(24, slot * 0.6);
  const y = (v: number) => PAD.top + (1 - v / top) * (H - PAD.top - PAD.bottom);
  const base = H - PAD.bottom;

  /** A column whose top corners are rounded (4px) and whose baseline is square. */
  const path = (i: number, v: number) => {
    const x0 = PAD.left + i * slot + (slot - bar) / 2, x1 = x0 + bar, yt = y(v);
    const r = Math.min(4, bar / 2, base - yt);
    return `M${x0},${base} L${x0},${yt + r} Q${x0},${yt} ${x0 + r},${yt} L${x1 - r},${yt} Q${x1},${yt} ${x1},${yt + r} L${x1},${base} Z`;
  };

  return (
    <figure className="viz-root viz-card">
      <div className="viz-head">
        <figcaption className="viz-title">{title}</figcaption>
        <button type="button" className="viz-toggle" onClick={() => setTable((t) => !t)}>{table ? m.charts.chart : m.charts.table}</button>
      </div>
      {table ? (
        <div className="viz-table-wrap">
          <table className="viz-table">
            <thead><tr><th>{m.charts.bucket}</th><th>{name}</th></tr></thead>
            <tbody>{labels.map((l, i) => <tr key={l}><td>{l}</td><td>{num(values[i])}</td></tr>)}</tbody>
          </table>
        </div>
      ) : (
        <div className="viz-plot" ref={plotRef}>
          <svg className="viz-svg" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke="var(--viz-grid)" strokeWidth={1} />
                <text x={PAD.left - 8} y={y(t)} textAnchor="end" dominantBaseline="middle">{num(t)}</text>
              </g>
            ))}
            {values.map((v, i) => (
              <g key={labels[i]} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
                {/* hit target: the whole slot, taller than the mark */}
                <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={base - PAD.top} fill="transparent" />
                {v > 0 && <path d={path(i, v)} fill={color} opacity={hover === null || hover === i ? 1 : 0.55} />}
                {(i % Math.ceil(values.length / Math.max(2, Math.floor(W / 48))) === 0) && <text x={PAD.left + i * slot + slot / 2} y={H - 8} textAnchor="middle">{labels[i]}</text>}
              </g>
            ))}
          </svg>
          {hover !== null && (
            <div className="viz-tooltip" style={{ left: PAD.left + hover * slot + slot / 2, top: y(values[hover]) }}>
              {labels[hover]} · {name} <b>{num(values[hover])}</b>
            </div>
          )}
        </div>
      )}
    </figure>
  );
}

/** Ranked list with inline bars (top entries, referrers): label, bar, value - the numbers are always visible. */
export function RankList({ title, rows }: { title: string; rows: { label: React.ReactNode; key: string; value: number }[] }) {
  const { num } = useI18n();
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <figure className="viz-root viz-card">
      <figcaption className="viz-title">{title}</figcaption>
      {rows.length === 0 ? <p className="muted" style={{ margin: "0.75rem 0 0" }}>—</p> : (
        <ol className="rank-list">
          {rows.map((r) => (
            <li key={r.key}>
              <span className="rank-label">{r.label}</span>
              <span className="rank-bar"><span style={{ width: `${(r.value / max) * 100}%` }} /></span>
              <span className="rank-value">{num(r.value)}</span>
            </li>
          ))}
        </ol>
      )}
    </figure>
  );
}
