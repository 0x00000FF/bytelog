"use client";

import { useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { Select } from "@/components/Select";
import { Icon, faCheck, faCircleExclamation, faFloppyDisk, faSpinner } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { siteSettingsSaved } from "./actions";
import { SiteIconSection } from "./SiteIconSection";

type PostPolicy = "admins" | "members";

interface SiteSettings {
  name: string;
  description: string;
  siteUrl: string | null;
  allowRegistration: boolean;
  postPolicy: PostPolicy;
  visitRetentionDays: number;
  requireEmailVerification: boolean;
}

/** The form's copy: numbers as typed, an empty URL as "". */
interface Draft extends Omit<SiteSettings, "siteUrl" | "visitRetentionDays"> {
  siteUrl: string;
  visitRetentionDays: string;
}

const toDraft = (s: SiteSettings): Draft => ({ ...s, requireEmailVerification: !!s.requireEmailVerification, siteUrl: s.siteUrl ?? "", visitRetentionDays: String(s.visitRetentionDays) });

export function SiteSettingsForm() {
  const { m, errorText } = useI18n();
  const t = m.site;
  const [d, setD] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api<SiteSettings>("/api/admin/settings/site").then((s) => setD(toDraft(s)), () => setLoadError(true));
  }, []);

  const edit = (patch: Partial<Draft>) => {
    setD((x) => (x ? { ...x, ...patch } : x));
    setSaved(false);
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!d) return;
    setBusy(true);
    setError(null);
    try {
      const s = await api<SiteSettings>("/api/admin/settings/site", {
        method: "PUT",
        json: {
          name: d.name.trim(),
          description: d.description.trim(),
          siteUrl: d.siteUrl.trim() || null,
          allowRegistration: d.allowRegistration,
          postPolicy: d.postPolicy,
          requireEmailVerification: d.requireEmailVerification,
          visitRetentionDays: Number(d.visitRetentionDays),
        },
      });
      setD(toDraft(s));
      await siteSettingsSaved();
      setSaved(true);
    } catch (err) {
      setError(errorText(err, m.common.saveFailed).join(" "));
    } finally {
      setBusy(false);
    }
  }

  const pending = !d && !loadError && <Loading />;

  return (
    <form method="post" noValidate className="settings-list site-settings" onSubmit={save}>
      {loadError && <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>}
      <section>
        <h2>{t.general}</h2>
        {d ? (
          <ul className="setting-rows">
            <li>
              <label className="setting-field">
                <span>{t.name}</span>
                <input name="name" value={d.name} onChange={(e) => edit({ name: e.target.value })} required maxLength={60} autoComplete="off" />
              </label>
            </li>
            <li>
              <label className="setting-field">
                <span>{t.description}</span>
                <textarea name="description" rows={3} value={d.description} onChange={(e) => edit({ description: e.target.value })} maxLength={300} />
              </label>
            </li>
            <li>
              <label className="setting-field">
                <span>{t.siteUrl}</span>
                <input name="siteUrl" type="url" value={d.siteUrl} onChange={(e) => edit({ siteUrl: e.target.value })} placeholder="https://" spellCheck={false} autoComplete="off" />
              </label>
            </li>
          </ul>
        ) : pending}
      </section>
      <SiteIconSection siteName={d?.name.trim() || "bytelog"} />
      <section>
        <h2>{t.members}</h2>
        {d ? (
          <ul className="setting-rows">
            <li>
              <label className="check">
                <input type="checkbox" name="allowRegistration" checked={d.allowRegistration} onChange={(e) => edit({ allowRegistration: e.target.checked })} /> {t.allowRegistration}
              </label>
            </li>
            <li>
              <label className="check">
                <input type="checkbox" name="requireEmailVerification" checked={d.requireEmailVerification}
                  onChange={(e) => edit({ requireEmailVerification: e.target.checked })} /> {t.requireEmailVerification}
              </label>
            </li>
            <li>
              <div className="setting-field">
                <span>{t.postPolicy}</span>
                <Select<PostPolicy>
                  className="post-policy"
                  label={t.postPolicy}
                  value={d.postPolicy}
                  onChange={(postPolicy) => edit({ postPolicy })}
                  options={(["admins", "members"] as const).map((p) => ({ value: p, label: t.policies[p] }))}
                />
              </div>
            </li>
          </ul>
        ) : pending}
      </section>
      <section>
        <h2>{t.visits}</h2>
        {d ? (
          <ul className="setting-rows">
            <li>
              <label className="setting-field">
                <span>{t.retention}</span>
                <span className="with-unit">
                  <input name="visitRetentionDays" type="number" inputMode="numeric" min={1} max={3650} required
                    value={d.visitRetentionDays} onChange={(e) => edit({ visitRetentionDays: e.target.value })} />
                  {t.days}
                </span>
              </label>
            </li>
          </ul>
        ) : pending}
      </section>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="actions">
        <button type="submit" disabled={!d || busy}>
          <Icon icon={busy ? faSpinner : faFloppyDisk} spin={busy} /> {m.common.save}
        </button>
        {saved && <span className="saved-note"><Icon icon={faCheck} /> {t.saved}</span>}
      </div>
    </form>
  );
}
