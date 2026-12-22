"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import type { Entry, Me } from "@/lib/types";
import { AuthorLink } from "./Avatar";
import { useConfirm } from "./ConfirmDialog";
import { ClientDocView } from "./doc/ClientDocView";
import { Files, PlainText, References } from "./EntryParts";
import { Loading } from "./Loading";
import { EncryptedFiles, ProtectedContent } from "./Protected";
import { Icon, faCircleExclamation, faEye, faEyeSlash, faRotateLeft } from "./icons";
import "@/styles/deleted-comments.css";

/** A deleted reply as an admin reads it (GET /api/admin/entries/{id}/deleted). */
interface DeletedEntry {
  entry: Entry;
  email: string | null;
  deletedAt: string;
  deletedBy: "author" | "admin" | null;
  deletedByName: string | null;
  restorable: boolean;
  /** Someone else's private reply: no content, even for admins. */
  hidden: boolean;
}

/**
 * Where a deleted reply was: its author's withdrawal ("deleted") or an admin's removal (only while
 * replies hang under it). Admins can read what it said and bring it back.
 */
export function DeletedReply({ entry, me, className = "entry" }: { entry: Entry; me: Me | null; className?: string }) {
  const { m } = useI18n();
  const t = m.entry.deletedComment;
  const isReply = entry.parentId !== null;
  const text = !isReply ? m.entry.deletedNotice
    : entry.deletedBy === "author" ? m.entry.deletedByAuthor : entry.deletedBy === "admin" ? m.entry.deletedByAdmin : m.entry.deletedNotice;
  const [open, setOpen] = useState(false);
  const admin = !!me?.isAdmin && isReply && !!entry.deletedBy;
  return (
    <article className={`${className} deleted`} data-deleted-by={entry.deletedBy ?? undefined}>
      <p className="muted">{text}</p>
      {admin && (
        <>
          <footer className="entry-actions">
            <button type="button" className="link-button" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              <Icon icon={open ? faEyeSlash : faEye} /> {open ? t.hideOriginal : t.showOriginal}
            </button>
            <RestoreButton id={entry.id} />
          </footer>
          {open && <Original id={entry.id} />}
        </>
      )}
    </article>
  );
}

export function RestoreButton({ id, onDone }: { id: string; onDone?: () => void }) {
  const { m, errorText } = useI18n();
  const confirm = useConfirm();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restore = async () => {
    if (!(await confirm({ message: m.entry.deletedComment.confirmRestore, confirmLabel: m.entry.deletedComment.restore }))) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/entries/${encodeURIComponent(id)}/restore`, { method: "POST" });
      if (onDone) onDone(); else router.refresh();
    } catch (e) {
      setError(errorText(e, m.common.saveFailed).join(" "));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className="link-button restore-button" onClick={restore} disabled={busy}>
        <Icon icon={faRotateLeft} /> {m.entry.deletedComment.restore}
      </button>
      {error && <span className="error"><Icon icon={faCircleExclamation} /> {error}</span>}
    </>
  );
}

/** What the deleted reply said, who wrote it, and who deleted it when. */
function Original({ id }: { id: string }) {
  const { m, dateTime, errorText } = useI18n();
  const t = m.entry.deletedComment;
  const [data, setData] = useState<DeletedEntry | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<DeletedEntry>(`/api/admin/entries/${encodeURIComponent(id)}/deleted`).then(
      (d) => { if (live) setData(d); },
      (e) => { if (live) setError(errorText(e, m.common.loadFailed).join(" ")); });
    return () => { live = false; };
  }, [id, errorText, m]);
  if (error) return <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>;
  if (!data) return <Loading inline />;
  const e = data.entry;
  return (
    <div className="deleted-original">
      <div className="meta">
        {e.author && <AuthorLink author={e.author} withAvatar />}
        {data.email && <span className="muted">{data.email}</span>}
        <time dateTime={e.createdAt}>{dateTime(e.createdAt)}</time>
        <span className="badge">{data.deletedBy === "admin" ? t.byAdmin : t.byAuthor}{data.deletedBy === "admin" && data.deletedByName ? ` · ${data.deletedByName}` : ""}</span>
        <time dateTime={data.deletedAt} className="muted">{dateTime(data.deletedAt)}</time>
      </div>
      {data.hidden ? <p className="muted">{t.hidden}</p>
        : e.protection ? (
          <ProtectedContent protection={e.protection}>
            {(p) => (
              <>
                {(p as { format?: string }).format === "doc" ? <ClientDocView body={p.body} sealed /> : <PlainText text={p.body} />}
                <EncryptedFiles files={p.files} />
                <References refs={p.references} />
              </>
            )}
          </ProtectedContent>
        ) : (
          <>
            {e.title && <h4 className="deleted-original-title">{e.title}</h4>}
            {e.format === "doc" ? <ClientDocView body={e.body} /> : <PlainText text={e.body} />}
            {e.format !== "doc" && <Files files={e.files} />}
            <References refs={e.references} />
          </>
        )}
    </div>
  );
}
