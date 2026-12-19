"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Avatar } from "@/components/Avatar";
import { useConfirm } from "@/components/ConfirmDialog";
import { Loading } from "@/components/Loading";
import {
  Icon, faArrowUpRightFromSquare, faBan, faCheck, faCircleExclamation, faKey, faRightFromBracket,
  faShieldHalved, faSpinner, faUserCheck, faUserShield, faXmark,
} from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { ApiError, api } from "@/lib/api-client";
import { KindBadge, UserBadges, detailOf, type UserAdminDetail, type UserAdminDetailResponse } from "../parts";

type Action = "role" | "suspend" | "sessions" | "password" | "twoFactor";

/** One user: who they are, what an admin can do to the account, their sessions and sign-ins. */
export function UserDetail({ username }: { username: string }) {
  const { m, fmt, dateTime, num, errorText } = useI18n();
  const confirm = useConfirm();
  const t = m.users;
  const base = `/api/admin/users/${encodeURIComponent(username)}`;
  const [u, setU] = useState<UserAdminDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);

  const load = useCallback(() => api<UserAdminDetailResponse>(base).then((d) => setU(detailOf(d)), (e) => {
    if (e instanceof ApiError && e.status === 404) setMissing(true);
    else setLoadError(true);
  }), [base]);

  useEffect(() => {
    load();
  }, [load]);

  /** Asks first when `ask` is given, runs the call, reloads the user. */
  async function run(action: Action, call: () => Promise<unknown>, ask?: { message: string; confirmLabel: string; danger?: boolean }, doneText?: string) {
    if (ask && !(await confirm(ask))) return false;
    setBusy(action);
    setError(null);
    setDone(null);
    try {
      await call();
      await load();
      if (doneText) setDone(doneText);
      return true;
    } catch (e) {
      setError(errorText(e, m.common.requestFailed).join(" "));
      return false;
    } finally {
      setBusy(null);
    }
  }

  if (missing) return <p className="empty">{t.notFound}</p>;
  if (loadError) return <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>;

  const name = u?.name ?? username;
  const a = t.actions;
  const c = t.confirm;
  const spin = (action: Action, icon: typeof faKey) => <Icon icon={busy === action ? faSpinner : icon} spin={busy === action} />;

  return (
    <div className="user-detail">
      {u ? (
        <header className="user-head">
          <Avatar name={u.name} url={u.avatarUrl ?? null} size={56} />
          <div>
            <h1 className="admin-title user-title">
              {u.name} <UserBadges user={u} />
              {u.kind !== "guest" && (
                <Link href={`/u/${encodeURIComponent(u.username)}`} className="profile-link" aria-label={u.name}>
                  <Icon icon={faArrowUpRightFromSquare} />
                </Link>
              )}
            </h1>
            <p className="muted user-meta">
              <span>@{u.username}</span>
              {u.email && <span>{u.email}</span>}
              <KindBadge user={u} />
              {u.twoFactor && <span className="badge"><Icon icon={faShieldHalved} /> {t.twoFactor}</span>}
            </p>
            <dl className="user-facts">
              <div><dt>{t.created}</dt><dd><time dateTime={u.createdAt}>{dateTime(u.createdAt)}</time></dd></div>
              <div><dt>{t.lastLogin}</dt><dd>{u.lastLoginAt ? <time dateTime={u.lastLoginAt}>{dateTime(u.lastLoginAt)}</time> : "—"}</dd></div>
              <div><dt>{t.posts}</dt><dd>{num(u.posts)}</dd></div>
              <div><dt>{t.comments}</dt><dd>{num(u.comments)}</dd></div>
            </dl>
          </div>
        </header>
      ) : (
        <Loading />
      )}

      {u && u.kind !== "guest" && (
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
                onClick={() => run("role", () => api(`${base}/role`, { method: "PUT", json: { admin: true } }),
                  { message: fmt(c.makeAdmin, { name }), confirmLabel: a.makeAdmin })}>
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
          {u.kind === "local" && (
            <button type="button" className="secondary" disabled={busy !== null} aria-expanded={passwordOpen}
              onClick={() => { setPasswordOpen(!passwordOpen); setDone(null); }}>
              <Icon icon={faKey} /> {a.resetPassword}
            </button>
          )}
          {u.twoFactor && (
            <button type="button" className="secondary" disabled={busy !== null}
              onClick={() => run("twoFactor", () => api(`${base}/2fa`, { method: "DELETE" }),
                { message: fmt(c.disableTwoFactor, { name }), confirmLabel: a.disableTwoFactor, danger: true }, t.done.disableTwoFactor)}>
              {spin("twoFactor", faShieldHalved)} {a.disableTwoFactor}
            </button>
          )}
        </div>
      )}

      {u && passwordOpen && u.kind === "local" && (
        <PasswordReset
          busy={busy === "password"}
          onCancel={() => setPasswordOpen(false)}
          onSubmit={(password) => run("password", () => api(`${base}/password`, { method: "PUT", json: { newPassword: password } }),
            { message: fmt(c.resetPassword, { name }), confirmLabel: a.resetPassword, danger: true }, t.done.resetPassword)
            .then((ok) => { if (ok) setPasswordOpen(false); })}
        />
      )}

      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      {done && <p className="saved-note"><Icon icon={faCheck} /> {done}</p>}

      <section className="user-section">
        <h2>{t.sessions}</h2>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr><th>{t.signedIn}</th><th>{t.lastSeen}</th><th>IP</th><th>{t.device}</th></tr>
            </thead>
            <tbody>
              {!u ? (
                <tr><td colSpan={4}><Loading /></td></tr>
              ) : u.sessions.length === 0 ? (
                <tr><td colSpan={4} className="muted">{t.noSessions}</td></tr>
              ) : u.sessions.map((s) => (
                <tr key={s.id}>
                  <td className="nowrap"><time dateTime={s.createdAt}>{dateTime(s.createdAt)}</time></td>
                  <td className="nowrap"><time dateTime={s.lastSeenAt}>{dateTime(s.lastSeenAt)}</time></td>
                  <td className="nowrap">{s.ip ?? "—"}</td>
                  <td className="ua">{s.userAgent ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="user-section">
        <h2>{t.logins}</h2>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr><th>{t.at}</th><th>{t.result}</th><th>{t.method}</th><th>IP</th><th>{t.device}</th></tr>
            </thead>
            <tbody>
              {!u ? (
                <tr><td colSpan={5}><Loading /></td></tr>
              ) : u.logins.length === 0 ? (
                <tr><td colSpan={5} className="muted">{t.noLogins}</td></tr>
              ) : u.logins.map((l, i) => (
                <tr key={`${l.at}-${i}`}>
                  <td className="nowrap"><time dateTime={l.at}>{dateTime(l.at)}</time></td>
                  <td className="nowrap">
                    <span className={`badge login-${l.result === "success" ? "ok" : "failed"}`}>{(t.results as Record<string, string>)[l.result] ?? l.result}</span>
                  </td>
                  <td className="nowrap">{(t.methods as Record<string, string>)[l.method] ?? l.method}</td>
                  <td className="nowrap">{l.ip ?? "—"}</td>
                  <td className="ua">{l.userAgent ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function PasswordReset({ busy, onSubmit, onCancel }: { busy: boolean; onSubmit: (password: string) => void; onCancel: () => void }) {
  const { m } = useI18n();
  const t = m.users;
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const mismatch = again.length > 0 && password !== again;
  return (
    <form noValidate className="credential-editor password-reset" onSubmit={(e) => { e.preventDefault(); if (password === again) onSubmit(password); }}>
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
