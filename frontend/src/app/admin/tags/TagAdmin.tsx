"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { normalizeTag } from "@/components/TagInput";
import { Icon, faCircleExclamation, faFloppyDisk, faTrash } from "@/components/icons";
import { ApiError, api } from "@/lib/api-client";

export interface AdminTag { name: string; uses: number }

/** Rename (renaming onto an existing tag merges them) or delete tags. */
export function TagAdmin() {
  const [tags, setTags] = useState<AdminTag[] | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);

  const reload = async () => setTags(await api<AdminTag[]>("/api/admin/tags"));
  useEffect(() => {
    api<AdminTag[]>("/api/admin/tags").then(setTags, () => setError("불러오지 못했습니다."));
  }, []);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); await reload(); setEdits({}); } catch (e) { setError(e instanceof ApiError ? e.messages.join(" ") : "실패했습니다."); }
  };

  const shown = (tags ?? []).filter((t) => t.name.includes(filter.trim().toLowerCase()));
  return (
    <>
      <div className="admin-toolbar">
        <input type="search" placeholder="태그 찾기" aria-label="태그 찾기" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <span className="spacer" />
        {tags && <span className="muted">{tags.length}개</span>}
      </div>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead><tr><th>태그</th><th>새 이름</th><th className="num">사용</th><th /></tr></thead>
          <tbody>
            {tags === null && <tr><td colSpan={4}><Loading /></td></tr>}
            {shown.map((t) => {
              const next = edits[t.name] ?? t.name;
              const target = normalizeTag(next);
              const merges = target && target !== t.name && (tags ?? []).some((x) => x.name === target);
              return (
                <tr key={t.name}>
                  <td><Link href={`/?tag=${encodeURIComponent(t.name)}`} className="tag">{t.name}</Link></td>
                  <td>
                    <input value={next} aria-label={`${t.name} 새 이름`} onChange={(e) => setEdits({ ...edits, [t.name]: e.target.value })} />
                    {merges && <div className="hint warn">&lsquo;{target}&rsquo;에 합쳐집니다.</div>}
                  </td>
                  <td className="num">{t.uses}</td>
                  <td className="row-actions">
                    <button type="button" className="icon-button save" aria-label={`${t.name} 저장`} disabled={!target || target === t.name}
                      onClick={() => run(() => api(`/api/admin/tags/${encodeURIComponent(t.name)}`, { method: "PUT", json: { name: next } }))}>
                      <Icon icon={faFloppyDisk} />
                    </button>
                    <button type="button" className="icon-button" aria-label={`${t.name} 삭제`}
                      onClick={() => confirm(`'${t.name}' 태그를 모든 글에서 지울까요?`)
                        && run(() => api(`/api/admin/tags/${encodeURIComponent(t.name)}`, { method: "DELETE" }))}>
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
