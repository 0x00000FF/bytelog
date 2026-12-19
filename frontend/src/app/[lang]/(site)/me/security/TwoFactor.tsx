"use client";

import { useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Icon, faCheck, faCircleExclamation, faCopy, faFileArrowDown, faKey, faSpinner, faXmark } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import type { TwoFactorState } from "./types";

interface Setup {
  secret: string;
  uri: string;
  qr: string;
}

type Step =
  | { kind: "idle" }
  | { kind: "password"; action: "setup" | "regenerate" | "disable" }
  | { kind: "scan"; setup: Setup }
  | { kind: "codes"; codes: string[] };

function useCopied() {
  const [copied, setCopied] = useState(false);
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => {
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  });
  return [copied, copy] as const;
}

export function TwoFactor({ initial }: { initial: TwoFactorState }) {
  const { m, plur, errorText } = useI18n();
  const confirm = useConfirm();
  const t = m.account.twoFactor;
  const [state, setState] = useState(initial);
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [secretCopied, copySecret] = useCopied();

  const go = (next: Step) => {
    setStep(next);
    setPassword("");
    setCode("");
    setErrors([]);
  };

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErrors([]);
    try {
      await fn();
    } catch (err) {
      setErrors(errorText(err, m.common.requestFailed));
    } finally {
      setBusy(false);
    }
  }

  async function withPassword(e: React.FormEvent) {
    e.preventDefault();
    if (step.kind !== "password") return;
    const { action } = step;
    if (action === "disable" && !(await confirm({ message: t.confirmDisable, confirmLabel: t.disable, danger: true }))) return;
    await run(async () => {
      if (action === "setup") {
        go({ kind: "scan", setup: await api<Setup>("/api/me/2fa/setup", { method: "POST", json: { password } }) });
      } else if (action === "regenerate") {
        const { recoveryCodes } = await api<{ recoveryCodes: string[] }>("/api/me/2fa/recovery-codes", { method: "POST", json: { password } });
        setState((s) => ({ ...s, recoveryCodesLeft: recoveryCodes.length }));
        go({ kind: "codes", codes: recoveryCodes });
      } else {
        await api("/api/me/2fa/disable", { method: "POST", json: { password } });
        setState({ enabled: false, recoveryCodesLeft: 0 });
        go({ kind: "idle" });
      }
    });
  }

  async function enable(e: React.FormEvent) {
    e.preventDefault();
    await run(async () => {
      const { recoveryCodes } = await api<{ recoveryCodes: string[] }>("/api/me/2fa/enable", { method: "POST", json: { code: code.replace(/\s/g, "") } });
      setState({ enabled: true, recoveryCodesLeft: recoveryCodes.length });
      go({ kind: "codes", codes: recoveryCodes });
    });
  }

  const errorList = errors.length > 0 && (
    <ul className="error">{errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}</ul>
  );
  const cancel = (
    <button type="button" className="link-button" disabled={busy} onClick={() => go({ kind: "idle" })}>
      <Icon icon={faXmark} /> {m.common.cancel}
    </button>
  );

  return (
    <div className="security-box two-factor">
      <div className="security-status">
        <span className={state.enabled ? "badge badge-success" : "badge"}>{state.enabled ? t.on : t.off}</span>
        {state.enabled && <span className="muted">{plur(t.codesLeft, state.recoveryCodesLeft)}</span>}
        <span className="spacer" />
        {step.kind === "idle" && (state.enabled ? (
          <>
            <button type="button" className="secondary small" onClick={() => go({ kind: "password", action: "regenerate" })}>
              <Icon icon={faKey} /> {t.regenerate}
            </button>
            <button type="button" className="secondary small" onClick={() => go({ kind: "password", action: "disable" })}>
              {t.disable}
            </button>
          </>
        ) : (
          <button type="button" className="small" onClick={() => go({ kind: "password", action: "setup" })}>{t.setUp}</button>
        ))}
      </div>

      {step.kind === "password" && (
        <form noValidate className="security-form security-step" onSubmit={withPassword}>
          <label>
            <span>{m.account.password.current}</span>
            <input type="password" name="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
          </label>
          {errorList}
          <div className="actions">
            <button type="submit" className={step.action === "disable" ? "danger" : undefined} disabled={busy}>
              {busy && <Icon icon={faSpinner} spin />} {step.action === "disable" ? t.disable : t.next}
            </button>
            {cancel}
          </div>
        </form>
      )}

      {step.kind === "scan" && (
        <form noValidate className="security-form security-step" onSubmit={enable}>
          <div className="totp-setup">
            {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL from the API */}
            <img className="totp-qr" src={step.setup.qr} alt={t.qrAlt} width={176} height={176} />
            <p className="muted">{t.scan}</p>
          </div>
          <label>
            <span>{t.secret}</span>
            <span className="copy-field">
              <input className="totp-secret" value={step.setup.secret.replace(/(.{4})(?=.)/g, "$1 ")} readOnly onFocus={(e) => e.target.select()} spellCheck={false} />
              <button type="button" className="icon-button" aria-label={m.common.copy} onClick={() => copySecret(step.setup.secret)}>
                <Icon icon={secretCopied ? faCheck : faCopy} />
              </button>
            </span>
          </label>
          <label>
            <span>{t.code}</span>
            <input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={(e) => setCode(e.target.value)} required autoFocus />
          </label>
          {errorList}
          <div className="actions">
            <button type="submit" disabled={busy}>{busy && <Icon icon={faSpinner} spin />} {t.enable}</button>
            {cancel}
          </div>
        </form>
      )}

      {step.kind === "codes" && <RecoveryCodes codes={step.codes} onDone={() => go({ kind: "idle" })} />}
    </div>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const { m } = useI18n();
  const t = m.account.twoFactor;
  const [copied, copy] = useCopied();
  const text = `${codes.join("\n")}\n`;

  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${window.location.hostname}-recovery-codes.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  return (
    <div className="security-step recovery-codes">
      <h3>{t.recoveryCodes}</h3>
      <ol className="recovery-code-list">
        {codes.map((c) => <li key={c}><code>{c}</code></li>)}
      </ol>
      <div className="actions">
        <button type="button" className="secondary small" onClick={() => copy(text)}>
          <Icon icon={copied ? faCheck : faCopy} /> {copied ? t.copied : m.common.copy}
        </button>
        <button type="button" className="secondary small" onClick={download}>
          <Icon icon={faFileArrowDown} /> {t.download}
        </button>
        <span className="spacer" />
        <button type="button" className="small" onClick={onDone}><Icon icon={faCheck} /> {t.saved}</button>
      </div>
    </div>
  );
}
