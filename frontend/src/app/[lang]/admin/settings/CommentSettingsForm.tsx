"use client";

import { useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { ProviderIcon } from "@/components/ProviderIcon";
import { Icon, faCheck, faCircleExclamation, faCopy, faFloppyDisk, faKey, faSpinner, faTrash, faXmark } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import type { Messages } from "@/i18n/messages";
import { api } from "@/lib/api-client";
import { useConfirm } from "@/components/ConfirmDialog";
import { CaptchaSettingsForm } from "./CaptchaSettingsForm";
import "@/styles/sso.css";

/** `enabled`: offered for comments; `signIn`: offered for signing in to (and linking with) accounts. */
interface Provider { key: string; name: string; configured: boolean; enabled: boolean; clientId: string | null; signIn: boolean }

/** The generic OpenID Connect provider (null until set up). The secret never comes back. */
interface OidcSettings { displayName: string; issuer: string; scopes: string }

export interface CommentSettings {
  allowMembers: boolean;
  allowGuests: boolean;
  providers: Provider[];
  oidc: OidcSettings | null;
  /** Sign in with Apple's team and key ids (null until set up). The private key never comes back. */
  apple?: { teamId: string; keyId: string } | null;
  /** The guestbook is open (to the same people as comments). */
  guestbook: boolean;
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
        json: {
          allowMembers: next.allowMembers,
          allowGuests: next.allowGuests,
          providers: next.providers.filter((p) => p.enabled).map((p) => p.key),
          signIn: next.providers.filter((p) => p.signIn).map((p) => p.key),
          guestbook: next.guestbook,
        },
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
        <h2>{t.guestbook}</h2>
        {s ? (
          <ul className="setting-rows">
            <li><label className="check"><input type="checkbox" name="guestbook" checked={s.guestbook} onChange={(e) => saveToggles({ ...s, guestbook: e.target.checked })} /> {t.guestbookOpen}</label></li>
          </ul>
        ) : !error && <Loading />}
      </section>
      <CaptchaSettingsForm />
      <section>
        <h2>{t.sns}</h2>
        {s ? (
          <ul className="setting-rows">
            {s.providers.map((p) => {
              const toggle = (field: "enabled" | "signIn", on: boolean) =>
                saveToggles({ ...s, providers: s.providers.map((x) => (x.key === p.key ? { ...x, [field]: on } : x)) });
              const saved = (next: CommentSettings) => { setS(next); setEditing(null); };
              return (
                <li key={p.key} data-provider={p.key} className={p.configured ? undefined : "unconfigured"}>
                  <div className="provider-row">
                    <span className="provider-name">
                      <ProviderIcon provider={p.key} /> {providerName(m, p)}
                      {p.clientId && <code className="client-id" title={p.clientId}>{p.clientId}</code>}
                    </span>
                    <span className="provider-switches">
                      <label className="check">
                        <input type="checkbox" name="signIn" checked={p.signIn && p.configured} disabled={!p.configured}
                          onChange={(e) => toggle("signIn", e.target.checked)} /> {t.signIn}
                      </label>
                      <label className="check">
                        <input type="checkbox" name="comments" checked={p.enabled && p.configured} disabled={!p.configured}
                          onChange={(e) => toggle("enabled", e.target.checked)} /> {t.comments}
                      </label>
                    </span>
                    <button type="button" className="secondary small" aria-expanded={editing === p.key}
                      onClick={() => setEditing(editing === p.key ? null : p.key)}>
                      <Icon icon={faKey} /> {p.configured ? t.changeKey : t.setKey}
                    </button>
                  </div>
                  {editing === p.key && (p.key === "oidc"
                    ? <OidcEditor provider={p} settings={s.oidc} onClose={() => setEditing(null)} onSaved={saved} />
                    : p.key === "apple"
                      ? <AppleEditor provider={p} settings={s.apple ?? null} onClose={() => setEditing(null)} onSaved={saved} />
                      : <CredentialEditor provider={p} onClose={() => setEditing(null)} onSaved={saved} />)}
                </li>
              );
            })}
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
  const { m, fmt, errorText } = useI18n();
  const confirm = useConfirm();
  const t = m.admin.settings;

  async function run(fn: () => Promise<CommentSettings>) {
    setBusy(true);
    setError(null);
    try { onSaved(await fn()); } catch (e) { setError(errorText(e, m.common.saveFailed).join(" ")); } finally { setBusy(false); }
  }

  return (
    <form method="post" noValidate className="credential-editor" onSubmit={(e) => {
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
      <CallbackField provider={provider.key} />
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

/**
 * Sign in with Apple: the Services ID (Apple's client id), the developer team and key ids, and the
 * .p8 private key the server signs Apple's client secret with. The key is written once and never
 * shown again; leaving it empty keeps the stored one.
 */
function AppleEditor({ provider, settings, onClose, onSaved }: {
  provider: Provider; settings: { teamId: string; keyId: string } | null; onClose: () => void; onSaved: (s: CommentSettings) => void;
}) {
  const { m, fmt, errorText } = useI18n();
  const confirm = useConfirm();
  const t = m.admin.settings;
  const [servicesId, setServicesId] = useState(provider.clientId ?? "");
  const [teamId, setTeamId] = useState(settings?.teamId ?? "");
  const [keyId, setKeyId] = useState(settings?.keyId ?? "");
  const [privateKey, setPrivateKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<CommentSettings>) {
    setBusy(true);
    setError(null);
    try { onSaved(await fn()); } catch (e) { setError(errorText(e, m.common.saveFailed).join(" ")); } finally { setBusy(false); }
  }

  return (
    <form method="post" noValidate className="credential-editor" onSubmit={(e) => {
      e.preventDefault();
      void run(() => api<CommentSettings>("/api/admin/settings/apple", { method: "PUT", json: { servicesId, teamId, keyId, privateKey } }));
    }}>
      <label>
        <span>{t.apple.servicesId}</span>
        <input value={servicesId} onChange={(e) => setServicesId(e.target.value)} required autoComplete="off" spellCheck={false} placeholder="com.example.blog.signin" />
      </label>
      <label>
        <span>{t.apple.teamId}</span>
        <input value={teamId} onChange={(e) => setTeamId(e.target.value)} required maxLength={10} autoComplete="off" spellCheck={false} />
      </label>
      <label>
        <span>{t.apple.keyId}</span>
        <input value={keyId} onChange={(e) => setKeyId(e.target.value)} required maxLength={10} autoComplete="off" spellCheck={false} />
      </label>
      <label>
        <span>{t.apple.privateKey}</span>
        <textarea className="key-input" rows={5} value={privateKey} onChange={(e) => setPrivateKey(e.target.value)} spellCheck={false} autoComplete="off"
          required={!provider.configured} placeholder={provider.configured ? t.apple.keep : "-----BEGIN PRIVATE KEY-----"} />
      </label>
      <CallbackField provider={provider.key} />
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

/** The callback URL to register at the provider, with a copy button. */
function CallbackField({ provider }: { provider: string }) {
  const { m } = useI18n();
  const [copied, setCopied] = useState(false);
  const callback = `${window.location.origin}/api/auth/signin-${provider}`;
  return (
    <label>
      <span>{m.admin.settings.callbackUrl}</span>
      <span className="copy-field">
        <input name="callbackUrl" value={callback} readOnly onFocus={(e) => e.target.select()} />
        <button type="button" className="icon-button" aria-label={m.common.copy}
          onClick={() => navigator.clipboard.writeText(callback).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
          <Icon icon={copied ? faCheck : faCopy} />
        </button>
      </span>
    </label>
  );
}

/** The generic OpenID Connect provider: its name on the sign-in buttons, issuer, client and scopes. */
function OidcEditor({ provider, settings, onClose, onSaved }: {
  provider: Provider; settings: OidcSettings | null; onClose: () => void; onSaved: (s: CommentSettings) => void;
}) {
  const { m, fmt, errorText } = useI18n();
  const confirm = useConfirm();
  const t = m.admin.settings;
  const [displayName, setDisplayName] = useState(settings?.displayName ?? "");
  const [issuer, setIssuer] = useState(settings?.issuer ?? "");
  const [clientId, setClientId] = useState(provider.clientId ?? "");
  const [secret, setSecret] = useState("");
  const [scopes, setScopes] = useState(settings?.scopes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<CommentSettings>) {
    setBusy(true);
    setError(null);
    try { onSaved(await fn()); } catch (e) { setError(errorText(e, m.common.saveFailed).join(" ")); } finally { setBusy(false); }
  }

  return (
    <form method="post" noValidate className="credential-editor oidc-editor" onSubmit={(e) => {
      e.preventDefault();
      void run(() => api<CommentSettings>("/api/admin/settings/oidc", {
        method: "PUT", json: { displayName, issuer, clientId, clientSecret: secret, scopes },
      }));
    }}>
      <label>
        <span>{t.displayName}</span>
        <input name="displayName" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={40} autoComplete="off" />
      </label>
      <label>
        <span>{t.issuer}</span>
        <input name="issuer" type="url" value={issuer} onChange={(e) => setIssuer(e.target.value)} placeholder="https://"
          autoComplete="off" spellCheck={false} />
      </label>
      <label>
        <span>{t.clientId}</span>
        <input name="clientId" value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" spellCheck={false} />
      </label>
      <label>
        <span>{t.clientSecret}</span>
        <input name="clientSecret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)}
          placeholder={provider.configured ? "••••••••" : undefined} autoComplete="new-password" spellCheck={false} />
      </label>
      <label>
        <span>{t.scopes}</span>
        <input name="scopes" className="scopes-input" value={scopes} onChange={(e) => setScopes(e.target.value)}
          placeholder="openid profile email" autoComplete="off" spellCheck={false} />
      </label>
      <CallbackField provider="oidc" />
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="actions">
        <button type="submit" disabled={busy}><Icon icon={busy ? faSpinner : faFloppyDisk} spin={busy} /> {m.common.save}</button>
        {provider.configured && (
          <button type="button" className="secondary" disabled={busy}
            onClick={async () => (await confirm({ message: fmt(t.confirmDeleteKey, { name: providerName(m, provider) }), confirmLabel: m.common.delete, danger: true }))
              && run(() => api<CommentSettings>("/api/admin/settings/oidc", { method: "DELETE" }))}>
            <Icon icon={faTrash} /> {m.common.delete}
          </button>
        )}
        <button type="button" className="link-button" onClick={onClose}><Icon icon={faXmark} /> {m.common.close}</button>
      </div>
    </form>
  );
}
