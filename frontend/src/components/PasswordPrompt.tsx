"use client";

import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { ApiError } from "@/lib/api-client";
import { Avatar } from "./Avatar";
import { Icon, faCircleExclamation, faEye, faEyeSlash, faLock, faShieldHalved, faSpinner } from "./icons";
import "@/styles/password-prompt.css";

export interface PasswordPromptOptions {
  title: string;
  /** What is about to happen, in plain words: shown above the password field. */
  description: React.ReactNode;
  /** The button that goes ahead, named after the action ("Turn off", "Send the link"). */
  confirmLabel: string;
  /** Removes or weakens something: the button turns red. */
  danger?: boolean;
  icon?: IconDefinition;
}

export interface PromptAccount {
  username: string;
  name?: string | null;
  avatarUrl?: string | null;
}

/**
 * Asks for the current password in a modal, then runs `action` with it. A wrong password keeps the
 * dialog open with the message; any other error closes it and is thrown to the caller.
 * Resolves to `{ value }` when done, or `null` when the person cancelled.
 */
type Ask = <T>(options: PasswordPromptOptions, action: (password: string) => Promise<T>) => Promise<{ value: T } | null>;

interface Pending {
  options: PasswordPromptOptions;
  action: (password: string) => Promise<unknown>;
  resolve: (r: { value: unknown } | null) => void;
  reject: (e: unknown) => void;
}

const Ctx = createContext<Ask | null>(null);

/** The answer is about the password itself (wrong), so the person can try again in the dialog. */
const isPasswordProblem = (e: unknown) =>
  e instanceof ApiError && (e.problem.detail === "auth.wrong_password"
    || Object.values(e.problem.errors ?? {}).flat().includes("auth.wrong_password"));

export function PasswordPromptProvider({ account, children }: { account: PromptAccount; children: React.ReactNode }) {
  const { m, errorText } = useI18n();
  const t = m.account.reauth;
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const ask = useCallback<Ask>((options, action) => new Promise((resolve, reject) => {
    setPassword("");
    setReveal(false);
    setErrors([]);
    setBusy(false);
    setPending({ options, action, resolve: resolve as Pending["resolve"], reject });
  }), []);

  useEffect(() => {
    if (!pending) return;
    dialog.current?.showModal();
    input.current?.focus();
  }, [pending]);

  const close = () => {
    dialog.current?.close();
    setPending(null);
    setPassword("");
  };

  const cancel = () => {
    if (busy || !pending) return;
    pending.resolve(null);
    close();
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!pending || busy) return;
    if (!password) {
      setErrors([t.required]);
      input.current?.focus();
      return;
    }
    setBusy(true);
    setErrors([]);
    try {
      const value = await pending.action(password);
      pending.resolve({ value });
      close();
    } catch (err) {
      if (isPasswordProblem(err)) {
        setErrors(errorText(err, m.common.requestFailed));
        setPassword("");
        requestAnimationFrame(() => input.current?.focus());
      } else {
        pending.reject(err);
        close();
      }
    } finally {
      setBusy(false);
    }
  }

  const o = pending?.options;
  return (
    <Ctx.Provider value={ask}>
      {children}
      <dialog
        ref={dialog}
        className="password-prompt"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-what`}
        onCancel={(e) => { e.preventDefault(); cancel(); }}
        onClick={(e) => { if (e.target === dialog.current) cancel(); }}
      >
        {o && (
          <form method="post" noValidate onSubmit={submit}>
            <header className="password-prompt-head">
              <span className={`password-prompt-emblem${o.danger ? " danger" : ""}`} aria-hidden="true">
                <Icon icon={o.icon ?? faShieldHalved} />
              </span>
              <h2 id={`${id}-title`}>{o.title}</h2>
            </header>
            <div id={`${id}-what`} className="password-prompt-what">{o.description}</div>
            <div className="password-prompt-account">
              <Avatar name={account.name || account.username} url={account.avatarUrl ?? null} size={30} />
              <span>
                <strong>{account.name || account.username}</strong>
                <span className="muted">@{account.username}</span>
              </span>
            </div>
            <label className="password-prompt-field">
              <span>{t.prompt}</span>
              <span className="password-prompt-input">
                <Icon icon={faLock} className="password-prompt-lock" />
                <input
                  ref={input}
                  type={reveal ? "text" : "password"}
                  name="current-password"
                  autoComplete="current-password"
                  aria-label={t.password}
                  aria-invalid={errors.length > 0 || undefined}
                  value={password}
                  disabled={busy}
                  onChange={(e) => { setPassword(e.target.value); if (errors.length) setErrors([]); }}
                />
                <button type="button" className="password-prompt-reveal" aria-pressed={reveal}
                  aria-label={reveal ? m.auth.hidePassword : m.auth.showPassword} onClick={() => setReveal((r) => !r)}>
                  <Icon icon={reveal ? faEyeSlash : faEye} />
                </button>
              </span>
            </label>
            {errors.length > 0 && (
              <p className="password-prompt-error" role="alert"><Icon icon={faCircleExclamation} /> {errors.join(" ")}</p>
            )}
            <div className="actions">
              <button type="button" className="secondary" disabled={busy} onClick={cancel}>{m.common.cancel}</button>
              <button type="submit" className={o.danger ? "danger" : undefined} disabled={busy}>
                {busy && <Icon icon={faSpinner} spin />} {o.confirmLabel}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </Ctx.Provider>
  );
}

/**
 * `const done = await askPassword({ title, description, confirmLabel }, (password) => api(..., { json: { password } }));`
 * `if (!done) return; // cancelled` — errors other than a wrong password are thrown.
 */
export function usePasswordPrompt(): Ask {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePasswordPrompt outside PasswordPromptProvider");
  return v;
}
