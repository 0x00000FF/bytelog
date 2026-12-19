"use client";

import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Loading } from "@/components/Loading";
import { Select } from "@/components/Select";
import { Icon, faCheck, faCircleExclamation, faFloppyDisk, faKey, faPaperPlane, faSpinner, faTrash } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import "@/styles/account-auth.css";

type Security = "none" | "starttls" | "tls";
const SECURITIES: Security[] = ["none", "starttls", "tls"];

/** GET /api/admin/settings/mail. The password is never sent back: only whether one is set. */
interface MailSettings {
  configured: boolean;
  host: string | null;
  port: number;
  security: Security;
  username: string | null;
  passwordSet: boolean;
  fromAddress: string | null;
  fromName: string | null;
}

interface Draft {
  host: string;
  port: string;
  security: Security;
  username: string;
  fromAddress: string;
  fromName: string;
}

const toDraft = (s: MailSettings): Draft => ({
  host: s.host ?? "",
  port: String(s.port),
  security: SECURITIES.includes(s.security) ? s.security : "starttls",
  username: s.username ?? "",
  fromAddress: s.fromAddress ?? "",
  fromName: s.fromName ?? "",
});

const ENDPOINT = "/api/admin/settings/mail";

export function MailSettingsForm() {
  const { m, errorText } = useI18n();
  const t = m.site.mail;
  const confirm = useConfirm();
  const [s, setS] = useState<MailSettings | null>(null);
  const [d, setD] = useState<Draft | null>(null);
  const [password, setPassword] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "remove" | "test" | null>(null);
  const [saved, setSaved] = useState(false);
  const [to, setTo] = useState("");
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);

  const apply = (x: MailSettings) => {
    setS(x);
    setD(toDraft(x));
    setPassword("");
  };

  useEffect(() => {
    api<MailSettings>(ENDPOINT).then(apply, () => setLoadError(true));
  }, []);

  const edit = (patch: Partial<Draft>) => {
    setD((x) => (x ? { ...x, ...patch } : x));
    setSaved(false);
    setTest(null);
  };

  const original = s && toDraft(s);
  const dirty = !!d && !!original && (password !== "" || (Object.keys(d) as (keyof Draft)[]).some((k) => d[k] !== original[k]));

  async function put(newPassword: string | null, kind: "save" | "remove") {
    if (!d) return;
    setBusy(kind);
    setError(null);
    setTest(null);
    try {
      apply(await api<MailSettings>(ENDPOINT, {
        method: "PUT",
        json: {
          host: d.host.trim() || null,
          port: Number(d.port),
          security: d.security,
          username: d.username.trim() || null,
          password: newPassword,
          fromAddress: d.fromAddress.trim() || null,
          fromName: d.fromName.trim() || null,
        },
      }));
      setSaved(true);
    } catch (err) {
      setError(errorText(err, m.common.saveFailed).join(" "));
    } finally {
      setBusy(null);
    }
  }

  async function sendTest(e: React.FormEvent) {
    e.preventDefault();
    setBusy("test");
    setTest(null);
    try {
      await api(`${ENDPOINT}/test`, { method: "POST", json: { to: to.trim() } });
      setTest({ ok: true, text: t.sent });
    } catch (err) {
      setTest({ ok: false, text: errorText(err, t.sendFailed).join(" ") });
    } finally {
      setBusy(null);
    }
  }

  const pending = !d && !loadError && <Loading />;
  const spin = (kind: "save" | "remove" | "test", icon: typeof faKey) => <Icon icon={busy === kind ? faSpinner : icon} spin={busy === kind} />;

  return (
    <div className="mail-settings-page">
      <form method="post" noValidate className="settings-list site-settings mail-settings"
        onSubmit={(e) => { e.preventDefault(); void put(password || null, "save"); }}>
        {loadError && <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>}
        <section>
          <h2>{t.server}</h2>
          {d && s ? (
            <ul className="setting-rows">
              <li>
                <label className="setting-field">
                  <span>{t.host}</span>
                  <input name="host" value={d.host} onChange={(e) => edit({ host: e.target.value })} placeholder="smtp.example.com" spellCheck={false} autoComplete="off" />
                </label>
              </li>
              <li>
                <label className="setting-field">
                  <span>{t.port}</span>
                  <input name="port" className="port-input" type="number" inputMode="numeric" min={1} max={65535} value={d.port} onChange={(e) => edit({ port: e.target.value })} />
                </label>
              </li>
              <li>
                <div className="setting-field">
                  <span>{t.security}</span>
                  <Select<Security>
                    className="mail-security"
                    label={t.security}
                    value={d.security}
                    onChange={(security) => edit({ security })}
                    options={SECURITIES.map((x) => ({ value: x, label: t.securities[x] }))}
                  />
                </div>
              </li>
              <li>
                <label className="setting-field">
                  <span>{t.username}</span>
                  <input name="smtpUsername" value={d.username} onChange={(e) => edit({ username: e.target.value })} spellCheck={false} autoComplete="off" />
                </label>
              </li>
              <li>
                <div className="setting-field">
                  <span>{t.password}</span>
                  <span className={`key-state${s.passwordSet ? " set" : ""}`}>
                    <Icon icon={s.passwordSet ? faCheck : faKey} /> {s.passwordSet ? t.passwordSet : t.passwordNotSet}
                  </span>
                </div>
              </li>
              <li>
                <label className="setting-field">
                  <span>{t.newPassword}</span>
                  <span className="key-field">
                    <input name="smtpPassword" type="password" value={password} onChange={(e) => { setPassword(e.target.value); setSaved(false); setTest(null); }}
                      placeholder={s.passwordSet ? "••••••••" : undefined} autoComplete="new-password" spellCheck={false} />
                    {s.passwordSet && (
                      <button type="button" className="secondary" disabled={!!busy}
                        onClick={async () => {
                          if (await confirm({ message: t.confirmRemovePassword, confirmLabel: m.common.delete, danger: true })) void put("", "remove");
                        }}>
                        {spin("remove", faTrash)} {t.removePassword}
                      </button>
                    )}
                  </span>
                </label>
              </li>
            </ul>
          ) : pending}
        </section>
        <section>
          <h2>{t.sender}</h2>
          {d ? (
            <ul className="setting-rows">
              <li>
                <label className="setting-field">
                  <span>{t.fromAddress}</span>
                  <input name="fromAddress" type="email" value={d.fromAddress} onChange={(e) => edit({ fromAddress: e.target.value })} placeholder="blog@example.com" spellCheck={false} autoComplete="off" />
                </label>
              </li>
              <li>
                <label className="setting-field">
                  <span>{t.fromName}</span>
                  <input name="fromName" value={d.fromName} onChange={(e) => edit({ fromName: e.target.value })} maxLength={100} autoComplete="off" />
                </label>
              </li>
            </ul>
          ) : pending}
        </section>
        {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
        <div className="actions">
          <button type="submit" disabled={!d || !!busy}>{spin("save", faFloppyDisk)} {m.common.save}</button>
          {saved && !dirty && <span className="saved-note"><Icon icon={faCheck} /> {m.site.saved}</span>}
        </div>
      </form>

      <form method="post" noValidate className="settings-list site-settings mail-test" onSubmit={sendTest}>
        <section>
          <h2>{t.test}</h2>
          <ul className="setting-rows">
            <li>
              <label className="setting-field">
                <span>{t.to}</span>
                <span className="key-field">
                  <input name="to" type="email" value={to} onChange={(e) => { setTo(e.target.value); setTest(null); }} spellCheck={false} autoComplete="off" />
                  <button type="submit" className="secondary" disabled={!s?.configured || dirty || !!busy}>
                    {spin("test", faPaperPlane)} {busy === "test" ? t.sending : t.send}
                  </button>
                </span>
              </label>
            </li>
          </ul>
        </section>
        {test && (
          <p className={`test-result ${test.ok ? "ok" : "fail"}`} role="status">
            <Icon icon={test.ok ? faCheck : faCircleExclamation} /> {test.text}
          </p>
        )}
      </form>
    </div>
  );
}
