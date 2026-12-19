"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useI18n } from "@/i18n/client";
import { ApiError, api } from "@/lib/api-client";
import { Icon, faCircleExclamation, faSpinner } from "./icons";

/** Only same-site paths, so ?next= cannot bounce people to another site. */
function safeNext(next: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const { m, fmt, errorText } = useI18n();
  const router = useRouter();
  const params = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!retryAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [retryAt]);

  const blockedFor = retryAt ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors([]);
    try {
      await api(`/api/auth/${mode}`, { method: "POST", json: { username, password } });
      router.push(safeNext(params.get("next")));
      router.refresh();
    } catch (err) {
      setErrors(errorText(err, m.common.requestFailed));
      if (err instanceof ApiError && err.status === 429 && err.problem.retryAfterSeconds) {
        setRetryAt(Date.now() + err.problem.retryAfterSeconds * 1000);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <input autoComplete="username" placeholder={m.auth.username} value={username} onChange={(e) => setUsername(e.target.value)} required />
      <input
        type="password"
        autoComplete={mode === "login" ? "current-password" : "new-password"}
        placeholder={m.common.password}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        required
      />
      {errors.length > 0 && (
        <ul className="error">{errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}</ul>
      )}
      {blockedFor > 0 && <p className="error">{fmt(m.auth.retryIn, { min: Math.floor(blockedFor / 60), sec: blockedFor % 60 })}</p>}
      <button type="submit" disabled={busy || blockedFor > 0}>
        {busy && <Icon icon={faSpinner} spin />} {mode === "login" ? m.auth.login : m.auth.register}
      </button>
    </form>
  );
}
