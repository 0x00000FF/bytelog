"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faCheck, faCircleExclamation } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { ApiError, api } from "@/lib/api-client";
import "@/styles/account-auth.css";

type Result = { ok: true; email: string } | { ok: false; error: unknown };

// A token works once: one call per token, even when the effect runs twice (Strict Mode) or the page remounts.
const calls = new Map<string, Promise<Result>>();

function verify(token: string): Promise<Result> {
  let call = calls.get(token);
  if (!call) {
    call = api<{ email: string }>("/api/auth/verify-email", { method: "POST", json: { token } })
      .then((r): Result => ({ ok: true, email: r.email }), (error: unknown): Result => ({ ok: false, error }));
    calls.set(token, call);
  }
  return call;
}

export function VerifyEmail() {
  const { m, errorText } = useI18n();
  const t = m.auth.verifyEmail;
  const router = useRouter();
  const token = useSearchParams().get("token")?.trim() ?? "";
  const [result, setResult] = useState<{ token: string; result: Result } | null>(null);

  useEffect(() => {
    if (!token) return;
    let live = true;
    verify(token).then((r) => {
      if (!live) return;
      setResult({ token, result: r });
      if (r.ok) router.refresh(); // a signed-in visitor's "must verify" state changes
    });
    return () => { live = false; };
  }, [token, router]);

  if (!token) return <p className="error verify-result"><Icon icon={faCircleExclamation} /> {m.errors["email.token_invalid"]}</p>;
  const r = result?.token === token ? result.result : null;
  if (!r) return <Loading />;

  if (r.ok) {
    return (
      <div className="verify-email">
        <p className="success verify-result" role="status"><Icon icon={faCheck} /> {t.confirmed}</p>
        <p className="verify-address">{r.email}</p>
        <p className="verify-links">
          <Link href="/me/security">{t.toAccount}</Link>
          <Link href="/">{t.home}</Link>
        </p>
      </div>
    );
  }

  const expired = r.error instanceof ApiError && r.error.problem.detail === "email.token_expired";
  return (
    <div className="verify-email">
      <ul className="error verify-result" role="alert">
        {errorText(r.error, m.common.requestFailed).map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}
      </ul>
      <p className="verify-links">
        {expired && <Link href="/me/security">{t.resend}</Link>}
        <Link href="/">{t.home}</Link>
      </p>
    </div>
  );
}
