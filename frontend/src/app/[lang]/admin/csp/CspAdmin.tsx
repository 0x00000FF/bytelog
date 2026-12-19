"use client";

import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Loading } from "@/components/Loading";
import {
  Icon, faArrowsRotate, faCheck, faCircleExclamation, faFloppyDisk, faLock, faPlus, faSpinner, faTrash, faXmark,
} from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { ApiError, api } from "@/lib/api-client";
import "@/styles/csp.css";

type Mode = "enforce" | "report";
const MODES: Mode[] = ["enforce", "report"];
const DIRECTIVES = ["script-src", "style-src", "img-src", "font-src", "connect-src", "media-src", "frame-src"] as const;
type Directive = (typeof DIRECTIVES)[number];
type Sources = Record<Directive, string[]>;

/** GET /api/admin/settings/csp */
interface CspSettings {
  mode: Mode;
  sources: Partial<Sources>;
  builtIn: Partial<Sources>;
  policy: string;
  headers: { name: string; value: string }[];
}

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

const SETTINGS = "/api/admin/settings/csp";
const REPORTS = "/api/admin/csp/reports";
const KINDS = ["inline", "eval", "wasm-eval"] as const;

const full = (x?: Partial<Sources>): Sources =>
  Object.fromEntries(DIRECTIVES.map((d) => [d, x?.[d] ?? []])) as Sources;
const blank = (): Record<Directive, string> => Object.fromEntries(DIRECTIVES.map((d) => [d, ""])) as Record<Directive, string>;
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

