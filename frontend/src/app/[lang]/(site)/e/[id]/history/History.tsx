"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Citation } from "@/components/Citation";
import { ProtectedContent, UnlockProvider } from "@/components/Protected";
import { Icon, faCircleExclamation, faRotateLeft } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { diffLines } from "@/lib/line-diff";
import type { Revision, RevisionSummary } from "@/lib/types";
import { parseDoc } from "@/lib/doc/parse";
import { docText } from "@/lib/doc/schema";

/** What a revision says, as text: a document's text (docText), a plain body as it is. */
function textOf(rev: Pick<Revision, "body" | "format">): string {
  if (rev.format !== "doc") return rev.body;
  const doc = parseDoc(rev.body);
  return doc ? docText(doc) : rev.body;
}

/** A protected revision's decrypted body as text. */
function payloadText(p: { body: string; format?: string }): string {
  return textOf({ body: p.body, format: p.format === "doc" ? "doc" : "text" });
}
import { useConfirm } from "@/components/ConfirmDialog";

export function History({ entryId, title, revisions }: { entryId: string; title: string; revisions: RevisionSummary[] }) {
  const router = useRouter();
  const { m, fmt, dateTime, errorText } = useI18n();
  const confirm = useConfirm();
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
      .catch(() => { if (live) setError(m.common.loadFailed); });
    return () => { live = false; };
  }, [entryId, selected, revisions, m]);

  const restore = async () => {
    if (!pair) return;
    if (!(await confirm({ message: fmt(m.pages.history.restoreConfirm, { n: pair.rev.revision }), confirmLabel: m.pages.history.restore }))) return;
    setBusy(true);
    try {
      await api(`/api/entries/${entryId}/revisions/${pair.rev.revision}/restore`, { method: "POST" });
      router.push(`/e/${entryId}`);
      router.refresh();
    } catch (e) {
      setError(errorText(e, m.pages.history.restoreFailed).join(" "));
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
                <time dateTime={r.createdAt}>{dateTime(r.createdAt)}</time>
                {r.current && <span className="badge">{m.pages.history.current}</span>}
              </button>
            </li>
          ))}
        </ol>

        <section className="revision-view">
          {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
          {pair && pair.rev.revision === selected && (
            <>
              <div className="revision-head">
                <span>r{pair.rev.revision} · {pair.rev.editor} · {dateTime(pair.rev.createdAt)}</span>
                {!pair.rev.current && (
                  <button type="button" onClick={restore} disabled={busy}><Icon icon={faRotateLeft} /> {m.pages.history.restore}</button>
                )}
              </div>
              <FieldChanges rev={pair.rev} prev={pair.prev} />
              {pair.rev.protection ? (
                <UnlockProvider>
                  <ProtectedContent protection={pair.rev.protection}>
                    {(p) => <pre className="diff plain">{payloadText(p)}</pre>}
                  </ProtectedContent>
                </UnlockProvider>
              ) : (
                <BodyDiff before={pair.prev?.protection || !pair.prev ? null : textOf(pair.prev)} after={textOf(pair.rev)} />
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
  const { m } = useI18n();
  const f = m.pages.history.fields;
  const vis = m.common.visibility;
  const rows: [string, string, string][] = [];
  const add = (label: string, a: string, b: string) => { if (!prev || a !== b) rows.push([label, a, b]); };
  add(f.title, prev?.title ?? "", rev.title ?? "");
  add(f.visibility, prev ? vis[prev.visibility] : "", vis[rev.visibility]);
  add(f.category, prev?.category ?? "", rev.category ?? "");
  add(f.tags, prev?.tags.join(", ") ?? "", rev.tags.join(", "));
  add(f.files, prev?.files.map((f) => f.name).join(", ") ?? "", rev.files.map((f) => f.name).join(", "));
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
