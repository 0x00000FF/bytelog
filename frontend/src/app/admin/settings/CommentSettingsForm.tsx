"use client";

import { useState } from "react";
import { ProviderIcon } from "@/components/ProviderIcon";
import { Icon, faCircleExclamation, faSpinner } from "@/components/icons";
import { ApiError, api } from "@/lib/api-client";

export interface CommentSettings {
  allowMembers: boolean;
  allowGuests: boolean;
  providers: { key: string; name: string; configured: boolean; enabled: boolean }[];
}

/** Who may comment: members, guests, and which SNS accounts (only configured ones can be enabled). */
export function CommentSettingsForm({ initial }: { initial: CommentSettings }) {
  const [s, setS] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      setS(await api<CommentSettings>("/api/admin/settings/comments", {
        method: "PUT",
        json: { allowMembers: s.allowMembers, allowGuests: s.allowGuests, providers: s.providers.filter((p) => p.enabled).map((p) => p.key) },
      }));
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "저장하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="settings-list" onSubmit={save}>
      <label><input type="checkbox" checked={s.allowMembers} onChange={(e) => setS({ ...s, allowMembers: e.target.checked })} /> 회원</label>
      <label><input type="checkbox" checked={s.allowGuests} onChange={(e) => setS({ ...s, allowGuests: e.target.checked })} /> 비회원 (이름·이메일)</label>
      {s.providers.map((p) => (
        <label key={p.key} className={p.configured ? "" : "disabled"}>
          <input type="checkbox" checked={p.enabled} disabled={!p.configured && !p.enabled}
            onChange={(e) => setS({ ...s, providers: s.providers.map((x) => (x.key === p.key ? { ...x, enabled: e.target.checked } : x)) })} />
          <ProviderIcon provider={p.key} /> {p.name}
          {!p.configured && <span className="muted"> — 키 없음</span>}
        </label>
      ))}
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="actions">
        {saved && <span className="muted">저장됨</span>}
        <button type="submit" disabled={busy}>{busy && <Icon icon={faSpinner} spin />} 저장</button>
      </div>
    </form>
  );
}
