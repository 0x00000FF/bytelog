"use client";

import { useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { ProviderIcon } from "@/components/ProviderIcon";
import { Icon, faCheck, faCircleExclamation, faCopy, faFloppyDisk, faKey, faSpinner, faTrash, faXmark } from "@/components/icons";
import { ApiError, api } from "@/lib/api-client";

interface Provider { key: string; name: string; configured: boolean; enabled: boolean; clientId: string | null }

export interface CommentSettings {
  allowMembers: boolean;
  allowGuests: boolean;
  providers: Provider[];
}

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.messages.join(" ") : fallback);

/** Who may comment, and the OAuth apps behind each SNS sign-in. Toggles save as they change. */
export function CommentSettingsForm() {
  const [s, setS] = useState<CommentSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  useEffect(() => {
    api<CommentSettings>("/api/admin/settings/comments").then(setS, () => setError("불러오지 못했습니다."));
  }, []);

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
      setError(message(e, "저장하지 못했습니다."));
    }
  }

  return (
    <div className="settings-list">
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <section>
        <h2>계정</h2>
        {s ? (
          <ul className="setting-rows">
            <li><label className="check"><input type="checkbox" checked={s.allowMembers} onChange={(e) => saveToggles({ ...s, allowMembers: e.target.checked })} /> 회원</label></li>
            <li><label className="check"><input type="checkbox" checked={s.allowGuests} onChange={(e) => saveToggles({ ...s, allowGuests: e.target.checked })} /> 비회원</label></li>
          </ul>
        ) : !error && <Loading />}
      </section>
      <section>
        <h2>SNS</h2>
        {s ? (
          <ul className="setting-rows">
            {s.providers.map((p) => (
              <li key={p.key} className={p.configured ? undefined : "unconfigured"}>
                <div className="setting-row">
                  <label className="check">
                    <input type="checkbox" checked={p.enabled && p.configured} disabled={!p.configured}
                      onChange={(e) => saveToggles({ ...s, providers: s.providers.map((x) => (x.key === p.key ? { ...x, enabled: e.target.checked } : x)) })} />
                    <ProviderIcon provider={p.key} /> {p.name}
                  </label>
                  {p.clientId && <code className="client-id" title={p.clientId}>{p.clientId}</code>}
                  <button type="button" className="secondary small" aria-expanded={editing === p.key}
                    onClick={() => setEditing(editing === p.key ? null : p.key)}>
                    <Icon icon={faKey} /> {p.configured ? "키 변경" : "키 입력"}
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
  const callback = `${window.location.origin}/api/auth/signin-${provider.key}`;

  async function run(fn: () => Promise<CommentSettings>) {
    setBusy(true);
    setError(null);
    try { onSaved(await fn()); } catch (e) { setError(message(e, "저장하지 못했습니다.")); } finally { setBusy(false); }
  }

  return (
    <form className="credential-editor" onSubmit={(e) => {
      e.preventDefault();
      void run(() => api<CommentSettings>(`/api/admin/settings/oauth/${provider.key}`, { method: "PUT", json: { clientId, clientSecret: secret } }));
    }}>
      <label>
        <span>Client ID</span>
        <input value={clientId} onChange={(e) => setClientId(e.target.value)} required autoComplete="off" spellCheck={false} />
      </label>
      <label>
        <span>Client Secret</span>
        <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} required={!provider.configured}
          placeholder={provider.configured ? "••••••••" : undefined} autoComplete="new-password" spellCheck={false} />
      </label>
      <label>
        <span>Callback URL</span>
        <span className="copy-field">
          <input value={callback} readOnly onFocus={(e) => e.target.select()} />
          <button type="button" className="icon-button" aria-label="복사"
            onClick={() => navigator.clipboard.writeText(callback).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
            <Icon icon={copied ? faCheck : faCopy} />
          </button>
        </span>
      </label>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="actions">
        <button type="submit" disabled={busy}><Icon icon={busy ? faSpinner : faFloppyDisk} spin={busy} /> 저장</button>
        {provider.configured && (
          <button type="button" className="secondary" disabled={busy}
            onClick={() => confirm(`${provider.name} 키를 삭제할까요?`)
              && run(() => api<CommentSettings>(`/api/admin/settings/oauth/${provider.key}`, { method: "DELETE" }))}>
            <Icon icon={faTrash} /> 삭제
          </button>
        )}
        <button type="button" className="link-button" onClick={onClose}><Icon icon={faXmark} /> 닫기</button>
      </div>
    </form>
  );
}
