"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { Icon, faCircleExclamation, faFingerprint, faKey, faLock, faShieldHalved, faSpinner, faTrash } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { ApiError, api } from "@/lib/api-client";
import { formatBytes } from "@/lib/format";
import { getPasskey, isCeremonyCancelled, passkeysSupported, type PasskeyFlow } from "@/lib/webauthn";
import "@/styles/password-prompt.css";

interface Info {
  siteName: string;
  posts: number;
  comments: number;
  users: number;
  files: number;
  fileBytes: number;
  databaseBytes: number;
  secretKey: boolean;
  available: boolean;
  totp: boolean;
  passkeys: number;
}

type Step = "what" | "name" | "password" | "second" | "confirm" | "removing";

/** Fields the server names in a validation problem, so the dialog can go back to the right step. */
const fieldOf = (e: unknown) => (e instanceof ApiError ? Object.keys(e.problem.errors ?? {})[0] : undefined);

/**
 * Removing the install: the danger zone at the bottom of the storage page. The dialog walks through
 * what goes, the site's name, the password and the second factor; the server then hands out a short
 * one-time token, and the last button spends it.
 */
export function UninstallSection({ onBackupFirst }: { onBackupFirst: () => void }) {
  const { m, fmt, plur, errorText } = useI18n();
  const t = m.storage.uninstall;
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  useEffect(() => {
    api<Info>("/api/admin/uninstall").then(setInfo, () => setInfo(null));
  }, []);

  useEffect(() => {
    if (!step) return;
    if (!dialog.current?.open) dialog.current?.showModal();
    requestAnimationFrame(() => field.current?.focus());
  }, [step]);

  const open = () => {
    setName("");
    setPassword("");
    setCode("");
    setToken(null);
    setErrors([]);
    setStep("what");
  };
  const close = () => {
    if (busy || step === "removing") return;
    dialog.current?.close();
    setStep(null);
    setPassword("");
    setCode("");
  };

  async function verify(second: { code?: string; flowId?: string; credential?: unknown }) {
    setBusy(true);
    setErrors([]);
    try {
      const r = await api<{ token: string }>("/api/admin/uninstall/verify", { method: "POST", json: { siteName: name, password, ...second } });
      setToken(r.token);
      setStep("confirm");
    } catch (e) {
      setErrors(errorText(e, m.common.requestFailed));
      const f = fieldOf(e);
      if (f === "password") { setPassword(""); setStep("password"); }
      else if (f === "siteName") setStep("name");
      else setCode("");
    } finally {
      setBusy(false);
    }
  }

  async function withPasskey() {
    setErrors([]);
    try {
      const flow = await api<PasskeyFlow>("/api/admin/uninstall/passkey/options", { method: "POST" });
      const credential = await getPasskey(flow.options);
      await verify({ flowId: flow.flowId, credential });
    } catch (e) {
      if (!isCeremonyCancelled(e)) setErrors(errorText(e, m.common.requestFailed));
    }
  }

  async function run() {
    setBusy(true);
    setErrors([]);
    try {
      await api("/api/admin/uninstall", { method: "POST", json: { token, siteName: name } });
      setStep("removing");
      // The site stops and the setup wizard takes its place on the same addresses.
      for (let i = 0; i < 120; i++) {
        try {
          if ((await fetch("/api/setup/status", { cache: "no-store" })).ok) break;
        } catch { /* restarting */ }
        await new Promise((r) => setTimeout(r, 500));
      }
      // A full load: every page now leads to the wizard, and nothing of the old site stays in this tab.
      window.location.reload();
    } catch (e) {
      setErrors(errorText(e, m.common.requestFailed));
      if (e instanceof ApiError && e.problem.detail === "uninstall.token_invalid") { setPassword(""); setStep("password"); }
      setBusy(false);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrors([]);
    switch (step) {
      case "what": setStep("name"); break;
      case "name":
        if (name.normalize("NFC").trim() !== info?.siteName.normalize("NFC").trim()) setErrors([m.errors["uninstall.site_name"]]);
        else setStep("password");
        break;
      case "password":
        if (!password) setErrors([m.account.reauth.required]);
        else setStep("second");
        break;
      case "second":
        if (!code.trim()) setErrors([m.errors["auth.2fa_invalid"]]);
        else void verify({ code: code.trim() });
        break;
      case "confirm": void run(); break;
    }
  }

  if (!info) return null;
  return (
    <section className="uninstall">
      <h2><Icon icon={faTrash} /> {t.title}</h2>
      <div className="uninstall-zone">
        {info.available ? (
          <button type="button" className="danger" onClick={open}><Icon icon={faTrash} /> {t.open}</button>
        ) : (
          <p className="uninstall-locked">
            <Icon icon={faShieldHalved} /> {t.needsTwoFactor} <Link href="/me/security">{t.security}</Link>
          </p>
        )}
      </div>

      <dialog ref={dialog} className="password-prompt uninstall-dialog" aria-labelledby={`${id}-title`}
        onCancel={(e) => { e.preventDefault(); close(); }}
        onClick={(e) => { if (e.target === dialog.current) close(); }}>
        {step && (
          <form method="post" noValidate onSubmit={submit}>
            <header className="password-prompt-head">
              <span className="password-prompt-emblem danger" aria-hidden="true"><Icon icon={faTrash} /></span>
              <h2 id={`${id}-title`}>{t.dialogTitle}</h2>
            </header>
            <ol className="uninstall-steps" aria-hidden="true">
              {(["what", "name", "password", "second", "confirm"] as const).map((s, i, all) => (
                <li key={s} className={all.indexOf(step as never) > i || step === "removing" ? "done" : s === step ? "current" : undefined} />
              ))}
            </ol>

            {step === "what" && (
              <div className="password-prompt-what">
                <p>{t.intro}</p>
                <ul className="uninstall-list">
                  <li>{plur(t.posts, info.posts)} · {plur(t.comments, info.comments)} · {plur(t.users, info.users)}</li>
                  <li>{plur(t.files, info.files, { size: formatBytes(info.fileBytes) })}</li>
                  <li>{fmt(t.database, { size: formatBytes(info.databaseBytes) })}</li>
                  {info.secretKey && <li>{t.secretKey}</li>}
                  <li>{t.rest}</li>
                </ul>
                <button type="button" className="secondary uninstall-backup" onClick={() => { close(); onBackupFirst(); }}>{t.backupFirst}</button>
              </div>
            )}

            {step === "name" && (
              <label className="password-prompt-field">
                <span>{t.typeName}</span>
                <strong className="uninstall-name">{info.siteName}</strong>
                <span className="password-prompt-input">
                  <input ref={field} name="site-name" autoComplete="off" spellCheck={false} value={name}
                    onChange={(e) => { setName(e.target.value); setErrors([]); }} />
                </span>
              </label>
            )}

            {step === "password" && (
              <label className="password-prompt-field">
                <span>{t.password}</span>
                <span className="password-prompt-input">
                  <Icon icon={faLock} className="password-prompt-lock" />
                  <input ref={field} type="password" name="current-password" autoComplete="current-password" value={password}
                    onChange={(e) => { setPassword(e.target.value); setErrors([]); }} />
                </span>
              </label>
            )}

            {step === "second" && (
              <>
                {info.totp && (
                  <label className="password-prompt-field">
                    <span>{t.code}</span>
                    <span className="password-prompt-input">
                      <Icon icon={faKey} className="password-prompt-lock" />
                      <input ref={field} name="code" autoComplete="one-time-code" inputMode="text" spellCheck={false} value={code}
                        disabled={busy} onChange={(e) => { setCode(e.target.value); setErrors([]); }} />
                    </span>
                  </label>
                )}
                {info.passkeys > 0 && passkeysSupported() && (
                  <button type="button" className="secondary" disabled={busy} onClick={() => void withPasskey()}>
                    <Icon icon={faFingerprint} /> {t.passkey}
                  </button>
                )}
              </>
            )}

            {step === "confirm" && <p className="password-prompt-what uninstall-final">{t.final}</p>}
            {step === "removing" && <p className="password-prompt-what" role="status"><Icon icon={faSpinner} spin /> {t.removing}</p>}

            {errors.length > 0 && (
              <p className="password-prompt-error" role="alert"><Icon icon={faCircleExclamation} /> {errors.join(" ")}</p>
            )}
            {step !== "removing" && (
              <div className="actions">
                <button type="button" className="secondary" disabled={busy} onClick={close}>{m.common.cancel}</button>
                {(step !== "second" || info.totp) && (
                  <button type="submit" className={step === "confirm" ? "danger" : undefined} disabled={busy}>
                    {busy && <Icon icon={faSpinner} spin />} {step === "confirm" ? t.run : t.next}
                  </button>
                )}
              </div>
            )}
          </form>
        )}
      </dialog>
    </section>
  );
}
