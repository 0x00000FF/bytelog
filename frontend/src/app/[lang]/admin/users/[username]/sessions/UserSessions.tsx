"use client";

import { Loading } from "@/components/Loading";
import { Icon, faCheck, faCircleExclamation, faRightFromBracket, faSpinner } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { useUser, useUserAction } from "../UserData";

/** The sessions tab: where the user is signed in, and signing them out everywhere. */
export function UserSessions() {
  const { m, fmt, dateTime } = useI18n();
  const t = m.users;
  const { user: u, username, base, missing, failed } = useUser();
  const { busy, error, done, run } = useUserAction<"sessions">();
  if (missing || failed) return null;

  return (
    <>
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
      {u && u.sessions.length > 0 && (
        <div className="user-actions">
          <button type="button" className="secondary" disabled={busy !== null}
            onClick={() => run("sessions", () => api(`${base}/sessions/revoke`, { method: "POST" }),
              { message: fmt(t.confirm.revokeSessions, { name: u.name ?? username }), confirmLabel: t.actions.revokeSessions, danger: true },
              t.done.revokeSessions)}>
            <Icon icon={busy ? faSpinner : faRightFromBracket} spin={busy !== null} /> {t.actions.revokeSessions}
          </button>
        </div>
      )}
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      {done && <p className="saved-note"><Icon icon={faCheck} /> {done}</p>}
    </>
  );
}
