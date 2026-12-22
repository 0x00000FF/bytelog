"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Loading } from "@/components/Loading";
import { Select } from "@/components/Select";
import { Icon, faCheck, faCircleExclamation, faFloppyDisk, faRotateLeft, faSpinner } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { labelIn, type PluginLabel } from "@/lib/plugins";
import { COLOR_RE, LENGTH_RE, LAYOUT_SLOTS, type LayoutSlot, type LightDark } from "@/lib/theme-engine";
import { extensionsChanged } from "./actions";
import type { ExtensionInfo } from "./shared";
import "@/styles/extensions-admin.css";

type TokenSpec = { name: string; type: "color"; default: LightDark } | { name: string; type: "length"; default: string };
type VariableSpec =
  | { name: string; type: "color"; default: LightDark; label?: PluginLabel }
  | { name: string; type: "length" | "text"; default: string; label?: PluginLabel }
  | { name: string; type: "enum"; default: string; options: string[]; label?: PluginLabel }
  | { name: string; type: "boolean"; default: boolean; label?: PluginLabel };
type Value = LightDark | string | boolean;
interface Settings { tokens: Record<string, LightDark | string>; layout: Record<string, string>; variables: Record<string, Value> }
interface ThemeDetail {
  info: ExtensionInfo;
  tokens: TokenSpec[];
  layout: { slot: LayoutSlot; options: string[]; default: string }[];
  variables: VariableSpec[];
  settings: Settings;
}

const isLightDark = (v: unknown): v is LightDark => !!v && typeof v === "object" && "light" in v;

/** A colour typed as #hex, with its swatch beside (no browser-drawn picker). */
function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const ok = COLOR_RE.test(value);
  return (
    <label className="color-field">
      <span className="color-swatch" style={ok ? { background: value } : undefined} aria-hidden="true" />
      <span className="sr-only">{label}</span>
      <input value={value} onChange={(e) => onChange(e.target.value.trim())} maxLength={9} spellCheck={false} autoComplete="off"
        aria-invalid={!ok} className="color-input" />
    </label>
  );
}

