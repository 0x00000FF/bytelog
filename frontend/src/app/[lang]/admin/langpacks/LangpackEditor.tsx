"use client";

import { useRouter } from "next/navigation";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Loading } from "@/components/Loading";
import { Select } from "@/components/Select";
import {
  Icon, faChevronDown, faChevronRight, faCircleExclamation, faCheck, faDownload, faFloppyDisk, faLanguage, faRotateLeft, faSpinner, faUpload,
} from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { BUILTIN_LOCALES, intlLocale, type BuiltinLocale } from "@/i18n/config";
import {
  KEY_SEP, MAX_TEXT_LENGTH, flatten, keyOf, looksLikeMarkup, pathOf, placeholdersMatch, pluralParentOf, referenceFor, unflatten,
} from "@/i18n/packs";
import { ApiError, api } from "@/lib/api-client";
import { langpacksChanged } from "./actions";
import { downloadPack, packUrl, percent, type ImportReport, type PackDetail, type PackIssue } from "./shared";
import "@/styles/langpacks.css";

interface Row {
  key: string;
  /** The first segment: common, nav, errors… */
  ns: string;
  label: string;
  /** What the text is checked against and shown next to. */
  ref: string | undefined;
  pluralForm: boolean;
  /** A plural form other than "other": not counted as missing. */
  optional: boolean;
  /** Lower-cased key and reference, for the search. */
  search: string;
}

type Status = "empty" | "overridden" | "same";

/** Texts the LLM is asked for at a time. */
const FILL_CHUNK = 60;
const MAX_FILE_BYTES = 1024 * 1024;

/** A text as the pack would store it: nothing for an empty field, or (built-in) one equal to the shipped text. */
function ownOf(value: string | undefined, row: Row | undefined, builtin: boolean): string | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  if (builtin && row && value === row.ref) return undefined;
  return value;
}

function problemOf(own: string | undefined, row: Row | undefined): PackIssue["code"] | null {
  if (own === undefined || !row) return null;
  if (own.length > MAX_TEXT_LENGTH) return "too_long";
  if (looksLikeMarkup(own)) return "markup";
  if (row.ref !== undefined && !placeholdersMatch(row.ref, own, row.pluralForm)) return "placeholders";
  return null;
}

