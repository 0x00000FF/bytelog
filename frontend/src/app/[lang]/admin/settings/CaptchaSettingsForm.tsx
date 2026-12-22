"use client";

import { useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { Select } from "@/components/Select";
import { useConfirm } from "@/components/ConfirmDialog";
import { Icon, faCircleExclamation, faFloppyDisk, faKey, faSpinner, faTrash, faXmark } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";

type Provider = "turnstile" | "hcaptcha" | "recaptcha";
type Choice = "none" | Provider;

/** A provider's keys: the site key comes back, the secret never does. */
interface CaptchaKey { provider: Provider; configured: boolean; siteKey: string | null }

interface CaptchaSettings { provider: Choice; comments: boolean; guestbook: boolean; keys: CaptchaKey[] }

const NAMES: Record<Provider, string> = { turnstile: "Cloudflare Turnstile", hcaptcha: "hCaptcha", recaptcha: "Google reCAPTCHA" };

/** The challenge guests answer before writing, where it is asked, and each provider's keys. Changes save as they're made. */
export function CaptchaSettingsForm() {
  const { m, errorText } = useI18n();
  const t = m.admin.settings.captcha;
  const [s, setS] = useState<CaptchaSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Provider | null>(null);

  useEffect(() => {
    api<CaptchaSettings>("/api/admin/settings/captcha").then(setS, () => setError(m.common.loadFailed));
  }, [m]);

  async function save(next: CaptchaSettings) {
    const previous = s;
    setS(next);
    setError(null);
    try {
      setS(await api<CaptchaSettings>("/api/admin/settings/captcha", {
        method: "PUT", json: { provider: next.provider, comments: next.comments, guestbook: next.guestbook },
      }));
    } catch (e) {
      setS(previous);
      setError(errorText(e, m.common.saveFailed).join(" "));
    }
  }

  const configured = (p: Provider) => !!s?.keys.find((k) => k.provider === p)?.configured;
  const off = !s || s.provider === "none";

  return (
    <section className="captcha-settings">
      <h2>{t.title}</h2>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      {s ? (
        <ul className="setting-rows">
          <li className="captcha-choice">
            <Select<Choice> label={t.provider} value={s.provider}
              options={[
                { value: "none", label: t.none },
                ...(Object.keys(NAMES) as Provider[]).map((p) => ({ value: p, label: NAMES[p], disabled: !configured(p) })),
              ]}
              onChange={(provider) => void save({ ...s, provider })} />
            <span className="provider-switches">
              <label className="check">
                <input type="checkbox" name="captchaComments" checked={s.comments} disabled={off}
                  onChange={(e) => void save({ ...s, comments: e.target.checked })} /> {t.comments}
              </label>
              <label className="check">
                <input type="checkbox" name="captchaGuestbook" checked={s.guestbook} disabled={off}
                  onChange={(e) => void save({ ...s, guestbook: e.target.checked })} /> {t.guestbook}
              </label>
            </span>
          </li>
          {s.keys.map((k) => (
            <li key={k.provider} data-captcha={k.provider} className={k.configured ? undefined : "unconfigured"}>
              <div className="provider-row">
                <span className="provider-name">
                  {NAMES[k.provider]}
                  {k.siteKey && <code className="client-id" title={k.siteKey}>{k.siteKey}</code>}
                </span>
                <button type="button" className="secondary small" aria-expanded={editing === k.provider}
                  onClick={() => setEditing(editing === k.provider ? null : k.provider)}>
                  <Icon icon={faKey} /> {k.configured ? m.admin.settings.changeKey : m.admin.settings.setKey}
                </button>
              </div>
              {editing === k.provider && (
                <KeyEditor captchaKey={k} onClose={() => setEditing(null)} onSaved={(next) => { setS(next); setEditing(null); }} />
              )}
            </li>
          ))}
        </ul>
      ) : !error && <Loading />}
    </section>
  );
}

function KeyEditor({ captchaKey, onClose, onSaved }: {
  captchaKey: CaptchaKey; onClose: () => void; onSaved: (s: CaptchaSettings) => void;
}) {
  const { m, fmt, errorText } = useI18n();
  const confirm = useConfirm();
  const t = m.admin.settings.captcha;
  const [siteKey, setSiteKey] = useState(captchaKey.siteKey ?? "");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = `/api/admin/settings/captcha/${captchaKey.provider}/key`;

  async function run(fn: () => Promise<CaptchaSettings>) {
    setBusy(true);
    setError(null);
    try { onSaved(await fn()); } catch (e) { setError(errorText(e, m.common.saveFailed).join(" ")); } finally { setBusy(false); }
  }

  return (
    <form method="post" noValidate className="credential-editor" onSubmit={(e) => {
      e.preventDefault();
      void run(() => api<CaptchaSettings>(path, { method: "PUT", json: { siteKey, secret } }));
    }}>
      <label>
        <span>{t.siteKey}</span>
        <input name="siteKey" value={siteKey} onChange={(e) => setSiteKey(e.target.value)} required autoComplete="off" spellCheck={false} />
      </label>
      <label>
        <span>{t.secret}</span>
        <input name="secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} required={!captchaKey.configured}
          placeholder={captchaKey.configured ? "••••••••" : undefined} autoComplete="new-password" spellCheck={false} />
      </label>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="actions">
        <button type="submit" disabled={busy}><Icon icon={busy ? faSpinner : faFloppyDisk} spin={busy} /> {m.common.save}</button>
        {captchaKey.configured && (
          <button type="button" className="secondary" disabled={busy}
            onClick={async () => (await confirm({ message: fmt(m.admin.settings.confirmDeleteKey, { name: NAMES[captchaKey.provider] }), confirmLabel: m.common.delete, danger: true }))
              && run(() => api<CaptchaSettings>(path, { method: "DELETE" }))}>
            <Icon icon={faTrash} /> {m.common.delete}
          </button>
        )}
        <button type="button" className="link-button" onClick={onClose}><Icon icon={faXmark} /> {m.common.close}</button>
      </div>
    </form>
  );
}
