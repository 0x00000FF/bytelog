"use client";

import { useMemo, useState } from "react";
import { useI18n } from "@/i18n/client";
import { useWidth } from "./useWidth";
import "./charts.css";

export interface LineSeries {
  name: string;
  color: string;
  values: number[];
}

const H = 240, PAD = { top: 12, right: 16, bottom: 28, left: 44 };

/** "Nice" upper bound and ~4 ticks for a count axis starting at 0. */
export function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw)!;
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
}

/**
 * Lines on one count axis (never two). 2px lines, 8px end markers with a surface ring,
 * crosshair + tooltip on hover, legend for 2+ series, and a table view of the same data.
 */
/** Labels arrive formatted: this component is rendered from server components, which cannot pass functions. */
export function LineChart({ title, labels, series }: {
  title: string;
  labels: string[];
  series: LineSeries[];
}) {
  const { m, num } = useI18n();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const [plotRef, W] = useWidth<HTMLDivElement>();

  const ticks = useMemo(() => niceTicks(Math.max(0, ...series.flatMap((s) => s.values))), [series]);
  const top = ticks[ticks.length - 1] || 1;
  const n = labels.length;
  const x = (i: number) => PAD.left + (n <= 1 ? 0 : (i / (n - 1)) * (W - PAD.left - PAD.right));
  const y = (v: number) => PAD.top + (1 - v / top) * (H - PAD.top - PAD.bottom);
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - PAD.left) / 56))));

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * (W - PAD.left - PAD.right);
    setHover(Math.max(0, Math.min(n - 1, Math.round((px / (W - PAD.left - PAD.right)) * (n - 1)))));
  };

  return (
    <figure className="viz-root viz-card">
      <div className="viz-head">
        <figcaption className="viz-title">{title}</figcaption>
        <div className="viz-legend">
          {series.length > 1 && series.map((s) => (
            <span key={s.name}><span className="key" style={{ background: s.color }} />{s.name}</span>
          ))}
          <button type="button" className="viz-toggle" onClick={() => setTable((t) => !t)}>{table ? m.charts.chart : m.charts.table}</button>
        </div>
      </div>

      {table ? (
        <div className="viz-table-wrap">
          <table className="viz-table">
            <thead><tr><th>{m.charts.date}</th>{series.map((s) => <th key={s.name}>{s.name}</th>)}</tr></thead>
            <tbody>
              {labels.map((l, i) => (
                <tr key={l}><td>{l}</td>{series.map((s) => <td key={s.name}>{num(s.values[i])}</td>)}</tr>
              ))}
            </tbody>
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
            {labels.map((l, i) => (i % every === 0 || i === n - 1) && (
              <text key={l} x={x(i)} y={H - 8} textAnchor="middle">{l}</text>
            ))}
            {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={H - PAD.bottom} stroke="var(--viz-text-2)" strokeWidth={1} />}
            {series.map((s) => (
              <g key={s.name}>
                <polyline fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"
                  points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
                <circle cx={x(n - 1)} cy={y(s.values[n - 1] ?? 0)} r={4} fill={s.color} stroke="var(--viz-surface)" strokeWidth={2} />
                {hover !== null && (
                  <circle cx={x(hover)} cy={y(s.values[hover])} r={4} fill={s.color} stroke="var(--viz-surface)" strokeWidth={2} />
                )}
              </g>
            ))}
            <rect x={PAD.left} y={0} width={W - PAD.left - PAD.right} height={H - PAD.bottom} fill="transparent"
              onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
          </svg>
          {hover !== null && (
            <div className="viz-tooltip" style={{
              left: x(hover),
              top: Math.min(...series.map((s) => y(s.values[hover]))),
            }}>
              <div>{labels[hover]}</div>
              {series.map((s) => (
                <div key={s.name}><span className="key" style={{ background: s.color }} />{s.name} <b>{num(s.values[hover])}</b></div>
              ))}
            </div>
          )}
        </div>
      )}
    </figure>
  );
}