/** One pack's texts: the reference next to each, filtered and grouped by namespace; save, import, export, fill. */
export function LangpackEditor({ code }: { code: string }) {
  const { m, errorText, fmt, plur, locale, langName, error: errorCode } = useI18n();
  const t = m.langpacks;
  const confirm = useConfirm();
  const router = useRouter();
  const [detail, setDetail] = useState<PackDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Map<string, string>>(() => new Map());
  const [serverIssues, setServerIssues] = useState<Map<string, PackIssue["code"]>>(() => new Map());
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [emptyOnly, setEmptyOnly] = useState(false);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [name, setName] = useState("");
  const [base, setBase] = useState<BuiltinLocale>("en");
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState<"save" | "import" | "fill" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const apply = useCallback((d: PackDetail) => {
    setDetail(d);
    setDraft(flatten(d.messages));
    setServerIssues(new Map());
    setName(d.pack.name);
    setBase(d.pack.base);
    setEnabled(d.pack.enabled);
  }, []);
  const load = useCallback(() => api<PackDetail>(packUrl(code)).then(apply), [code, apply]);
  useEffect(() => {
    let live = true;
    api<PackDetail>(packUrl(code)).then((d) => { if (live) apply(d); }, (err) => {
      if (live) setLoadError(err instanceof ApiError && err.status === 404 ? m.pages.notFound.title : m.common.loadFailed);
    });
    return () => { live = false; };
  }, [code, apply, m]);

  const builtin = !!detail?.pack.builtin;
  const plural = useMemo(() => new Set((detail?.plural ?? []).map(keyOf)), [detail]);
  const reference = useMemo(() => flatten(detail?.reference), [detail]);
  const saved = useMemo(() => flatten(detail?.messages), [detail]);
  const rows = useMemo<Row[]>(() => {
    const keys = [...reference.keys()];
    for (const k of saved.keys()) if (!reference.has(k)) keys.push(k);
    return keys.map((key) => {
      const path = pathOf(key);
      const pluralForm = pluralParentOf(key, plural) !== null;
      const ref = referenceFor(key, reference, plural);
      return {
        key, ns: path[0], label: path.slice(1).join(" › ") || path[0], ref, pluralForm,
        optional: pluralForm && !key.endsWith(`${KEY_SEP}other`),
        search: `${path.join(".")}\n${ref ?? ""}`.toLowerCase(),
      };
    });
  }, [reference, saved, plural]);
  const rowOf = useMemo(() => new Map(rows.map((r) => [r.key, r])), [rows]);

  const own = useCallback((key: string) => ownOf(draft.get(key), rowOf.get(key), builtin), [draft, rowOf, builtin]);
  const counted = rows.filter((r) => r.ref !== undefined && !r.optional);
  const filled = builtin ? counted.length : counted.filter((r) => own(r.key) !== undefined).length;
  const changes = new Set([...draft.keys(), ...saved.keys()].filter((k) => own(k) !== saved.get(k))).size;
  const problems = new Map<string, PackIssue["code"]>();
  for (const k of draft.keys()) {
    const p = problemOf(own(k), rowOf.get(k)) ?? (serverIssues.get(k) ?? null);
    if (p) problems.set(k, p);
  }
  const metaChanged = !!detail && !builtin && (name.trim() !== detail.pack.name || base !== detail.pack.base);
  const dirty = changes > 0 || metaChanged || (!!detail && enabled !== detail.pack.enabled);

  const onChange = useCallback((key: string, value: string) => {
    setDraft((prev) => new Map(prev).set(key, value));
    setServerIssues((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
    setNote(null);
  }, []);
  const onRevert = useCallback((key: string) => {
    setDraft((prev) => {
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
    setNote(null);
  }, []);

  const q = deferredQuery.trim().toLowerCase();
  const groups = useMemo(() => {
    const out: { ns: string; rows: Row[]; total: number; filled: number; changed: number }[] = [];
    let current: (typeof out)[number] | null = null;
    for (const r of rows) {
      if (!current || current.ns !== r.ns) out.push(current = { ns: r.ns, rows: [], total: 0, filled: 0, changed: 0 });
      const o = ownOf(draft.get(r.key), r, builtin);
      if (r.ref !== undefined && !r.optional) {
        current.total++;
        if (builtin || o !== undefined) current.filled++;
      }
      if (o !== undefined) current.changed++;
      const empty = o === undefined && r.ref !== undefined && !r.optional && !builtin;
      if (emptyOnly && !empty) continue;
      if (q && !r.search.includes(q) && !(draft.get(r.key) ?? "").toLowerCase().includes(q)) continue;
      current.rows.push(r);
    }
    return out.filter((g) => g.rows.length > 0);
  }, [rows, draft, builtin, emptyOnly, q]);

  const pct = new Intl.NumberFormat(intlLocale(locale), { style: "percent" });
  const toggle = (ns: string) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(ns)) next.delete(ns);
    else next.add(ns);
    return next;
  });

  async function save() {
    if (!detail) return;
    setError(null);
    setNote(null);
    if (problems.size > 0) {
      setError(plur(t.invalid, problems.size));
      setOpen((prev) => new Set([...prev, ...[...problems.keys()].map((k) => pathOf(k)[0])]));
      return;
    }
    const texts: [string, string][] = [];
    for (const r of rows) {
      const o = own(r.key);
      if (o !== undefined) texts.push([r.key, o]);
    }
    setBusy("save");
    try {
      await api(packUrl(code), {
        method: "PUT",
        json: { messages: unflatten(texts), enabled, ...(builtin ? {} : { name: name.trim(), base }) },
      });
      await langpacksChanged();
      await load();
      setNote(t.saved);
      router.refresh();
    } catch (err) {
      const issues = err instanceof ApiError ? (err.problem as { issues?: PackIssue[] }).issues : undefined;
      if (issues?.length) {
        setServerIssues(new Map(issues.map((i) => [keyOf(i.key), i.code])));
        setOpen((prev) => new Set([...prev, ...issues.map((i) => i.key[0])]));
      }
      setError(errorText(err, m.common.saveFailed)[0]);
    } finally {
      setBusy(null);
    }
  }

  async function importFile(file: File) {
    setError(null);
    setNote(null);
    if (file.size > MAX_FILE_BYTES) {
      setError(errorCode("langpack.import_format"));
      return;
    }
    setBusy("import");
    try {
      const content = await file.text();
      const url = `${packUrl(code)}/import`;
      const report = await api<ImportReport>(url, { method: "POST", json: { content, apply: false } });
      setBusy(null);
      const ok = await confirm({ message: t.import, details: <ImportDetails report={report} code={code} />, confirmLabel: t.importApply });
      if (!ok) return;
      setBusy("import");
      await api<ImportReport>(url, { method: "POST", json: { content, apply: true } });
      await langpacksChanged();
      await load();
      setNote(t.imported);
      router.refresh();
    } catch (err) {
      setError(errorText(err, m.common.requestFailed)[0]);
    } finally {
      setBusy(null);
    }
  }

  async function fill() {
    const keys = rows.filter((r) => r.ref !== undefined && !r.optional && own(r.key) === undefined).map((r) => r.key);
    if (keys.length === 0) return;
    setError(null);
    setNote(null);
    setBusy("fill");
    setProgress({ done: 0, total: keys.length });
    let got = 0;
    try {
      for (let i = 0; i < keys.length; i += FILL_CHUNK) {
        const chunk = keys.slice(i, i + FILL_CHUNK);
        const res = await api<{ suggestions: { key: string[]; value: string }[] }>(`${packUrl(code)}/fill`, {
          method: "POST", json: { keys: chunk.map(pathOf) },
        });
        got += res.suggestions.length;
        setDraft((prev) => {
          const next = new Map(prev);
          for (const s of res.suggestions) {
            const k = keyOf(s.key);
            if (ownOf(next.get(k), rowOf.get(k), builtin) === undefined) next.set(k, s.value);
          }
          return next;
        });
        setProgress({ done: Math.min(i + FILL_CHUNK, keys.length), total: keys.length });
      }
      setNote(plur(t.filled, got));
    } catch (err) {
      setError(errorText(err, m.common.requestFailed)[0]);
    } finally {
      setBusy(null);
      setProgress(null);
    }
  }

  if (loadError) return <p className="error"><Icon icon={faCircleExclamation} /> {loadError}</p>;
  if (!detail) return <Loading />;
  const pack = detail.pack;

  return (
    <form method="post" noValidate className="langpack-editor" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h1 className="admin-title">
        <span lang={pack.code} dir={pack.dir}>{pack.name}</span> <code className="langpack-code">{pack.code}</code>
        {pack.builtin && <> <span className="badge">{t.builtin}</span></>}
        {pack.dir === "rtl" && <> <span className="badge">{t.rtl}</span></>}
      </h1>

      <div className="langpack-meta">
        {!builtin && (
          <>
            <label className="setting-field">
              <span>{t.name}</span>
              <input name="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} lang={pack.code} dir={pack.dir} autoComplete="off" />
            </label>
            <div className="setting-field">
              <span>{t.base}</span>
              <Select<BuiltinLocale> label={t.base} value={base} onChange={setBase}
                options={BUILTIN_LOCALES.map((l) => ({ value: l, label: langName(l), lang: l }))} />
            </div>
          </>
        )}
        <label className="check">
          <input type="checkbox" name="enabled" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> {t.enabled}
        </label>
      </div>

      <div className="admin-toolbar langpack-toolbar">
        <input type="search" name="q" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.search} aria-label={t.search} />
        {!builtin && (
          <label className="check">
            <input type="checkbox" name="emptyOnly" checked={emptyOnly} onChange={(e) => setEmptyOnly(e.target.checked)} /> {t.emptyOnly}
          </label>
        )}
        <button type="button" className="link-button" onClick={() => setOpen(new Set(groups.map((g) => g.ns)))}>{t.expandAll}</button>
        <button type="button" className="link-button" onClick={() => setOpen(new Set())}>{t.collapseAll}</button>
        <span className="spacer" />
        <span className="langpack-progress" title={t.completeness}>
          <meter min={0} max={1} value={percent(filled, counted.length)} aria-label={t.completeness} />
          <span className="langpack-percent">{pct.format(percent(filled, counted.length))}</span>
        </span>
      </div>

      <div className="actions langpack-actions">
        <button type="submit" disabled={!!busy || !dirty}>
          <Icon icon={busy === "save" ? faSpinner : faFloppyDisk} spin={busy === "save"} /> {m.common.save}
        </button>
        {changes > 0 && <span className="muted">{plur(t.changes, changes)}</span>}
        <span className="spacer" />
        {detail.llm && !builtin && (
          <button type="button" className="secondary" disabled={!!busy || filled === counted.length} onClick={() => void fill()}>
            <Icon icon={busy === "fill" ? faSpinner : faLanguage} spin={busy === "fill"} />{" "}
            {progress ? fmt(t.filling, { done: progress.done, total: progress.total }) : t.fill}
          </button>
        )}
        <button type="button" className="secondary" disabled={!!busy || dirty} onClick={() => fileInput.current?.click()}>
          <Icon icon={busy === "import" ? faSpinner : faUpload} spin={busy === "import"} /> {t.import}
        </button>
        <button type="button" className="secondary" disabled={!!busy || dirty} onClick={() => downloadPack(pack.code)}>
          <Icon icon={faDownload} /> {t.export}
        </button>
        <input ref={fileInput} type="file" accept="application/json,.json" hidden
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importFile(f); }} />
      </div>
      {error && <p className="error" role="alert"><Icon icon={faCircleExclamation} /> {error}</p>}
      {note && <p className="note" role="status"><Icon icon={faCheck} /> {note}</p>}

      {groups.length === 0 ? <p className="empty">{t.noMatches}</p> : (
        <div className="langpack-groups">
          {groups.map((g) => {
            const shown = !!q || open.has(g.ns);
            return (
              <section key={g.ns} className="langpack-group" data-ns={g.ns}>
                <button type="button" className="langpack-group-head" aria-expanded={shown} onClick={() => toggle(g.ns)}>
                  <Icon icon={shown ? faChevronDown : faChevronRight} />
                  <code>{g.ns}</code>
                  <span className="muted">{builtin ? plur(t.changes, g.changed) : `${g.filled}/${g.total}`}</span>
                  {g.rows.some((r) => problems.has(r.key)) && <Icon icon={faCircleExclamation} className="langpack-bad-mark" />}
                </button>
                {shown && (
                  <ul className="langpack-rows">
                    {g.rows.map((r) => {
                      const value = draft.get(r.key);
                      const o = ownOf(value, r, builtin);
                      const status: Status = o === undefined ? (builtin ? "same" : "empty") : o === r.ref ? "same" : "overridden";
                      return (
                        <TextRow key={r.key} row={r} value={value ?? (builtin ? r.ref ?? "" : "")} status={status}
                          problem={problems.get(r.key) ?? null} canRevert={draft.has(r.key)}
                          lang={pack.code} dir={pack.dir} refLang={builtin ? pack.code : pack.base}
                          onChange={onChange} onRevert={onRevert} />
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
    </form>
  );
}

const TextRow = memo(function TextRow({ row, value, status, problem, canRevert, lang, dir, refLang, onChange, onRevert }: {
  row: Row; value: string; status: Status; problem: PackIssue["code"] | null; canRevert: boolean;
  lang: string; dir: "ltr" | "rtl"; refLang: string;
  onChange: (key: string, value: string) => void; onRevert: (key: string) => void;
}) {
  const { m } = useI18n();
  const t = m.langpacks;
  return (
    <li className={`langpack-row${problem ? " invalid" : ""}`} data-key={pathOf(row.key).join(".")} data-status={status}>
      <div className="langpack-key">
        <code>{row.label}</code>
        <span className={`badge langpack-status ${status}`}>{t.status[status]}</span>
      </div>
      <p className="langpack-ref" lang={refLang}>{row.ref ?? ""}</p>
      <div className="langpack-value">
        <textarea rows={1} value={value} lang={lang} dir={dir} aria-label={`${row.ns}.${row.label} ${t.value}`} aria-invalid={!!problem}
          spellCheck={false} onChange={(e) => onChange(row.key, e.target.value)} />
        {canRevert && (
          <button type="button" className="link-button" onClick={() => onRevert(row.key)} title={t.revert} aria-label={t.revert}>
            <Icon icon={faRotateLeft} />
          </button>
        )}
      </div>
      {problem && <p className="error">{problem === "placeholders" ? t.placeholders : t.issues[problem]}</p>}
    </li>
  );
});

function ImportDetails({ report, code }: { report: ImportReport; code: string }) {
  const { m, fmt, plur } = useI18n();
  const t = m.langpacks;
  return (
    <div className="langpack-import">
      <p>{fmt(t.importSummary, { added: report.added, changed: report.changed, removed: report.removed, unchanged: report.unchanged })}</p>
      {report.fileCode && report.fileCode !== code && <p className="error">{fmt(t.importOtherCode, { code: report.fileCode })}</p>}
      {report.issueCount > 0 && (
        <>
          <p className="error">{plur(t.importIssues, report.issueCount)}</p>
          <ul className="langpack-issues">
            {report.issues.map((i) => (
              <li key={i.key.join("\u001f")}><code>{i.key.join(".")}</code> <span className="muted">{t.issues[i.code]}</span></li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
