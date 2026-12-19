"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Loading } from "@/components/Loading";
import { Select } from "@/components/Select";
import { Icon, faCircleExclamation, faDownload, faPenToSquare, faPlus, faSpinner, faTrash } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { BUILTIN_LOCALES, intlLocale, type BuiltinLocale } from "@/i18n/config";
import { ApiError, api } from "@/lib/api-client";
import { langpacksChanged } from "./actions";
import { ENDPOINT, downloadPack, packUrl, percent, type AdminPack, type AdminPackList } from "./shared";
import "@/styles/langpacks.css";

/** Every language pack: built-in and the admin's own, switched on or off; and a new one. */
export function LangpackList() {
  const { m, errorText, fmt, locale, langName } = useI18n();
  const t = m.langpacks;
  const confirm = useConfirm();
  const router = useRouter();
  const [list, setList] = useState<AdminPackList | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AdminPackList>(ENDPOINT).then(setList, () => setLoadError(true));
  }, []);

  const pct = new Intl.NumberFormat(intlLocale(locale), { style: "percent" });
  const replace = (p: AdminPack) => setList((l) => l && { ...l, packs: l.packs.map((x) => (x.code === p.code ? p : x)) });

  async function toggle(p: AdminPack, enabled: boolean) {
    setBusy(p.code);
    setError(null);
    try {
      replace(await api<AdminPack>(packUrl(p.code), { method: "PUT", json: { enabled } }));
      await langpacksChanged();
      router.refresh();
    } catch (err) {
      setError(errorText(err, m.common.saveFailed)[0]);
    } finally {
      setBusy(null);
    }
  }

  async function remove(p: AdminPack) {
    if (!(await confirm({ message: fmt(t.confirmDelete, { name: p.name }), confirmLabel: m.common.delete, danger: true }))) return;
    setBusy(p.code);
    setError(null);
    try {
      await api(packUrl(p.code), { method: "DELETE" });
      setList((l) => l && { ...l, packs: l.packs.filter((x) => x.code !== p.code) });
      await langpacksChanged();
      router.refresh();
    } catch (err) {
      setError(errorText(err, m.common.deleteFailed)[0]);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="langpacks">
      {loadError && <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>}
      <div className="admin-table-wrap">
        <table className="admin-table langpack-table">
          <thead>
            <tr>
              <th>{t.language}</th>
              <th>{t.base}</th>
              <th className="num">{t.completeness}</th>
              <th>{t.enabled}</th>
              <th className="row-actions"><span className="sr-only">{m.common.edit}</span></th>
            </tr>
          </thead>
          <tbody>
            {list ? list.packs.map((p) => (
              <tr key={p.code} data-code={p.code}>
                <td>
                  <span className="langpack-name" lang={p.code} dir={p.dir}>{p.name}</span>{" "}
                  <code className="langpack-code">{p.code}</code>
                  {p.builtin && <> <span className="badge">{t.builtin}</span></>}
                  {p.dir === "rtl" && <> <span className="badge">{t.rtl}</span></>}
                </td>
                <td>{p.builtin ? "—" : langName(p.base)}</td>
                <td className="num">{pct.format(percent(p.filled, p.total))}</td>
                <td>
                  <label className="check">
                    <input type="checkbox" name="enabled" aria-label={`${p.name} ${t.enabled}`} checked={p.enabled} disabled={busy === p.code}
                      onChange={(e) => void toggle(p, e.target.checked)} />
                  </label>
                </td>
                <td className="row-actions">
                  <div className="langpack-row-actions">
                  <Link className="langpack-edit" href={`/admin/langpacks/${encodeURIComponent(p.code)}`}><Icon icon={faPenToSquare} /> {t.edit}</Link>
                  <button type="button" className="link-button" onClick={() => downloadPack(p.code)}><Icon icon={faDownload} /> {t.export}</button>
                  {!p.builtin && (
                    <button type="button" className="link-button danger" disabled={busy === p.code} aria-label={fmt(m.admin.deleteOf, { name: p.name })}
                      onClick={() => void remove(p)}>
                      <Icon icon={busy === p.code ? faSpinner : faTrash} spin={busy === p.code} /> {m.common.delete}
                    </button>
                  )}
                  </div>
                </td>
              </tr>
            )) : !loadError && <tr><td colSpan={5}><Loading /></td></tr>}
          </tbody>
        </table>
      </div>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <NewPack onCreated={(p) => setList((l) => l && { ...l, packs: [...l.packs, p] })} />
    </div>
  );
}

function NewPack({ onCreated }: { onCreated: (p: AdminPack) => void }) {
  const { m, errorText, langName, error: errorCode } = useI18n();
  const t = m.langpacks;
  const router = useRouter();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [base, setBase] = useState<BuiltinLocale>("en");
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      const p = await api<AdminPack>(ENDPOINT, { method: "POST", json: { code: code.trim(), name: name.trim(), base, enabled } });
      onCreated(p);
      if (p.enabled) await langpacksChanged();
      router.push(`/admin/langpacks/${encodeURIComponent(p.code)}`);
    } catch (err) {
      const fields = err instanceof ApiError ? err.problem.errors : undefined;
      setErrors(fields && Object.keys(fields).length > 0
        ? Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, errorCode(v[0])]))
        : { form: errorText(err, m.common.saveFailed)[0] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form method="post" noValidate className="settings-list langpack-new" onSubmit={create}>
      <section>
        <h2>{t.create}</h2>
        <ul className="setting-rows">
          <li>
            <label className="setting-field">
              <span>{t.code}</span>
              <input name="code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="fr, zh-Hant, ar" maxLength={35}
                autoComplete="off" spellCheck={false} aria-invalid={!!errors.code} />
            </label>
            {errors.code && <p className="error">{errors.code}</p>}
          </li>
          <li>
            <label className="setting-field">
              <span>{t.name}</span>
              <input name="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Français" maxLength={60}
                autoComplete="off" lang={code || undefined} dir="auto" aria-invalid={!!errors.name} />
            </label>
            {errors.name && <p className="error">{errors.name}</p>}
          </li>
          <li>
            <div className="setting-field">
              <span>{t.base}</span>
              <Select<BuiltinLocale> label={t.base} value={base} onChange={setBase}
                options={BUILTIN_LOCALES.map((l) => ({ value: l, label: langName(l), lang: l }))} />
            </div>
            {errors.base && <p className="error">{errors.base}</p>}
          </li>
          <li>
            <label className="check">
              <input type="checkbox" name="newEnabled" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> {t.enabled}
            </label>
          </li>
        </ul>
      </section>
      {errors.form && <p className="error"><Icon icon={faCircleExclamation} /> {errors.form}</p>}
      <div className="actions">
        <button type="submit" disabled={busy || !code.trim() || !name.trim()}>
          <Icon icon={busy ? faSpinner : faPlus} spin={busy} /> {t.createButton}
        </button>
      </div>
    </form>
  );
}