export function ThemeSettingsForm({ id }: { id: string }) {
  const { m, errorText, locale } = useI18n();
  const t = m.extensions.theme;
  const router = useRouter();
  const confirm = useConfirm();
  const [detail, setDetail] = useState<ThemeDetail | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api<ThemeDetail>(`/api/admin/extensions/theme/${encodeURIComponent(id)}`).then((d) => {
      setDetail(d);
      setSettings({ tokens: { ...d.settings.tokens }, layout: { ...d.settings.layout }, variables: { ...d.settings.variables } });
    }, () => setLoadError(true));
  }, [id]);

  if (loadError) return <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>;
  if (!detail || !settings) return <Loading />;

  const edit = (fn: (s: Settings) => void) => {
    setSettings((s) => { if (!s) return s; const next = { tokens: { ...s.tokens }, layout: { ...s.layout }, variables: { ...s.variables } }; fn(next); return next; });
    setSaved(false);
  };
  const token = (spec: TokenSpec) => settings.tokens[spec.name] ?? spec.default;
  const variable = (spec: VariableSpec) => settings.variables[spec.name] ?? spec.default;

  async function send(next: Settings) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/extensions/theme/${encodeURIComponent(id)}`, { method: "PUT", json: { settings: next } });
      await extensionsChanged();
      setSaved(true);
      router.refresh();
    } catch (err) {
      setError(errorText(err, m.common.saveFailed).join(" "));
    } finally {
      setBusy(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    await send(settings!);
  }

  async function reset() {
    if (!(await confirm({ message: t.confirmReset, confirmLabel: t.reset, danger: true }))) return;
    const empty = { tokens: {}, layout: {}, variables: {} };
    setSettings(empty);
    await send(empty);
  }

  const colors = detail.tokens.filter((x): x is Extract<TokenSpec, { type: "color" }> => x.type === "color");
  const lengths = detail.tokens.filter((x): x is Extract<TokenSpec, { type: "length" }> => x.type === "length");
  const name = (key: string, label?: PluginLabel) => (label ? labelIn(label, locale, key) : key);

  return (
    <form method="post" noValidate className="settings-list theme-settings" onSubmit={save}>
      <h1 className="admin-title">{t.title.replace("{name}", detail.info.name)}</h1>
      <section>
        <h2>{t.colors}</h2>
        <table className="theme-colors">
          <thead><tr><th /><th>{t.light}</th><th>{t.dark}</th></tr></thead>
          <tbody>
            {colors.map((spec) => {
              const v = token(spec) as LightDark;
              const label = t.tokens[spec.name as keyof typeof t.tokens] ?? spec.name;
              return (
                <tr key={spec.name}>
                  <th scope="row">{label}</th>
                  <td><ColorField label={`${label} · ${t.light}`} value={v.light} onChange={(light) => edit((s) => { s.tokens[spec.name] = { ...v, light }; })} /></td>
                  <td><ColorField label={`${label} · ${t.dark}`} value={v.dark} onChange={(dark) => edit((s) => { s.tokens[spec.name] = { ...v, dark }; })} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section>
        <h2>{t.sizes}</h2>
        <ul className="setting-rows">
          {lengths.map((spec) => {
            const v = token(spec) as string;
            return (
              <li key={spec.name}>
                <label className="setting-field">
                  <span>{t.tokens[spec.name as keyof typeof t.tokens] ?? spec.name}</span>
                  <input value={v} onChange={(e) => edit((s) => { s.tokens[spec.name] = e.target.value.trim(); })} maxLength={12}
                    spellCheck={false} autoComplete="off" aria-invalid={!LENGTH_RE.test(v)} className="length-input" />
                </label>
              </li>
            );
          })}
        </ul>
      </section>

      <section>
        <h2>{t.layout}</h2>
        <ul className="setting-rows">
          {detail.layout.filter((x) => x.slot in LAYOUT_SLOTS).map((x) => (
            <li key={x.slot}>
              <div className="setting-field">
                <span>{t.slots[x.slot]}</span>
                <Select<string> label={t.slots[x.slot]} value={settings.layout[x.slot] ?? x.default}
                  onChange={(v) => edit((s) => { s.layout[x.slot] = v; })}
                  options={x.options.map((o) => ({ value: o, label: t.options[o as keyof typeof t.options] ?? o }))} />
              </div>
            </li>
          ))}
        </ul>
      </section>

      {detail.variables.length > 0 && (
        <section>
          <h2>{t.variables}</h2>
          <ul className="setting-rows">
            {detail.variables.map((spec) => {
              const label = name(spec.name, spec.label);
              const v = variable(spec);
              if (spec.type === "boolean") {
                return (
                  <li key={spec.name}>
                    <label className="check">
                      <input type="checkbox" checked={v === true} onChange={(e) => edit((s) => { s.variables[spec.name] = e.target.checked; })} /> {label}
                    </label>
                  </li>
                );
              }
              if (spec.type === "color") {
                const c = isLightDark(v) ? v : spec.default;
                return (
                  <li key={spec.name}>
                    <div className="setting-field">
                      <span>{label}</span>
                      <span className="color-pair">
                        <ColorField label={`${label} · ${t.light}`} value={c.light} onChange={(light) => edit((s) => { s.variables[spec.name] = { ...c, light }; })} />
                        <ColorField label={`${label} · ${t.dark}`} value={c.dark} onChange={(dark) => edit((s) => { s.variables[spec.name] = { ...c, dark }; })} />
                      </span>
                    </div>
                  </li>
                );
              }
              if (spec.type === "enum") {
                return (
                  <li key={spec.name}>
                    <div className="setting-field">
                      <span>{label}</span>
                      <Select<string> label={label} value={v as string} onChange={(x) => edit((s) => { s.variables[spec.name] = x; })}
                        options={spec.options.map((o) => ({ value: o, label: o }))} />
                    </div>
                  </li>
                );
              }
              return (
                <li key={spec.name}>
                  <label className="setting-field">
                    <span>{label}</span>
                    <input value={v as string} maxLength={spec.type === "text" ? 200 : 12} spellCheck={spec.type === "text"} autoComplete="off"
                      aria-invalid={spec.type === "length" && !LENGTH_RE.test(v as string)}
                      onChange={(e) => edit((s) => { s.variables[spec.name] = e.target.value; })} />
                  </label>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="actions">
        <button type="submit" disabled={busy}><Icon icon={busy ? faSpinner : faFloppyDisk} spin={busy} /> {m.common.save}</button>
        <button type="button" className="secondary" disabled={busy} onClick={reset}><Icon icon={faRotateLeft} /> {t.reset}</button>
        {saved && <span className="saved-note"><Icon icon={faCheck} /> {t.saved}</span>}
      </div>
    </form>
  );
}
