"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Citation } from "@/components/Citation";
import { ProtectedContent, UnlockProvider } from "@/components/Protected";
import { VISIBILITY } from "@/components/VisibilityBadge";
import { Icon, faCircleExclamation, faRotateLeft } from "@/components/icons";
import { ApiError, api } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { diffLines } from "@/lib/line-diff";
import type { Revision, RevisionSummary } from "@/lib/types";

export function History({ entryId, title, revisions }: { entryId: string; title: string; revisions: RevisionSummary[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState(revisions[0]?.revision ?? 1);
  const [pair, setPair] = useState<{ rev: Revision; prev: Revision | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const load = (n: number) => api<Revision>(`/api/entries/${entryId}/revisions/${n}`);
    const prevNo = revisions.find((r) => r.revision < selected)?.revision;
    Promise.all([load(selected), prevNo ? load(prevNo) : Promise.resolve(null)])
      .then(([rev, prev]) => { if (live) { setPair({ rev, prev }); setError(null); } })
      .catch(() => { if (live) setError("불러오지 못했습니다."); });
    return () => { live = false; };
  }, [entryId, selected, revisions]);

  const restore = async () => {
    if (!pair || !confirm(`리비전 ${pair.rev.revision}(으)로 되돌릴까요?`)) return;
    setBusy(true);
    try {
      await api(`/api/entries/${entryId}/revisions/${pair.rev.revision}/restore`, { method: "POST" });
      router.push(`/e/${entryId}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "되돌리지 못했습니다.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="history">
      <p><Link href={`/e/${entryId}`}>{title || entryId}</Link></p>
      <div className="history-layout">
        <ol className="revision-list">
          {revisions.map((r) => (
            <li key={r.revision}>
              <button type="button" className={r.revision === selected ? "selected" : ""} onClick={() => setSelected(r.revision)}>
                <span className="rev-no">r{r.revision}</span>
                <time dateTime={r.createdAt}>{formatDateTime(r.createdAt)}</time>
                {r.current && <span className="badge">현재</span>}
              </button>
            </li>
          ))}
        </ol>

        <section className="revision-view">
          {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
          {pair && pair.rev.revision === selected && (
            <>
              <div className="revision-head">
                <span>r{pair.rev.revision} · {pair.rev.editor} · {formatDateTime(pair.rev.createdAt)}</span>
                {!pair.rev.current && (
                  <button type="button" onClick={restore} disabled={busy}><Icon icon={faRotateLeft} /> 이 버전으로 되돌리기</button>
                )}
              </div>
              <FieldChanges rev={pair.rev} prev={pair.prev} />
              {pair.rev.protection ? (
                <UnlockProvider>
                  <ProtectedContent protection={pair.rev.protection}>
                    {(p) => <pre className="diff plain">{p.body}</pre>}
                  </ProtectedContent>
                </UnlockProvider>
              ) : (
                <BodyDiff before={pair.prev?.protection ? null : pair.prev?.body ?? null} after={pair.rev.body} />
              )}
              {pair.rev.references.length > 0 && (
                <ol className="history-refs">{pair.rev.references.map((r, i) => <li key={i}><Citation {...r} /></li>)}</ol>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

function FieldChanges({ rev, prev }: { rev: Revision; prev: Revision | null }) {
  const rows: [string, string, string][] = [];
  const add = (label: string, a: string, b: string) => { if (!prev || a !== b) rows.push([label, a, b]); };
  add("제목", prev?.title ?? "", rev.title ?? "");
  add("공개 범위", prev ? VISIBILITY[prev.visibility].label : "", VISIBILITY[rev.visibility].label);
  add("카테고리", prev?.category ?? "", rev.category ?? "");
  add("태그", prev?.tags.join(", ") ?? "", rev.tags.join(", "));
  add("첨부", prev?.files.map((f) => f.name).join(", ") ?? "", rev.files.map((f) => f.name).join(", "));
  if (rows.length === 0) return null;
  return (
    <table className="field-changes">
      <tbody>
        {rows.map(([label, a, b]) => (
          <tr key={label}>
            <th>{label}</th>
            <td>{prev && a !== b ? <><del>{a || "—"}</del> → <ins>{b || "—"}</ins></> : b || "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function BodyDiff({ before, after }: { before: string | null; after: string }) {
  if (before === null) return <pre className="diff plain">{after}</pre>;
  const lines = diffLines(before, after);
  return (
    <pre className="diff">
      {lines.map((l, i) => (
        <div key={i} className={`diff-${l.kind}`}>
          <span className="diff-mark">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>{l.text || " "}
        </div>
      ))}
    </pre>
  );
}
