"use client";

import { useCallback, useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faChevronLeft, faChevronRight, faXmark } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import type { Page } from "@/lib/types";

interface Visit {
  id: number; at: string; path: string; entryTitle: string | null; referrer: string | null; clientIp: string | null;
  userAgent: string | null; acceptLanguage: string | null; user: string | null; isBot: boolean;
}

export function VisitLog() {
  const { m, plur, dateTime } = useI18n();
  const t = m.admin.visits;
  const [page, setPage] = useState(1);
  const [bots, setBots] = useState(false);
  const [ip, setIp] = useState<string | null>(null);
  const [data, setData] = useState<Page<Visit> | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ page: String(page), pageSize: "50", bots: String(bots) });
    if (ip) params.set("ip", ip);
    try {
      setData(await api<Page<Visit>>(`/api/admin/visits?${params}`));
    } finally {
      setLoading(false);
    }
  }, [page, bots, ip]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- data fetch for the current filters
  useEffect(() => { void load(); }, [load]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <>
      <div className="admin-toolbar">
        <label className="check"><input type="checkbox" checked={bots} onChange={(e) => { setPage(1); setBots(e.target.checked); }} /> {t.includeBots}</label>
        {ip && <button type="button" className="secondary" onClick={() => { setPage(1); setIp(null); }}>{ip} <Icon icon={faXmark} /></button>}
        <span className="spacer" />
        {data && <span className="muted">{plur(t.count, data.total)}</span>}
      </div>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead><tr><th>{t.at}</th><th>{t.page}</th><th>{t.referrer}</th><th>IP</th><th>{t.user}</th><th>User-Agent</th></tr></thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={6}><Loading /></td></tr>
            ) : data?.items.map((v) => (
              <tr key={v.id}>
                <td className="nowrap"><time dateTime={v.at}>{dateTime(v.at)}</time></td>
                <td className="wrap">{v.entryTitle ?? v.path}{v.entryTitle && <div className="muted">{v.path}</div>}</td>
                <td className="ua">{v.referrer ?? "—"}</td>
                <td className="nowrap"><button type="button" className="link-button" onClick={() => { setPage(1); setIp(v.clientIp); }}>{v.clientIp ?? "—"}</button></td>
                <td className="nowrap">{v.user ?? "—"}</td>
                <td className="ua">{v.isBot && <span className="badge">{t.bot}</span>} {v.userAgent}{v.acceptLanguage && <div>{v.acceptLanguage}</div>}</td>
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
