"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { normalizeTag } from "@/components/TagInput";
import { Icon, faCircleExclamation, faFloppyDisk, faTrash } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { useConfirm } from "@/components/ConfirmDialog";

export interface AdminTag { name: string; uses: number }

/** Rename (renaming onto an existing tag merges them) or delete tags. */
export function TagAdmin() {
  const { m, fmt, plur, num, errorText } = useI18n();
  const confirm = useConfirm();
  const t = m.admin.tags;
  const [tags, setTags] = useState<AdminTag[] | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);

  const reload = async () => setTags(await api<AdminTag[]>("/api/admin/tags"));
  useEffect(() => {
    api<AdminTag[]>("/api/admin/tags").then(setTags, () => setError(m.common.loadFailed));
  }, [m]);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); await reload(); setEdits({}); } catch (e) { setError(errorText(e, t.failed).join(" ")); }
  };

  const shown = (tags ?? []).filter((t) => t.name.includes(filter.trim().toLowerCase()));
  return (
    <>
      <div className="admin-toolbar">
        <input type="search" placeholder={t.find} aria-label={t.find} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <span className="spacer" />
        {tags && <span className="muted">{plur(m.admin.count, tags.length)}</span>}
      </div>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead><tr><th>{t.tag}</th><th>{t.newName}</th><th className="num">{t.uses}</th><th /></tr></thead>
          <tbody>
            {tags === null && <tr><td colSpan={4}><Loading /></td></tr>}
            {shown.map((tag) => {
              const next = edits[tag.name] ?? tag.name;
              const target = normalizeTag(next);
              const merges = target && target !== tag.name && (tags ?? []).some((x) => x.name === target);
              return (
                <tr key={tag.name}>
                  <td><Link href={`/?tag=${encodeURIComponent(tag.name)}`} className="tag">{tag.name}</Link></td>
                  <td>
                    <input value={next} aria-label={fmt(t.newNameOf, { name: tag.name })} onChange={(e) => setEdits({ ...edits, [tag.name]: e.target.value })} />
                    {merges && <div className="hint warn">{fmt(t.mergesInto, { target })}</div>}
                  </td>
                  <td className="num">{num(tag.uses)}</td>
                  <td className="row-actions">
                    <button type="button" className="icon-button save" aria-label={fmt(m.admin.saveOf, { name: tag.name })} disabled={!target || target === tag.name}
                      onClick={() => run(() => api(`/api/admin/tags/${encodeURIComponent(tag.name)}`, { method: "PUT", json: { name: next } }))}>
                      <Icon icon={faFloppyDisk} />
                    </button>
                    <button type="button" className="icon-button" aria-label={fmt(m.admin.deleteOf, { name: tag.name })}
                      onClick={async () => (await confirm({ message: fmt(t.confirmDelete, { name: tag.name }), confirmLabel: m.common.delete, danger: true }))
                        && run(() => api(`/api/admin/tags/${encodeURIComponent(tag.name)}`, { method: "DELETE" }))}>
                      <Icon icon={faTrash} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
