"use client";

import { useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { ProviderIcon } from "@/components/ProviderIcon";
import { Icon, faCheck, faCircleExclamation, faCopy, faFloppyDisk, faKey, faSpinner, faTrash, faXmark } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import type { Messages } from "@/i18n/messages";
import { api } from "@/lib/api-client";
import { useConfirm } from "@/components/ConfirmDialog";

interface Provider { key: string; name: string; configured: boolean; enabled: boolean; clientId: string | null }

export interface CommentSettings {
  allowMembers: boolean;
  allowGuests: boolean;
  providers: Provider[];
}

/** The SNS name in the page's language; the server's name for providers the pack doesn't know. */
const providerName = (m: Messages, p: Provider) => (m.common.providers as Record<string, string>)[p.key] ?? p.name;

/** Who may comment, and the OAuth apps behind each SNS sign-in. Toggles save as they change. */
export function CommentSettingsForm() {
  const { m, errorText } = useI18n();
  const t = m.admin.settings;
  const [s, setS] = useState<CommentSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  useEffect(() => {
    api<CommentSettings>("/api/admin/settings/comments").then(setS, () => setError(m.common.loadFailed));
  }, [m]);

  async function saveToggles(next: CommentSettings) {
    const previous = s;
    setS(next);
    setError(null);
    try {
      setS(await api<CommentSettings>("/api/admin/settings/comments", {
        method: "PUT",
        json: { allowMembers: next.allowMembers, allowGuests: next.allowGuests, providers: next.providers.filter((p) => p.enabled).map((p) => p.key) },
      }));
    } catch (e) {
      setS(previous);
      setError(errorText(e, m.common.saveFailed).join(" "));
    }
  }

  return (
    <div className="settings-list">
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <section>
        <h2>{t.accounts}</h2>
        {s ? (
          <ul className="setting-rows">
            <li><label className="check"><input type="checkbox" checked={s.allowMembers} onChange={(e) => saveToggles({ ...s, allowMembers: e.target.checked })} /> {m.common.member}</label></li>
            <li><label className="check"><input type="checkbox" checked={s.allowGuests} onChange={(e) => saveToggles({ ...s, allowGuests: e.target.checked })} /> {m.common.guest}</label></li>
          </ul>
        ) : !error && <Loading />}
      </section>
      <section>
        <h2>{t.sns}</h2>
        {s ? (
          <ul className="setting-rows">
            {s.providers.map((p) => (
              <li key={p.key} className={p.configured ? undefined : "unconfigured"}>
                <div className="setting-row">
                  <label className="check">
                    <input type="checkbox" checked={p.enabled && p.configured} disabled={!p.configured}
                      onChange={(e) => saveToggles({ ...s, providers: s.providers.map((x) => (x.key === p.key ? { ...x, enabled: e.target.checked } : x)) })} />
                    <ProviderIcon provider={p.key} /> {providerName(m, p)}
                  </label>
                  {p.clientId && <code className="client-id" title={p.clientId}>{p.clientId}</code>}
                  <button type="button" className="secondary small" aria-expanded={editing === p.key}
                    onClick={() => setEditing(editing === p.key ? null : p.key)}>
                    <Icon icon={faKey} /> {p.configured ? t.changeKey : t.setKey}
                  </button>
                </div>
                {editing === p.key && (
                  <CredentialEditor provider={p} onClose={() => setEditing(null)} onSaved={(next) => { setS(next); setEditing(null); }} />
                )}
              </li>
            ))}
          </ul>
        ) : !error && <Loading />}
      </section>
    </div>
  );
}

function CredentialEditor({ provider, onClose, onSaved }: {
  provider: Provider; onClose: () => void; onSaved: (s: CommentSettings) => void;
}) {
  const [clientId, setClientId] = useState(provider.clientId ?? "");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { m, fmt, errorText } = useI18n();
  const confirm = useConfirm();
  const t = m.admin.settings;
  const callback = `${window.location.origin}/api/auth/signin-${provider.key}`;

  async function run(fn: () => Promise<CommentSettings>) {
    setBusy(true);
    setError(null);
    try { onSaved(await fn()); } catch (e) { setError(errorText(e, m.common.saveFailed).join(" ")); } finally { setBusy(false); }
  }

  return (
    <form noValidate className="credential-editor" onSubmit={(e) => {
      e.preventDefault();
      void run(() => api<CommentSettings>(`/api/admin/settings/oauth/${provider.key}`, { method: "PUT", json: { clientId, clientSecret: secret } }));
    }}>
      <label>
        <span>{t.clientId}</span>
        <input value={clientId} onChange={(e) => setClientId(e.target.value)} required autoComplete="off" spellCheck={false} />
      </label>
      <label>
        <span>{t.clientSecret}</span>
        <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} required={!provider.configured}
          placeholder={provider.configured ? "••••••••" : undefined} autoComplete="new-password" spellCheck={false} />
      </label>
      <label>
        <span>{t.callbackUrl}</span>
        <span className="copy-field">
          <input value={callback} readOnly onFocus={(e) => e.target.select()} />
          <button type="button" className="icon-button" aria-label={m.common.copy}
            onClick={() => navigator.clipboard.writeText(callback).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
            <Icon icon={copied ? faCheck : faCopy} />
          </button>
        </span>
      </label>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="actions">
        <button type="submit" disabled={busy}><Icon icon={busy ? faSpinner : faFloppyDisk} spin={busy} /> {m.common.save}</button>
        {provider.configured && (
          <button type="button" className="secondary" disabled={busy}
            onClick={async () => (await confirm({ message: fmt(t.confirmDeleteKey, { name: providerName(m, provider) }), confirmLabel: m.common.delete, danger: true }))
              && run(() => api<CommentSettings>(`/api/admin/settings/oauth/${provider.key}`, { method: "DELETE" }))}>
            <Icon icon={faTrash} /> {m.common.delete}
          </button>
        )}
        <button type="button" className="link-button" onClick={onClose}><Icon icon={faXmark} /> {m.common.close}</button>
      </div>
    </form>
  );
}