export function CspAdmin() {
  const { m, fmt, num, dateTime, error: errorOf, errorText } = useI18n();
  const t = m.csp;
  const confirm = useConfirm();

  const [s, setS] = useState<CspSettings | null>(null);
  const [mode, setMode] = useState<Mode>("enforce");
  const [sources, setSources] = useState<Sources>(full());
  const [inputs, setInputs] = useState(blank);
  const [loadError, setLoadError] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const [reports, setReports] = useState<CspReport[] | null>(null);
  const [reportsLoadError, setReportsLoadError] = useState(false);
  const [reportBusy, setReportBusy] = useState<number | "clear" | "refresh" | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);

  const apply = (x: CspSettings) => {
    setS(x);
    setMode(x.mode);
    setSources(full(x.sources));
    setFieldErrors({});
  };

  const loadReports = () => api<CspReport[]>(REPORTS).then(
    (x) => { setReports(x); setReportsLoadError(false); },
    () => setReportsLoadError(true),
  );

  useEffect(() => {
    api<CspSettings>(SETTINGS).then(apply, () => setLoadError(true));
    api<CspReport[]>(REPORTS).then(setReports, () => setReportsLoadError(true));
  }, []);

  const stored = full(s?.sources);
  const dirty = !!s && (mode !== s.mode || DIRECTIVES.some((d) => !same(sources[d], stored[d])));
  const builtIn = full(s?.builtIn);

  const touch = (d?: Directive) => {
    setSaved(false);
    setError(null);
    if (d) setFieldErrors((cur) => {
      const next = { ...cur };
      delete next[d];
      return next;
    });
  };

  const add = (d: Directive) => {
    const v = inputs[d].trim();
    if (!v) return;
    if (!sources[d].includes(v)) setSources({ ...sources, [d]: [...sources[d], v] });
    setInputs({ ...inputs, [d]: "" });
    touch(d);
  };

  const remove = (d: Directive, v: string) => {
    setSources({ ...sources, [d]: sources[d].filter((x) => x !== v) });
    touch(d);
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setFieldErrors({});
    try {
      apply(await api<CspSettings>(SETTINGS, { method: "PUT", json: { mode, sources } }));
      setSaved(true);
    } catch (err) {
      const fields = err instanceof ApiError ? err.problem.errors : undefined;
      if (fields && Object.keys(fields).some((k) => (DIRECTIVES as readonly string[]).includes(k))) {
        setFieldErrors(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.map(errorOf)])));
        const other = Object.entries(fields).filter(([k]) => !(DIRECTIVES as readonly string[]).includes(k)).flatMap(([, v]) => v.map(errorOf));
        if (other.length > 0) setError(other.join(" "));
      } else {
        setError(errorText(err, m.common.saveFailed).join(" "));
      }
    } finally {
      setSaving(false);
    }
  }

  async function allow(r: CspReport) {
    if (!r.target) return;
    const target = r.target;
    setReportBusy(r.id);
    setReportError(null);
    try {
      const x = await api<CspSettings>(`${REPORTS}/${r.id}/allow`, { method: "POST" });
      setS(x);
      // Unsaved edits stay; the new origin joins them.
      setSources((cur) => ({ ...cur, [target]: [...cur[target], ...(x.sources[target] ?? []).filter((v) => !cur[target].includes(v))] }));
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

  const pending = !s && !loadError && <Loading />;
  const allowedNow = (d: Directive, v: string) => builtIn[d].includes(v) || stored[d].includes(v);

  return (
    <div className="csp-admin">
      <form noValidate className="settings-list csp-settings" onSubmit={save}>
        {loadError && <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>}
        <section>
          <h2>{t.mode}</h2>
          {s ? (
            <fieldset className="visibility-picker csp-mode">
              <legend className="sr-only">{t.mode}</legend>
              {MODES.map((x) => (
                <label key={x} className={mode === x ? "selected" : ""}>
                  <input type="radio" name="csp-mode" value={x} checked={mode === x} onChange={() => { setMode(x); touch(); }} />
                  {t.modes[x]}
                </label>
              ))}
            </fieldset>
          ) : pending}
        </section>

        <section>
          <h2>{t.sources}</h2>
          {s ? (
            <ul className="setting-rows csp-directives">
              {DIRECTIVES.map((d) => (
                <li key={d} className="csp-directive" data-directive={d}>
                  <div className="csp-directive-head">
                    <code>{d}</code>
                    <span>{t.directives[d]}</span>
                  </div>
                  {(builtIn[d].length > 0 || sources[d].length > 0) && (
                    <ul className="csp-chips">
                      {builtIn[d].map((v) => (
                        <li key={`b:${v}`} className="csp-chip builtin" title={t.builtIn}>
                          <Icon icon={faLock} /> <span>{v}</span>
                        </li>
                      ))}
                      {sources[d].map((v) => (
                        <li key={v} className="csp-chip">
                          <span>{v}</span>
                          <button type="button" className="chip-remove" aria-label={fmt(t.removeOf, { name: v })} onClick={() => remove(d, v)}>
                            <Icon icon={faXmark} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="csp-add">
                    <input
                      name={`add-${d}`}
                      aria-label={`${t.newSource}: ${d}`}
                      placeholder="https://"
                      inputMode="url"
                      value={inputs[d]}
                      onChange={(e) => setInputs({ ...inputs, [d]: e.target.value })}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(d); } }}
                      spellCheck={false}
                      autoComplete="off"
                      autoCapitalize="off"
                    />
                    <button type="button" className="secondary" disabled={!inputs[d].trim()} onClick={() => add(d)}>
                      <Icon icon={faPlus} /> {m.common.add}
                    </button>
                  </div>
                  {fieldErrors[d] && (
                    <ul className="error" role="alert">
                      {fieldErrors[d].map((x) => <li key={x}><Icon icon={faCircleExclamation} /> {x}</li>)}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          ) : pending}
        </section>

        {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
        <div className="actions">
          <button type="submit" disabled={!s || saving}>
            <Icon icon={saving ? faSpinner : faFloppyDisk} spin={saving} /> {m.common.save}
          </button>
          {saved && !dirty && <span className="saved-note"><Icon icon={faCheck} /> {m.site.saved}</span>}
        </div>
      </form>

      <section className="csp-headers">
        <h2>{t.header}</h2>
        {s ? (
          <pre className="csp-header"><code>{s.headers.map((h) => `${h.name}: ${h.value}`).join("\n")}</code></pre>
        ) : pending}
      </section>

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
    </div>
  );
}
