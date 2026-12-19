"use client";

import { ProviderIcon } from "@/components/ProviderIcon";
import { Icon, faCheck, faCircleExclamation, faLinkSlash, faSpinner } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { useUser, useUserAction } from "./UserData";
import "@/styles/sso.css";

/** The user's linked accounts at other services; an admin may unlink any of them (asked first). */
export function UserIdentities() {
  const { m, fmt, dateTime } = useI18n();
  const t = m.users;
  const { user: u, username, base } = useUser();
  const { busy, error, done, run } = useUserAction<string>();
  if (!u || u.kind === "guest" || !u.identities) return null;

  const brand: Record<string, string> = m.common.providers;
  const nameOf = (key: string) => brand[key] ?? (key === "oidc" ? m.admin.settings.oidc : key);

  return (
    <section className="user-identities">
      <h2>{t.identities}</h2>
      {u.identities.length === 0 ? (
        <p className="muted">{t.noIdentities}</p>
      ) : (
        <ul>
          {u.identities.map((i) => (
            <li key={i.id} data-identity={i.provider}>
              <span className="identity-provider"><ProviderIcon provider={i.provider} /> {nameOf(i.provider)}</span>
              <span className="identity-account">
                {i.email ?? i.displayName ?? "—"}
                <span className="identity-dates muted">
                  <time dateTime={i.linkedAt}>{dateTime(i.linkedAt)}</time>
                  {i.lastUsedAt && <> · {m.account.identities.lastUsed} <time dateTime={i.lastUsedAt}>{dateTime(i.lastUsedAt)}</time></>}
                </span>
              </span>
              <button type="button" className="secondary small" disabled={busy !== null}
                onClick={() => run(`unlink:${i.id}`, () => api(`${base}/identities/${i.id}`, { method: "DELETE" }),
                  { message: fmt(t.confirmUnlinkIdentity, { name: u.name ?? username, provider: nameOf(i.provider) }), confirmLabel: t.unlinkIdentity, danger: true },
                  t.identityUnlinked)}>
                <Icon icon={busy === `unlink:${i.id}` ? faSpinner : faLinkSlash} spin={busy === `unlink:${i.id}`} /> {t.unlinkIdentity}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      {done && <p className="saved-note"><Icon icon={faCheck} /> {done}</p>}
    </section>
  );
}
