"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Icon, faCircleExclamation, faFloppyDisk, faPlus, faTrash } from "@/components/icons";
import { ApiError, api } from "@/lib/api-client";
import type { Category } from "@/lib/types";

interface Row { slug: string; name: string; newSlug: string; position: number; postCount: number }

const toRow = (c: Category): Row => ({ slug: c.slug, name: c.name, newSlug: c.slug, position: c.position, postCount: c.postCount });

export function CategoryManager({ initial }: { initial: Category[] }) {
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>(initial.map(toRow));
  const [draft, setDraft] = useState({ name: "", slug: "" });
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErrors([]);
    try {
      await fn();
      setRows((await api<Category[]>("/api/categories")).map(toRow));
      router.refresh();
      return true;
    } catch (e) {
      setErrors(e instanceof ApiError ? e.messages : ["요청하지 못했습니다."]);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const update = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="category-manager">
      <table>
        <thead>
          <tr><th>이름</th><th>슬러그</th><th>순서</th><th>글</th><th /></tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.slug}>
              <td><input value={r.name} onChange={(e) => update(i, { name: e.target.value })} aria-label="이름" /></td>
              <td><input value={r.newSlug} onChange={(e) => update(i, { newSlug: e.target.value })} aria-label="슬러그" /></td>
              <td><input type="number" value={r.position} onChange={(e) => update(i, { position: Number(e.target.value) })} aria-label="순서" className="position-input" /></td>
              <td className="muted">{r.postCount}</td>
              <td className="row-actions">
                <button type="button" className="icon-button save" disabled={busy} aria-label={`${r.name} 저장`}
                  onClick={() => run(() => api(`/api/categories/${encodeURIComponent(r.slug)}`, {
                    method: "PUT", json: { name: r.name, slug: r.newSlug, position: r.position },
                  }))}>
                  <Icon icon={faFloppyDisk} />
                </button>
                <button type="button" className="icon-button" disabled={busy} aria-label={`${r.name} 삭제`}
                  onClick={() => confirm(`'${r.name}' 카테고리를 삭제할까요?`)
                    && run(() => api(`/api/categories/${encodeURIComponent(r.slug)}`, { method: "DELETE" }))}>
                  <Icon icon={faTrash} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <form
        className="row new-category"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await run(() => api("/api/categories", {
            method: "POST",
            json: { name: draft.name, ...(draft.slug.trim() ? { slug: draft.slug } : {}), position: rows.length },
          }));
          if (ok) setDraft({ name: "", slug: "" });
        }}
      >
        <input placeholder="새 카테고리 이름" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required />
        <input placeholder="슬러그 (선택)" value={draft.slug} onChange={(e) => setDraft({ ...draft, slug: e.target.value })} />
        <button type="submit" disabled={busy}><Icon icon={faPlus} /> 추가</button>
      </form>

      {errors.length > 0 && (
        <ul className="error">{errors.map((m, i) => <li key={i}><Icon icon={faCircleExclamation} /> {m}</li>)}</ul>
      )}
    </div>
  );
}
