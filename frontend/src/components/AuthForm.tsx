"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "@/i18n/client";
import { ApiError, api } from "@/lib/api-client";
import { collectFingerprint } from "@/lib/fingerprint";
import { conditionalMediationAvailable, getPasskey, isCeremonyCancelled, passkeysSupported, type PasskeyFlow } from "@/lib/webauthn";
import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";
import {
  Icon, faArrowLeft, faCheck, faCircleExclamation, faEnvelope, faEye, faEyeSlash, faFingerprint, faHourglassHalf, faKey,
  faLock, faRightToBracket, faShieldHalved, faSpinner, faUser, faUserPlus,
} from "./icons";

/** Only same-site paths, so ?next= cannot bounce people to another site. */
function safeNext(next: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

const noSubscribe = () => () => {};
/** False on the server and in browsers without WebAuthn, so the passkey buttons only appear where they work. */
const usePasskeys = () => useSyncExternalStore(noSubscribe, passkeysSupported, () => false);

interface LoginAnswer {
  twoFactorRequired?: boolean;
  passkey?: boolean;
}

/** Signs in with a passkey: options → the browser's dialog → the assertion back to the API. */
async function passkeyCeremony(optionsUrl: string, finishUrl: string, signal?: AbortSignal, conditional = false) {
  const flow = await api<PasskeyFlow>(optionsUrl, { method: "POST", signal });
  const credential = await getPasskey(flow.options, { signal, conditional });
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  return () => collectFingerprint().then((client) => api(finishUrl, { method: "POST", json: { flowId: flow.flowId, credential, client } }));
}

/**
 * The sign-in or sign-up card. `alternatives` (SNS buttons) appear under "or" with the passkey button;
 * `notice` sits above the form (e.g. an SNS sign-in that failed); `footer` links to the other page.
 */
export function AuthForm({ mode, requireEmail = false, alternatives, notice, footer }: {
  mode: "login" | "register";
  requireEmail?: boolean;
  alternatives?: React.ReactNode;
  notice?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const { m, fmt, errorText } = useI18n();
  const router = useRouter();
  const params = useSearchParams();
  const passkeys = usePasskeys();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [reveal, setReveal] = useState(false);
  // An SNS/SSO sign-in to an account with two-step verification comes back on the code step.
  const afterSso = mode === "login" && params.get("step") === "2fa";
  const [step, setStep] = useState<"password" | "code">(afterSso ? "code" : "password");
  const [secondPasskey, setSecondPasskey] = useState(afterSso && params.get("passkey") === "1");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // The background passkey request behind the username field's autofill; aborted before any other attempt.
  const conditional = useRef<AbortController | null>(null);
  const [conditionalRun, setConditionalRun] = useState(0);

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

  function stopConditional() {
    conditional.current?.abort();
    conditional.current = null;
  }

  const finishConditional = useEffectEvent(async (finish: () => Promise<unknown>) => {
    setBusy(true);
    setErrors([]);
    try {
      await finish();
      signedIn();
    } catch (err) {
      failed(err);
      setConditionalRun((n) => n + 1);
    } finally {
      setBusy(false);
    }
  });
  const conditionalFailed = useEffectEvent((err: unknown) => failed(err));

  useEffect(() => {
    if (mode !== "login" || step !== "password") return;
    const ctrl = new AbortController();
    conditional.current = ctrl;
    void (async () => {
      if (!passkeysSupported() || !(await conditionalMediationAvailable()) || ctrl.signal.aborted) return;
      try {
        const finish = await passkeyCeremony("/api/auth/passkey/options", "/api/auth/passkey", ctrl.signal, true);
        if (conditional.current === ctrl) conditional.current = null;
        await finishConditional(finish);
      } catch (err) {
        if (!ctrl.signal.aborted && !isCeremonyCancelled(err)) conditionalFailed(err);
      }
    })();
    return () => ctrl.abort();
  }, [mode, step, conditionalRun]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    stopConditional();
    setBusy(true);
    setErrors([]);
    try {
      if (step === "code") {
        await api("/api/auth/login/2fa", { method: "POST", json: { code: code.trim(), client: await collectFingerprint() } });
        signedIn();
        return;
      }
      if (mode === "register") {
        const address = email.trim();
        await api("/api/auth/register", { method: "POST", json: { username, password, ...(address ? { email: address } : {}) } });
        if (address) {
          setSent(true);
          await new Promise((r) => setTimeout(r, 1600));
        }
        signedIn();
        return;
      }
      const res = await api<LoginAnswer>("/api/auth/login", { method: "POST", json: { username, password, client: await collectFingerprint() } });
      if (res?.twoFactorRequired) {
        setStep("code");
        setSecondPasskey(!!res.passkey);
        setCode("");
        return;
      }
      signedIn();
    } catch (err) {
      failed(err);
      if (err instanceof ApiError && err.problem.detail === "auth.2fa_expired") startOver();
      else if (step === "password") setConditionalRun((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  /** The passkey button: passwordless on the first step, the second factor on the code step. */
  async function withPasskey() {
    stopConditional();
    setBusy(true);
    setErrors([]);
    try {
      const finish = step === "code"
        ? await passkeyCeremony("/api/auth/login/2fa/passkey/options", "/api/auth/login/2fa/passkey")
        : await passkeyCeremony("/api/auth/passkey/options", "/api/auth/passkey");
      await finish();
      signedIn();
    } catch (err) {
      if (!isCeremonyCancelled(err)) {
        failed(err);
        if (err instanceof ApiError && err.problem.detail === "auth.2fa_expired") startOver();
      }
      if (step === "password") setConditionalRun((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  function startOver() {
    setStep("password");
    setSecondPasskey(false);
    setCode("");
    setPassword("");
    if (params.get("step")) {
      const next = params.get("next");
      router.replace(next ? `/login?next=${encodeURIComponent(safeNext(next))}` : "/login");
    }
  }

  const title = step === "code" ? m.auth.twoFactor.title : mode === "login" ? m.auth.login : m.auth.register;
  const showAlternatives = step === "password" && (mode === "login" ? passkeys || !!alternatives : !!alternatives);

  return (
    <div className="auth-panel">
      <header className="auth-head">
        <span className="auth-emblem" aria-hidden="true">
          <Icon icon={step === "code" ? faShieldHalved : mode === "login" ? faRightToBracket : faUserPlus} />
        </span>
        <h1>{title}</h1>
      </header>

      {notice}
      {errors.length > 0 && (
        <div className="auth-alert auth-error" role="alert">
          <Icon icon={faCircleExclamation} />
          <ul>{errors.map((msg, i) => <li key={i}>{msg}</li>)}</ul>
        </div>
      )}
      {blockedFor > 0 && (
        <div className="auth-alert" role="status">
          <Icon icon={faHourglassHalf} />
          <p>{fmt(m.auth.retryIn, { min: Math.floor(blockedFor / 60), sec: blockedFor % 60 })}</p>
        </div>
      )}
      {sent && <div className="auth-alert ok auth-sent" role="status"><Icon icon={faCheck} /><p>{m.auth.verificationSent}</p></div>}

      <form noValidate className="auth-form" onSubmit={submit}>
        {step === "password" ? (
          <>
            <Field icon={faUser} label={m.auth.username}>
              <input
                name="username"
                autoComplete={mode === "login" ? "username webauthn" : "username"}
                autoCapitalize="off"
                spellCheck={false}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoFocus
              />
            </Field>
            <Field
              icon={faLock}
              label={m.common.password}
              trailing={
                <button type="button" className="auth-reveal" aria-pressed={reveal}
                  aria-label={reveal ? m.auth.hidePassword : m.auth.showPassword} onClick={() => setReveal((r) => !r)}>
                  <Icon icon={reveal ? faEyeSlash : faEye} />
                </button>
              }
            >
              <input
                type={reveal ? "text" : "password"}
                name="password"
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            {mode === "register" && password && <Strength password={password} />}
            {mode === "register" && (
              <Field icon={faEnvelope} label={m.auth.email} optional={!requireEmail}>
                <input type="email" name="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
            )}
          </>
        ) : (
          <Field icon={faKey} label={m.auth.twoFactor.code}>
            <input
              className="auth-code"
              name="code"
              autoComplete="one-time-code"
              autoCapitalize="off"
              spellCheck={false}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              maxLength={32}
              autoFocus
            />
          </Field>
        )}
        <button type="submit" className="auth-submit" disabled={busy || blockedFor > 0}>
          {busy && <Icon icon={faSpinner} spin />} {step === "code" ? m.auth.twoFactor.verify : mode === "login" ? m.auth.login : m.auth.register}
        </button>
      </form>

      {step === "code" && (
        <div className="auth-secondary">
          {passkeys && secondPasskey && (
            <button type="button" className="secondary auth-wide passkey-button" disabled={busy || blockedFor > 0} onClick={withPasskey}>
              <Icon icon={faFingerprint} /> {m.auth.twoFactor.passkey}
            </button>
          )}
          <button type="button" className="link-button auth-back" disabled={busy} onClick={() => { setErrors([]); startOver(); }}>
            <Icon icon={faArrowLeft} /> {m.auth.twoFactor.back}
          </button>
        </div>
      )}

      {showAlternatives && (
        <>
          <div className="auth-divider"><span>{m.auth.or}</span></div>
          <div className="auth-secondary">
            {passkeys && mode === "login" && (
              <button type="button" className="secondary auth-wide passkey-button" disabled={busy || blockedFor > 0} onClick={withPasskey}>
                <Icon icon={faFingerprint} /> {m.auth.passkey}
              </button>
            )}
            {alternatives}
          </div>
        </>
      )}

      {footer && step === "password" && <footer className="auth-foot">{footer}</footer>}
    </div>
  );
}

/** A labelled input with an icon in front and, optionally, a control at the end. */
function Field({ icon, label, optional = false, trailing, children }: {
  icon: IconDefinition; label: string; optional?: boolean; trailing?: React.ReactNode; children: React.ReactNode;
}) {
  const { m } = useI18n();
  return (
    <label className="auth-field">
      <span className="auth-label">{label}{optional && <span className="auth-optional">{m.auth.optional}</span>}</span>
      <span className="auth-input">
        <Icon icon={icon} className="auth-input-icon" />
        {children}
        {trailing}
      </span>
    </label>
  );
}

/** Length and variety, three steps. A guide while typing; the server decides what is accepted. */
function Strength({ password }: { password: string }) {
  const { m } = useI18n();
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(password)).length;
  const score = password.length < 8 ? 1 : (password.length >= 12 ? 1 : 0) + (kinds >= 3 ? 1 : 0) + 1;
  const level = (["weak", "fair", "strong"] as const)[Math.min(score, 3) - 1];
  return (
    <div className={`auth-strength ${level}`} role="meter" aria-valuemin={1} aria-valuemax={3} aria-valuenow={Math.min(score, 3)}
      aria-label={m.auth.strength.label}>
      <span /><span /><span />
      <em>{m.auth.strength[level]}</em>
    </div>
  );
}
