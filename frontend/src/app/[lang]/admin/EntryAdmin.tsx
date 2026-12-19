"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AuthorLink } from "@/components/Avatar";
import { Loading } from "@/components/Loading";
import { VisibilityBadge } from "@/components/VisibilityBadge";
import { Icon, faChevronLeft, faChevronRight, faCircleExclamation, faTrash } from "@/components/icons";
import { ApiError, api } from "@/lib/api-client";
import { entryHref, formatDateTime } from "@/lib/format";
import type { Author, Page, Visibility } from "@/lib/types";

interface AdminEntry {
  id: string; rootId: string | null; isReply: boolean; visibility: Visibility; title: string | null; snippet: string | null;
  category: string | null; author: Author; email: string | null; clientIp: string | null; userAgent: string | null;
  revision: number; replyCount: number; createdAt: string; updatedAt: string; hidden: boolean;
}

/** Posts or comments: filter, search, select and delete in bulk. */
export function EntryAdmin({ kind }: { kind: "posts" | "comments" }) {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [visibility, setVisibility] = useState("");
  const [data, setData] = useState<Page<AdminEntry> | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ kind, page: String(page), pageSize: "30" });
    if (query) params.set("q", query);
    if (visibility) params.set("visibility", visibility);
    try {
      setData(await api<Page<AdminEntry>>(`/api/admin/entries?${params}`));
      setSelected(new Set());
    } finally {
      setLoading(false);
    }
  }, [kind, page, query, visibility]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- data fetch for the current filters
    load().catch(() => setError("불러오지 못했습니다."));
  }, [load]);

  const remove = async () => {
    if (selected.size === 0 || !confirm(`${selected.size}개를 삭제할까요?`)) return;
    try {
      await api("/api/admin/entries/delete", { method: "POST", json: { ids: [...selected] } });
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "삭제하지 못했습니다.");
    }
  };

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const all = data?.items ?? [];

  return (
    <>
      <form className="admin-toolbar" onSubmit={(e) => { e.preventDefault(); setPage(1); setQuery(q.trim()); }}>
        <input type="search" placeholder="검색" aria-label="검색" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={visibility} aria-label="공개 범위" onChange={(e) => { setPage(1); setVisibility(e.target.value); }}>
          <option value="">모든 공개 범위</option>
          <option value="public">공개</option>
          <option value="unlisted">링크공개</option>
          <option value="protected">보호됨</option>
          <option value="private">비공개</option>
        </select>
        <span className="spacer" />
        {data && <span className="muted">{data.total.toLocaleString("ko-KR")}개</span>}
        <button type="button" className="secondary" disabled={selected.size === 0} onClick={remove}>
          <Icon icon={faTrash} /> 삭제{selected.size > 0 && ` (${selected.size})`}
        </button>
      </form>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th><input type="checkbox" aria-label="모두 선택" checked={all.length > 0 && selected.size === all.length}
                onChange={(e) => setSelected(e.target.checked ? new Set(all.map((x) => x.id)) : new Set())} /></th>
              <th>{kind === "posts" ? "제목" : "댓글"}</th>
              <th>작성자</th>
              <th>IP</th>
              <th className="num">{kind === "posts" ? "댓글" : "답글"}</th>
              <th className="num">리비전</th>
              <th>작성</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7}><Loading /></td></tr>
            ) : all.map((e) => (
              <tr key={e.id}>
                <td><input type="checkbox" aria-label="선택" checked={selected.has(e.id)}
                  onChange={(ev) => { const n = new Set(selected); if (ev.target.checked) n.add(e.id); else n.delete(e.id); setSelected(n); }} /></td>
                <td>
                  <Link href={entryHref(e.id)}>{e.hidden ? "(비공개)" : e.title || (e.isReply ? "(댓글)" : e.id)}</Link>{" "}
                  <VisibilityBadge visibility={e.visibility} />
                  {e.category && <span className="muted"> · {e.category}</span>}
                  {e.snippet && <div className="snippet plain">{e.snippet}</div>}
                </td>
                <td className="nowrap">
                  <AuthorLink author={e.author} />
                  {e.email && <div className="muted">{e.email}</div>}
                </td>
                <td className="ua"><span className="nowrap">{e.clientIp ?? "—"}</span>{e.userAgent && <div>{e.userAgent}</div>}</td>
                <td className="num">{e.replyCount}</td>
                <td className="num">{e.revision}</td>
                <td className="nowrap"><time dateTime={e.createdAt}>{formatDateTime(e.createdAt)}</time></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <nav className="pager">
          <button type="button" className="link-button" disabled={page <= 1} onClick={() => setPage(page - 1)}><Icon icon={faChevronLeft} /> 이전</button>
          <span className="muted">{page} / {pages}</span>
          <button type="button" className="link-button" disabled={page >= pages} onClick={() => setPage(page + 1)}>다음 <Icon icon={faChevronRight} /></button>
        </nav>
      )}
    </>
  );
}
