"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AuthorLink } from "@/components/Avatar";
import { Loading } from "@/components/Loading";
import { VisibilityBadge } from "@/components/VisibilityBadge";
import { Icon, faChevronLeft, faChevronRight, faCircleExclamation, faTrash } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { entryHref } from "@/lib/format";
import type { Author, Page, Visibility } from "@/lib/types";
import { useConfirm } from "@/components/ConfirmDialog";
import { Select } from "@/components/Select";

interface AdminEntry {
  id: string; rootId: string | null; isReply: boolean; visibility: Visibility; title: string | null; snippet: string | null;
  category: string | null; author: Author; email: string | null; clientIp: string | null; userAgent: string | null;
  revision: number; replyCount: number; createdAt: string; updatedAt: string; hidden: boolean;
}

/** Posts, comments or the guestbook (its entries and their replies): filter, search, select and delete in bulk. */
export function EntryAdmin({ kind }: { kind: "posts" | "comments" | "guestbook" }) {
  const { m, plur, dateTime, num, errorText } = useI18n();
  const confirm = useConfirm();
  const t = m.admin.entries;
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
    load().catch(() => setError(m.common.loadFailed));
  }, [load, m]);

  const remove = async () => {
    if (selected.size === 0) return;
    if (!(await confirm({ message: plur(t.confirmDelete, selected.size), confirmLabel: m.common.delete, danger: true }))) return;
    try {
      await api("/api/admin/entries/delete", { method: "POST", json: { ids: [...selected] } });
      await load();
    } catch (e) {
      setError(errorText(e, m.common.deleteFailed).join(" "));
    }
  };

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const all = data?.items ?? [];

  return (
    <>
      <form noValidate className="admin-toolbar" onSubmit={(e) => { e.preventDefault(); setPage(1); setQuery(q.trim()); }}>
        <input type="search" placeholder={m.common.search} aria-label={m.common.search} value={q} onChange={(e) => setQ(e.target.value)} />
        <Select
          className="visibility-filter"
          label={t.visibility}
          value={visibility}
          onChange={(v) => { setPage(1); setVisibility(v); }}
          options={[
            { value: "", label: t.allVisibilities },
            ...(kind === "posts" ? (["public", "unlisted", "protected", "private"] as const) : (["public", "private"] as const))
              .map((v) => ({ value: v, label: m.common.visibility[v] })),
          ]}
        />
        <span className="spacer" />
        {data && <span className="muted">{plur(m.admin.count, data.total)}</span>}
        <button type="button" className="secondary" disabled={selected.size === 0} onClick={remove}>
          <Icon icon={faTrash} /> {m.common.delete}{selected.size > 0 && ` (${selected.size})`}
        </button>
      </form>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th><input type="checkbox" aria-label={t.selectAll} checked={all.length > 0 && selected.size === all.length}
                onChange={(e) => setSelected(e.target.checked ? new Set(all.map((x) => x.id)) : new Set())} /></th>
              <th>{kind === "posts" ? t.title : kind === "guestbook" ? t.guestbookEntry : t.comment}</th>
              <th>{t.author}</th>
              <th>IP</th>
              <th className="num">{kind === "posts" ? t.comments : t.replies}</th>
              <th className="num">{t.revisions}</th>
              <th>{t.created}</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7}><Loading /></td></tr>
            ) : all.map((e) => (
              <tr key={e.id}>
                <td><input type="checkbox" aria-label={t.select} checked={selected.has(e.id)}
                  onChange={(ev) => { const n = new Set(selected); if (ev.target.checked) n.add(e.id); else n.delete(e.id); setSelected(n); }} /></td>
                <td className="wrap">
                  <Link href={entryHref(e.id)}>
                    {e.hidden ? t.hidden : e.title || (kind === "guestbook" ? (e.isReply ? t.guestbookReply : t.guestbookEntry) : e.isReply ? t.untitledComment : e.id)}
                  </Link>{" "}
                  <VisibilityBadge visibility={e.visibility} />
                  {e.category && <span className="muted"> · {e.category}</span>}
                  {e.snippet && <div className="snippet plain">{e.snippet}</div>}
                </td>
                <td className="nowrap">
                  <AuthorLink author={e.author} />
                  {e.email && <div className="muted">{e.email}</div>}
                </td>
                <td className="ua"><span className="nowrap">{e.clientIp ?? "—"}</span>{e.userAgent && <div>{e.userAgent}</div>}</td>
                <td className="num">{num(e.replyCount)}</td>
                <td className="num">{num(e.revision)}</td>
                <td className="nowrap"><time dateTime={e.createdAt}>{dateTime(e.createdAt)}</time></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <nav className="pager">
          <button type="button" className="link-button" disabled={page <= 1} onClick={() => setPage(page - 1)}><Icon icon={faChevronLeft} /> {m.common.previous}</button>
          <span className="muted">{page} / {pages}</span>
          <button type="button" className="link-button" disabled={page >= pages} onClick={() => setPage(page + 1)}>{m.common.next} <Icon icon={faChevronRight} /></button>
        </nav>
      )}
    </>
  );
}
