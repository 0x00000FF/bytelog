/** Wraps every case-insensitive occurrence of the terms in <mark>. Text only; nothing is parsed as markup. */
export function Highlight({ text, terms }: { text: string; terms: string[] }) {
  const needles = terms.filter(Boolean).map((t) => t.toLowerCase());
  if (needles.length === 0 || !text) return <>{text}</>;
  const lower = text.toLowerCase();
  const parts: React.ReactNode[] = [];
  let i = 0;
  while (i < text.length) {
    let at = -1;
    let len = 0;
    for (const n of needles) {
      const p = lower.indexOf(n, i);
      if (p !== -1 && (at === -1 || p < at || (p === at && n.length > len))) { at = p; len = n.length; }
    }
    if (at === -1) { parts.push(text.slice(i)); break; }
    if (at > i) parts.push(text.slice(i, at));
    parts.push(<mark key={at}>{text.slice(at, at + len)}</mark>);
    i = at + len;
  }
  return <>{parts}</>;
}
