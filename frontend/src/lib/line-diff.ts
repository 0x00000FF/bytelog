export type DiffLine = { kind: "same" | "add" | "del"; text: string };

const MAX_CELLS = 1_000_000;

/** Line diff for display: common prefix/suffix trimmed, LCS in the middle (replace-all when huge). */
export function diffLines(a: string, b: string): DiffLine[] {
  const x = a.split("\n");
  const y = b.split("\n");
  let p = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let s = 0;
  while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;

  const out: DiffLine[] = x.slice(0, p).map((text) => ({ kind: "same", text }));
  const xm = x.slice(p, x.length - s);
  const ym = y.slice(p, y.length - s);

  if (xm.length * ym.length > MAX_CELLS) {
    out.push(...xm.map((text) => ({ kind: "del" as const, text })), ...ym.map((text) => ({ kind: "add" as const, text })));
  } else {
    const n = xm.length, m = ym.length;
    const lcs = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        lcs[i][j] = xm[i] === ym[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && xm[i] === ym[j]) { out.push({ kind: "same", text: xm[i] }); i++; j++; }
      else if (j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j])) { out.push({ kind: "add", text: ym[j] }); j++; }
      else { out.push({ kind: "del", text: xm[i] }); i++; }
    }
  }
  out.push(...x.slice(x.length - s).map((text) => ({ kind: "same" as const, text })));
  return out;
}
