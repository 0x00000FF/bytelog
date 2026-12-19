"use client";

import { useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { openPayload, WrongPasswordError } from "@/lib/protected-crypto";
import type { Entry } from "@/lib/types";
import { AuthorLink } from "./Avatar";
import { Icon, faCircleExclamation, faEye, faEyeSlash, faKey, faLock, faSpinner, faUnlock } from "./icons";
import "@/styles/auth.css";
import "@/styles/protected-gate.css";

/**
 * What a protected post shows before it is opened: a card with the author, the date and the
 * password field, and nothing of the post's content or its comments. The password is checked
 * here, in the browser, against the post's ciphertext; `onUnlock` gets it once it opens the post.
 */
export function ProtectedGate({ post, onUnlock }: { post: Entry; onUnlock: (password: string) => void }) {
  const { m, dateTime } = useI18n();
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!password || busy || !post.protection) return;
    setBusy(true);
    setError(null);
    try {
      await openPayload(password, post.protection);
      onUnlock(password);
    } catch (err) {
      setError(err instanceof WrongPasswordError ? m.protect.wrongPassword : m.protect.decryptFailed);
      setPassword("");
      setBusy(false);
      requestAnimationFrame(() => input.current?.focus());
    }
  }

  return (
    <section className="protected-gate">
      <div className="auth-card">
        <div className="auth-panel">
          <header className="auth-head">
            <span className="auth-emblem" aria-hidden="true"><Icon icon={faLock} /></span>
            <h1>{m.pages.entry.protectedDescription}</h1>
            <div className="protected-gate-meta">
              {post.author && <AuthorLink author={post.author} withAvatar />}
              <time dateTime={post.createdAt}>{dateTime(post.createdAt)}</time>
            </div>
          </header>
          <form method="post" noValidate className="auth-form unlock" onSubmit={submit}>
            <label className="auth-field">
              <span className="auth-label">{m.common.password}</span>
              <span className="auth-input">
                <Icon icon={faKey} className="auth-input-icon" />
                <input
                  ref={input}
                  type={reveal ? "text" : "password"}
                  name="post-password"
                  autoComplete="off"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-invalid={error ? true : undefined}
                />
                <button type="button" className="auth-reveal" aria-pressed={reveal}
                  aria-label={reveal ? m.auth.hidePassword : m.auth.showPassword} onClick={() => setReveal((r) => !r)}>
                  <Icon icon={reveal ? faEyeSlash : faEye} />
                </button>
              </span>
            </label>
            {error && <p className="error auth-alert" role="alert"><Icon icon={faCircleExclamation} /> {error}</p>}
            <button type="submit" className="auth-submit" disabled={busy || !password}>
              <Icon icon={busy ? faSpinner : faUnlock} spin={busy} /> {m.protect.open}
            </button>
          </form>
        </div>
      </div>
    </section>
  );
}
