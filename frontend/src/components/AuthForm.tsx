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
  const [step, setStep] = useState<"password" | "code">("password");
  const [code, setCode] = useState("");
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

  function failed(err: unknown) {
    setErrors(errorText(err, m.common.requestFailed));
    if (err instanceof ApiError && err.status === 429 && err.problem.retryAfterSeconds) {
      setRetryAt(Date.now() + err.problem.retryAfterSeconds * 1000);
    }
  }

  function signedIn() {
    router.push(safeNext(params.get("next")));
    router.refresh();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors([]);
    try {
      if (step === "code") {
        await api("/api/auth/login/2fa", { method: "POST", json: { code: code.trim() } });
        signedIn();
        return;
      }
      const res = await api<{ twoFactorRequired?: boolean }>(`/api/auth/${mode}`, { method: "POST", json: { username, password } });
      if (mode === "login" && res?.twoFactorRequired) {
        setStep("code");
        setCode("");
        return;
      }
      signedIn();
    } catch (err) {
      failed(err);
      if (err instanceof ApiError && err.problem.detail === "auth.2fa_expired") startOver();
    } finally {
      setBusy(false);
    }
  }

  function startOver() {
    setStep("password");
    setCode("");
    setPassword("");
  }

  return (
    <form noValidate className="auth-form" onSubmit={submit}>
      {step === "password" ? (
        <>
          <input autoComplete="username" placeholder={m.auth.username} value={username} onChange={(e) => setUsername(e.target.value)} required />
          <input
            type="password"
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            placeholder={m.common.password}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </>
      ) : (
        <input
          name="code"
          autoComplete="one-time-code"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={m.auth.twoFactor.code}
          aria-label={m.auth.twoFactor.code}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          maxLength={32}
          autoFocus
          required
        />
      )}
      {errors.length > 0 && (
        <ul className="error">{errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}</ul>
      )}
      {blockedFor > 0 && <p className="error">{fmt(m.auth.retryIn, { min: Math.floor(blockedFor / 60), sec: blockedFor % 60 })}</p>}
      <div className="auth-actions">
        <button type="submit" disabled={busy || blockedFor > 0}>
          {busy && <Icon icon={faSpinner} spin />} {step === "code" ? m.auth.twoFactor.verify : mode === "login" ? m.auth.login : m.auth.register}
        </button>
        {step === "code" && (
          <button type="button" className="link-button" disabled={busy} onClick={() => { setErrors([]); startOver(); }}>
            {m.auth.twoFactor.back}
          </button>
        )}
      </div>
    </form>
  );
}
