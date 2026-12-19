"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faCircleExclamation, faFloppyDisk, faPlus, faTrash } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import type { Category } from "@/lib/types";
import { useConfirm } from "@/components/ConfirmDialog";

interface Row { slug: string; name: string; newSlug: string; position: number; postCount: number }

const toRow = (c: Category): Row => ({ slug: c.slug, name: c.name, newSlug: c.slug, position: c.position, postCount: c.postCount });

export function CategoryManager() {
  const { m, fmt, num, errorText } = useI18n();
  const confirm = useConfirm();
  const t = m.admin.categories;
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [draft, setDraft] = useState({ name: "", slug: "" });
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Category[]>("/api/categories").then((c) => setRows(c.map(toRow)), () => setErrors([m.common.loadFailed]));
  }, [m]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErrors([]);
    try {
      await fn();
      setRows((await api<Category[]>("/api/categories")).map(toRow));
      router.refresh();
      return true;
    } catch (e) {
      setErrors(errorText(e, m.common.requestFailed));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const update = (i: number, patch: Partial<Row>) => setRows((rows ?? []).map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="category-manager">
      <table className="admin-table">
        <thead>
          <tr><th>{t.name}</th><th>{t.slug}</th><th>{t.order}</th><th className="num">{t.posts}</th><th /></tr>
        </thead>
        <tbody>
          {rows === null && <tr><td colSpan={5}><Loading /></td></tr>}
          {(rows ?? []).map((r, i) => (
            <tr key={r.slug}>
              <td><input value={r.name} onChange={(e) => update(i, { name: e.target.value })} aria-label={t.name} /></td>
              <td><input value={r.newSlug} onChange={(e) => update(i, { newSlug: e.target.value })} aria-label={t.slug} /></td>
              <td><input type="number" value={r.position} onChange={(e) => update(i, { position: Number(e.target.value) })} aria-label={t.order} className="position-input" /></td>
              <td className="num">{num(r.postCount)}</td>
              <td className="row-actions">
                <button type="button" className="icon-button save" disabled={busy} aria-label={fmt(m.admin.saveOf, { name: r.name })}
                  onClick={() => run(() => api(`/api/categories/${encodeURIComponent(r.slug)}`, {
                    method: "PUT", json: { name: r.name, slug: r.newSlug, position: r.position },
                  }))}>
                  <Icon icon={faFloppyDisk} />
                </button>
                <button type="button" className="icon-button" disabled={busy} aria-label={fmt(m.admin.deleteOf, { name: r.name })}
                  onClick={async () => (await confirm({ message: fmt(t.confirmDelete, { name: r.name }), confirmLabel: m.common.delete, danger: true }))
                    && run(() => api(`/api/categories/${encodeURIComponent(r.slug)}`, { method: "DELETE" }))}>
                  <Icon icon={faTrash} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <form noValidate
        className="row new-category"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await run(() => api("/api/categories", {
            method: "POST",
            json: { name: draft.name, ...(draft.slug.trim() ? { slug: draft.slug } : {}), position: rows?.length ?? 0 },
          }));
          if (ok) setDraft({ name: "", slug: "" });
        }}
      >
        <input placeholder={t.newName} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required />
        <input placeholder={t.slugOptional} value={draft.slug} onChange={(e) => setDraft({ ...draft, slug: e.target.value })} />
        <button type="submit" disabled={busy}><Icon icon={faPlus} /> {m.common.add}</button>
      </form>

      {errors.length > 0 && (
        <ul className="error">{errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}</ul>
      )}
    </div>
  );
}
