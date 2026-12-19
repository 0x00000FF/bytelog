"use client";

import { useState } from "react";
import {
  Icon, faBan, faCheck, faCircleExclamation, faEnvelope, faFingerprint, faKey, faRightFromBracket, faShieldHalved, faSpinner,
  faUserCheck, faUserShield, faXmark,
} from "@/components/icons";
import { usePasswordPrompt, type PasswordPromptOptions } from "@/components/PasswordPrompt";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { useUser, useUserAction } from "./UserData";
import { UserIdentities } from "./UserIdentities";
import "@/styles/account-auth.css";

type Action = "role" | "suspend" | "sessions" | "password" | "twoFactor" | "verifyEmail" | "passkeys";

/** The overview tab: the account's facts and what an admin can do to it. */
export function UserOverview() {
  const { m, fmt, dateTime, num } = useI18n();
  const t = m.users;
  const { user: u, username, base } = useUser();
  const { busy, error, done, setDone, run } = useUserAction<Action>();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const askPassword = usePasswordPrompt();

  /** Asks for the admin's own password, then makes the call with it; the outcome shows like any other action's. */
  async function withPassword(action: Action, options: PasswordPromptOptions, call: (password: string) => Promise<unknown>, doneText?: string) {
    let answered;
    try {
      answered = await askPassword(options, call);
    } catch (e) {
      return run(action, () => Promise.reject(e));
    }
    if (!answered) return false;
    return run(action, () => Promise.resolve(), undefined, doneText);
  }

  if (!u) return null;

  const name = u.name ?? username;
  const a = t.actions;
  const c = t.confirm;
  // The address an admin can mark as confirmed: the one waiting for its link, else an unconfirmed current one.
  const unverified = u.kind === "local" ? (u.pendingEmail ?? (u.email && !u.emailVerified ? u.email : null)) : null;
  const spin = (action: Action, icon: typeof faKey) => <Icon icon={busy === action ? faSpinner : icon} spin={busy === action} />;

  return (
    <>
      <dl className="user-facts">
        <div><dt>{t.created}</dt><dd><time dateTime={u.createdAt}>{dateTime(u.createdAt)}</time></dd></div>
        <div><dt>{t.lastLogin}</dt><dd>{u.lastLoginAt ? <time dateTime={u.lastLoginAt}>{dateTime(u.lastLoginAt)}</time> : "—"}</dd></div>
        <div><dt>{t.posts}</dt><dd>{num(u.posts)}</dd></div>
        <div><dt>{t.comments}</dt><dd>{num(u.comments)}</dd></div>
        {u.kind !== "guest" && (
          <div className="user-email">
            <dt>{t.email}</dt>
            <dd>
              {u.email ?? "—"}
              {u.email && <> <span className={u.emailVerified ? "badge badge-success" : "badge"}>{u.emailVerified ? t.emailVerified : t.emailUnverified}</span></>}
            </dd>
          </div>
        )}
        {u.kind !== "guest" && u.pendingEmail && (
          <div className="user-pending-email"><dt>{t.pendingEmail}</dt><dd>{u.pendingEmail}</dd></div>
        )}
        {u.kind !== "guest" && u.passkeys !== undefined && (
          <div className="user-passkeys"><dt>{t.passkeys}</dt><dd>{num(u.passkeys)}</dd></div>
        )}
      </dl>

      {u.kind !== "guest" && (
        <div className="user-actions">
          {!u.you && (
            u.isAdmin ? (
              <button type="button" className="secondary" disabled={busy !== null}
                onClick={() => run("role", () => api(`${base}/role`, { method: "PUT", json: { admin: false } }),
                  { message: fmt(c.removeAdmin, { name }), confirmLabel: a.removeAdmin, danger: true })}>
                {spin("role", faUserShield)} {a.removeAdmin}
              </button>
            ) : (
              <button type="button" className="secondary" disabled={busy !== null}
                onClick={() => withPassword("role",
                  { title: a.makeAdmin, description: fmt(c.makeAdmin, { name }), confirmLabel: a.makeAdmin, icon: faUserShield },
                  (password) => api(`${base}/role`, { method: "PUT", json: { admin: true, password } }))}>
                {spin("role", faUserShield)} {a.makeAdmin}
              </button>
            )
          )}
          {!u.you && (u.suspended ? (
            <button type="button" className="secondary" disabled={busy !== null}
              onClick={() => run("suspend", () => api(`${base}/suspended`, { method: "PUT", json: { suspended: false } }))}>
              {spin("suspend", faUserCheck)} {a.unsuspend}
            </button>
          ) : !u.isAdmin && (
            <button type="button" className="secondary" disabled={busy !== null}
              onClick={() => run("suspend", () => api(`${base}/suspended`, { method: "PUT", json: { suspended: true } }),
                { message: fmt(c.suspend, { name }), confirmLabel: a.suspend, danger: true })}>
              {spin("suspend", faBan)} {a.suspend}
            </button>
          ))}
          {u.sessions.length > 0 && (
            <button type="button" className="secondary" disabled={busy !== null}
              onClick={() => run("sessions", () => api(`${base}/sessions/revoke`, { method: "POST" }),
                { message: fmt(c.revokeSessions, { name }), confirmLabel: a.revokeSessions, danger: true }, t.done.revokeSessions)}>
              {spin("sessions", faRightFromBracket)} {a.revokeSessions}
            </button>
          )}
          {u.kind === "local" && !u.you && (
            <button type="button" className="secondary" disabled={busy !== null} aria-expanded={passwordOpen}
              onClick={() => { setPasswordOpen(!passwordOpen); setDone(null); }}>
              <Icon icon={faKey} /> {a.resetPassword}
            </button>
          )}
          {u.twoFactor && !u.you && (
            <button type="button" className="secondary" disabled={busy !== null}
              onClick={() => run("twoFactor", () => api(`${base}/2fa`, { method: "DELETE" }),
                { message: fmt(c.disableTwoFactor, { name }), confirmLabel: a.disableTwoFactor, danger: true }, t.done.disableTwoFactor)}>
              {spin("twoFactor", faShieldHalved)} {a.disableTwoFactor}
            </button>
          )}
          {unverified && (
            <button type="button" className="secondary" disabled={busy !== null}
              onClick={() => run("verifyEmail", () => api(`${base}/email/verify`, { method: "POST" }),
                { message: fmt(c.verifyEmail, { name, email: unverified }), confirmLabel: a.verifyEmail }, t.done.verifyEmail)}>
              {spin("verifyEmail", faEnvelope)} {a.verifyEmail}
            </button>
          )}
          {(u.passkeys ?? 0) > 0 && (
            <button type="button" className="secondary" disabled={busy !== null}
              onClick={() => run("passkeys", () => api(`${base}/passkeys`, { method: "DELETE" }),
                { message: fmt(c.removePasskeys, { name }), confirmLabel: a.removePasskeys, danger: true }, t.done.removePasskeys)}>
              {spin("passkeys", faFingerprint)} {a.removePasskeys}
            </button>
          )}
        </div>
      )}

      {passwordOpen && u.kind === "local" && !u.you && (
        <PasswordReset
          busy={busy === "password"}
          onCancel={() => setPasswordOpen(false)}
          onSubmit={(newPassword) => withPassword("password",
            { title: a.resetPassword, description: fmt(c.resetPassword, { name }), confirmLabel: a.resetPassword, danger: true, icon: faKey },
            (password) => api(`${base}/password`, { method: "PUT", json: { newPassword, password } }), t.done.resetPassword)
            .then((ok) => { if (ok) setPasswordOpen(false); })}
        />
      )}

      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      {done && <p className="saved-note"><Icon icon={faCheck} /> {done}</p>}

      <UserIdentities />
    </>
  );
}

function PasswordReset({ busy, onSubmit, onCancel }: { busy: boolean; onSubmit: (password: string) => void; onCancel: () => void }) {
  const { m } = useI18n();
  const t = m.users;
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const mismatch = again.length > 0 && password !== again;
  return (
    <form method="post" noValidate className="credential-editor password-reset" onSubmit={(e) => { e.preventDefault(); if (password === again) onSubmit(password); }}>
      <label>
        <span>{t.newPassword}</span>
        <input type="password" name="newPassword" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" />
      </label>
      <label>
        <span>{t.confirmPassword}</span>
        <input type="password" name="confirmPassword" value={again} onChange={(e) => setAgain(e.target.value)} required autoComplete="new-password" />
      </label>
      {mismatch && <p className="error"><Icon icon={faCircleExclamation} /> {t.passwordMismatch}</p>}
      <div className="actions">
        <button type="submit" disabled={busy || mismatch}><Icon icon={busy ? faSpinner : faKey} spin={busy} /> {t.actions.resetPassword}</button>
        <button type="button" className="link-button" onClick={onCancel}><Icon icon={faXmark} /> {m.common.cancel}</button>
      </div>
    </form>
  );
}
