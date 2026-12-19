"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Icon, faCheck, faCircleExclamation, faSpinner } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";

export function PasswordForm() {
  const router = useRouter();
  const { m, errorText } = useI18n();
  const t = m.account.password;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setDone(false);
    if (next !== again) {
      setErrors([t.mismatch]);
      return;
    }
    setBusy(true);
    setErrors([]);
    try {
      await api("/api/me/password", { method: "PUT", json: { currentPassword: current, newPassword: next } });
      setCurrent("");
      setNext("");
      setAgain("");
      setDone(true);
      router.refresh(); // other devices were signed out
    } catch (err) {
      setErrors(errorText(err, m.common.saveFailed));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form method="post" noValidate className="security-box security-form password-form" onSubmit={submit}>
      <label>
        <span>{t.current}</span>
        <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
      </label>
      <label>
        <span>{t.new}</span>
        <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required />
      </label>
      <label>
        <span>{t.confirm}</span>
        <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
      </label>
      {errors.length > 0 && <ul className="error">{errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}</ul>}
      {done && <p className="success"><Icon icon={faCheck} /> {t.changed}</p>}
      <div className="actions">
        <button type="submit" disabled={busy}>{busy && <Icon icon={faSpinner} spin />} {t.submit}</button>
      </div>
    </form>
  );
}
