"use client";

import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Loading } from "@/components/Loading";
import { Icon, faArrowsRotate, faCheck, faCircleExclamation, faSpinner, faTrash } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { REPORTS, full, useCspSettings, type CspSettings, type Directive } from "./shared";

/** GET /api/admin/csp/reports: one row per (directive, blocked), newest first. */
interface CspReport {
  id: number;
  directive: string;
  blocked: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  documentPath: string | null;
  sourceOrigin: string | null;
  /** Where "allow" adds the origin; null for inline / eval and directives that take no origins. */
  target: Directive | null;
}

const KINDS = ["inline", "eval", "wasm-eval"] as const;

/** Violation reports, grouped per directive and blocked origin; an origin can be allowed from here. */
export function CspReports() {
  const { m, fmt, num, dateTime, errorText } = useI18n();
  const t = m.csp;
  const confirm = useConfirm();
  const { settings: s, setSettings } = useCspSettings();
  const [reports, setReports] = useState<CspReport[] | null>(null);
  const [reportsLoadError, setReportsLoadError] = useState(false);
  const [reportBusy, setReportBusy] = useState<number | "clear" | "refresh" | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);

  const loadReports = () => api<CspReport[]>(REPORTS).then(
    (x) => { setReports(x); setReportsLoadError(false); },
    () => setReportsLoadError(true),
  );

  useEffect(() => {
    api<CspReport[]>(REPORTS).then(setReports, () => setReportsLoadError(true));
  }, []);

  const stored = full(s?.sources);

  async function allow(r: CspReport) {
    if (!r.target) return;
    setReportBusy(r.id);
    setReportError(null);
    try {
      setSettings(await api<CspSettings>(`${REPORTS}/${r.id}/allow`, { method: "POST" }));
      setReports((list) => list?.filter((y) => y.id !== r.id) ?? null);
    } catch (err) {
      setReportError(errorText(err, m.common.requestFailed).join(" "));
    } finally {
      setReportBusy(null);
    }
  }

  async function removeReport(r: CspReport) {
    setReportBusy(r.id);
    setReportError(null);
    try {
      await api(`${REPORTS}/${r.id}`, { method: "DELETE" });
      setReports((list) => list?.filter((y) => y.id !== r.id) ?? null);
    } catch (err) {
      setReportError(errorText(err, m.common.deleteFailed).join(" "));
    } finally {
      setReportBusy(null);
    }
  }

  async function clearAll() {
    if (!(await confirm({ message: t.confirmClear, confirmLabel: t.clearAll, danger: true }))) return;
    setReportBusy("clear");
    setReportError(null);
    try {
      await api(REPORTS, { method: "DELETE" });
      setReports([]);
    } catch (err) {
      setReportError(errorText(err, m.common.deleteFailed).join(" "));
    } finally {
      setReportBusy(null);
    }
  }

  async function refresh() {
    setReportBusy("refresh");
    setReportError(null);
    await loadReports();
    setReportBusy(null);
  }

  const allowedNow = (d: Directive, v: string) => stored[d].includes(v);

  return (
    <section className="csp-reports">
      <div className="csp-reports-head">
        <h2>{t.reports}</h2>
        <span className="spacer" />
        <button type="button" className="link-button" disabled={!!reportBusy} onClick={refresh}>
          <Icon icon={faArrowsRotate} spin={reportBusy === "refresh"} /> {t.refresh}
        </button>
        <button type="button" className="secondary" disabled={!reports?.length || !!reportBusy} onClick={clearAll}>
          <Icon icon={reportBusy === "clear" ? faSpinner : faTrash} spin={reportBusy === "clear"} /> {t.clearAll}
        </button>
      </div>
      {reportsLoadError && <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>}
      {reportError && <p className="error" role="alert"><Icon icon={faCircleExclamation} /> {reportError}</p>}
      <div className="admin-table-wrap">
        <table className="admin-table csp-report-table">
          <thead>
            <tr>
              <th>{t.columns.directive}</th>
              <th>{t.columns.blocked}</th>
              <th>{t.columns.page}</th>
              <th className="num">{t.columns.count}</th>
              <th>{t.columns.lastSeen}</th>
              <th className="row-actions" />
            </tr>
          </thead>
          <tbody>
            {reports === null ? (
              !reportsLoadError && <tr><td colSpan={6}><Loading /></td></tr>
            ) : reports.length === 0 ? (
              <tr><td colSpan={6} className="muted center">{t.noReports}</td></tr>
            ) : reports.map((r) => {
              const kind = KINDS.find((k) => k === r.blocked);
              const addable = !!r.target && !kind && !allowedNow(r.target, r.blocked);
              return (
                <tr key={r.id} data-blocked={r.blocked}>
                  <td className="nowrap"><code>{r.directive}</code></td>
                  <td className="csp-blocked">{kind ? <span className="csp-kind">{t.kinds[kind]}</span> : <code>{r.blocked}</code>}</td>
                  <td className="csp-page" title={r.sourceOrigin ?? undefined}>{r.documentPath ?? "—"}</td>
                  <td className="num">{num(r.count)}</td>
                  <td className="nowrap"><time dateTime={r.lastSeen}>{dateTime(r.lastSeen)}</time></td>
                  <td className="row-actions">
                    <span className="csp-row-actions">
                      {addable && (
                        <button type="button" className="secondary" disabled={!!reportBusy}
                          aria-label={fmt(t.allowOf, { name: r.blocked })} onClick={() => allow(r)}>
                          <Icon icon={reportBusy === r.id ? faSpinner : faCheck} spin={reportBusy === r.id} /> {t.allow}
                        </button>
                      )}
                      <button type="button" className="icon-button" disabled={!!reportBusy}
                        aria-label={m.common.delete} title={m.common.delete} onClick={() => removeReport(r)}>
                        <Icon icon={faTrash} />
                      </button>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
