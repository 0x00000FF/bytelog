"use client";

import { useCallback, useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faChevronLeft, faChevronRight } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import type { Page } from "@/lib/types";
import { describeDevice } from "./device";
import type { LoginEvent } from "./types";

const PAGE_SIZE = 20;

export function LoginHistory() {
  const { m, dateTime } = useI18n();
  const t = m.account.logins;
  const results: Record<string, string> = t.results;
  const methods: Record<string, string> = t.methods;
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<LoginEvent> | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      setData(await api<Page<LoginEvent>>(`/api/me/logins?page=${page}&pageSize=${PAGE_SIZE}`));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [page]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- data fetch for the current page
  useEffect(() => { void load(); }, [load]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <>
      <div className="admin-table-wrap">
        <table className="admin-table security-table login-history">
          <thead>
            <tr><th>{t.at}</th><th>{t.result}</th><th>{t.method}</th><th>{t.ip}</th><th>{t.device}</th></tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={5}><Loading /></td></tr>
            ) : failed ? (
              <tr><td colSpan={5} className="error">{m.common.loadFailed}</td></tr>
            ) : data && data.items.length === 0 ? (
              <tr><td colSpan={5} className="muted">{t.empty}</td></tr>
            ) : data?.items.map((e, i) => (
              <tr key={`${e.at}-${i}`}>
                <td className="nowrap"><time dateTime={e.at}>{dateTime(e.at)}</time></td>
                <td className="nowrap">
                  <span className={e.result === "success" ? "badge badge-success" : "badge badge-failure"}>{results[e.result] ?? e.result}</span>
                </td>
                <td className="nowrap">{methods[e.method] ?? e.method}</td>
                <td className="nowrap">{e.ip ?? "—"}</td>
                <td><span className="device" title={e.userAgent ?? undefined}>{describeDevice(e.userAgent) ?? m.account.sessions.unknownDevice}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <nav className="pager">
          <button type="button" className="link-button" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}><Icon icon={faChevronLeft} /> {m.common.previous}</button>
          <span className="muted">{page} / {pages}</span>
          <button type="button" className="link-button" disabled={page >= pages || loading} onClick={() => setPage(page + 1)}>{m.common.next} <Icon icon={faChevronRight} /></button>
        </nav>
      )}
    </>
  );
}
