"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Avatar } from "@/components/Avatar";
import { Loading } from "@/components/Loading";
import { Select } from "@/components/Select";
import { Icon, faChevronLeft, faChevronRight, faCircleExclamation } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import type { Page } from "@/lib/types";
import { KindBadge, TwoFactorMark, UserBadges, userHref, type UserAdmin } from "./parts";

const KINDS = ["local", "external", "guest"] as const;
const STATUSES = ["active", "suspended"] as const;

/** Every account: search, filter by type and status, page through; a row opens the user. */
export function UserAdminList() {
  const { m, plur, dateTime, num } = useI18n();
  const t = m.users;
  const router = useRouter();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [data, setData] = useState<Page<UserAdmin> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ page: String(page), pageSize: "30" });
    if (query) params.set("q", query);
    if (kind) params.set("kind", kind);
    if (status) params.set("status", status);
    try {
      setData(await api<Page<UserAdmin>>(`/api/admin/users?${params}`));
      setError(null);
    } finally {
      setLoading(false);
    }
  }, [page, query, kind, status]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- data fetch for the current filters
    load().catch(() => setError(m.common.loadFailed));
  }, [load, m]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const all = data?.items ?? [];

  return (
    <>
      <form method="post" noValidate className="admin-toolbar" onSubmit={(e) => { e.preventDefault(); setPage(1); setQuery(q.trim()); }}>
        <input type="search" placeholder={m.common.search} aria-label={m.common.search} value={q} onChange={(e) => setQ(e.target.value)} />
        <Select
          className="user-filter"
          label={t.kind}
          value={kind}
          onChange={(v) => { setPage(1); setKind(v); }}
          options={[{ value: "", label: t.allKinds }, ...KINDS.map((k) => ({ value: k, label: t.kinds[k] }))]}
        />
        <Select
          className="user-filter"
          label={t.status}
          value={status}
          onChange={(v) => { setPage(1); setStatus(v); }}
          options={[{ value: "", label: t.allStatuses }, ...STATUSES.map((s) => ({ value: s, label: t.statuses[s] }))]}
        />
        <span className="spacer" />
        {data && <span className="muted">{plur(t.count, data.total)}</span>}
      </form>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="admin-table-wrap">
        <table className="admin-table user-table">
          <thead>
            <tr>
              <th>{t.user}</th>
              <th>{t.kind}</th>
              <th className="center">{t.twoFactor}</th>
              <th className="num">{t.posts}</th>
              <th className="num">{t.comments}</th>
              <th>{t.created}</th>
              <th>{t.lastLogin}</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7}><Loading /></td></tr>
            ) : all.map((u) => (
              <tr key={u.username} className="clickable"
                onClick={(e) => { if (!(e.target as HTMLElement).closest("a, button")) router.push(userHref(u.username)); }}>
                <td>
                  <div className="user-cell">
                    <Avatar name={u.name} url={u.avatarUrl ?? null} size={30} />
                    <div>
                      <div className="user-name"><Link href={userHref(u.username)}>{u.name}</Link> <UserBadges user={u} /></div>
                      <div className="muted user-sub">@{u.username}{u.email && ` · ${u.email}`}</div>
                    </div>
                  </div>
                </td>
                <td className="nowrap"><KindBadge user={u} /></td>
                <td className="center">{u.twoFactor && <TwoFactorMark />}</td>
                <td className="num">{num(u.posts)}</td>
                <td className="num">{num(u.comments)}</td>
                <td className="nowrap"><time dateTime={u.createdAt}>{dateTime(u.createdAt)}</time></td>
                <td className="nowrap">{u.lastLoginAt ? <time dateTime={u.lastLoginAt}>{dateTime(u.lastLoginAt)}</time> : <span className="muted">—</span>}</td>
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
