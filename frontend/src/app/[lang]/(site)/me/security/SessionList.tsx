"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Icon, faCircleExclamation, faRightFromBracket, faSpinner } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { describeDevice } from "./device";
import type { Session } from "./types";

export function SessionList({ sessions }: { sessions: Session[] }) {
  const router = useRouter();
  const confirm = useConfirm();
  const { m, dateTime, errorText } = useI18n();
  const t = m.account.sessions;
  const [pending, startTransition] = useTransition();
  const [target, setTarget] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  function act(key: string, call: () => Promise<void>, signsOut = false) {
    setTarget(key);
    setErrors([]);
    startTransition(async () => {
      try {
        await call();
        if (signsOut) router.push("/");
        router.refresh();
      } catch (err) {
        setErrors(errorText(err, m.common.requestFailed));
      }
    });
  }

  const revoke = (s: Session) =>
    act(s.id, () => api(`/api/me/sessions/${encodeURIComponent(s.id)}`, { method: "DELETE" }), s.current);

  async function revokeOthers() {
    if (!(await confirm({ message: t.confirmLogoutOthers, confirmLabel: t.logoutOthers, danger: true }))) return;
    act("others", () => api("/api/me/sessions/revoke-others", { method: "POST" }));
  }

  const busy = (key: string) => pending && target === key;

  return (
    <>
      <div className="admin-table-wrap">
        <table className="admin-table security-table">
          <thead>
            <tr><th>{t.device}</th><th>{t.ip}</th><th>{t.signedIn}</th><th>{t.lastSeen}</th><th /></tr>
          </thead>
          <tbody>
            {sessions.map((s) => (
              <tr key={s.id} data-session={s.id} className={s.current ? "current" : undefined}>
                <td>
                  <span className="device" title={s.userAgent ?? undefined}>{describeDevice(s.userAgent) ?? t.unknownDevice}</span>
                  {s.current && <> <span className="badge badge-current">{t.current}</span></>}
                </td>
                <td className="nowrap">{s.ip ?? "—"}</td>
                <td className="nowrap"><time dateTime={s.createdAt}>{dateTime(s.createdAt)}</time></td>
                <td className="nowrap"><time dateTime={s.lastSeenAt}>{dateTime(s.lastSeenAt)}</time></td>
                <td className="row-actions">
                  <button type="button" className="secondary small" disabled={pending} onClick={() => revoke(s)}>
                    <Icon icon={busy(s.id) ? faSpinner : faRightFromBracket} spin={busy(s.id)} /> {t.logout}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {errors.length > 0 && <ul className="error">{errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}</ul>}
      {sessions.some((s) => !s.current) && (
        <div className="security-actions">
          <button type="button" className="secondary small" disabled={pending} onClick={revokeOthers}>
            {busy("others") && <Icon icon={faSpinner} spin />} {t.logoutOthers}
          </button>
        </div>
      )}
    </>
  );
}
