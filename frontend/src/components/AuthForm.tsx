"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api-client";
import { Icon, faCircleExclamation, faSpinner } from "./icons";

/** Only same-site paths, so ?next= cannot bounce people to another site. */
function safeNext(next: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

export function AuthForm({ mode, intro }: { mode: "login" | "register"; intro?: string }) {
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
      if (err instanceof ApiError) {
        setErrors(err.messages);
        if (err.status === 429 && err.problem.retryAfterSeconds) setRetryAt(Date.now() + err.problem.retryAfterSeconds * 1000);
      } else {
        setErrors(["요청하지 못했습니다."]);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      {intro && <p className="muted">{intro}</p>}
      <input autoComplete="username" placeholder="사용자 이름" value={username} onChange={(e) => setUsername(e.target.value)} required />
      <input
        type="password"
        autoComplete={mode === "login" ? "current-password" : "new-password"}
        placeholder={mode === "login" ? "비밀번호" : "비밀번호 (8자 이상)"}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        required
      />
      {errors.length > 0 && (
        <ul className="error">{errors.map((m, i) => <li key={i}><Icon icon={faCircleExclamation} /> {m}</li>)}</ul>
      )}
      {blockedFor > 0 && <p className="error">{Math.floor(blockedFor / 60)}분 {blockedFor % 60}초 후에 다시 시도할 수 있습니다.</p>}
      {busy && mode === "login" && <p className="muted">로그인에 여러 번 실패하면 확인이 점점 늦어집니다.</p>}
      <button type="submit" disabled={busy || blockedFor > 0}>
        {busy && <Icon icon={faSpinner} spin />} {mode === "login" ? "로그인" : "가입"}
      </button>
    </form>
  );
}
