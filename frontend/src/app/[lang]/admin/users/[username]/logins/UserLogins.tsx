"use client";

import Link from "next/link";
import { Loading } from "@/components/Loading";
import { ProviderIcon } from "@/components/ProviderIcon";
import { Place } from "@/components/logins/Place";
import { useRowLink } from "@/components/logins/rowLink";
import type { LoginRow } from "@/components/logins/types";
import { useI18n } from "@/i18n/client";
import { useUser } from "../UserData";
import "@/styles/logins.css";

/** The sign-in history tab. */
export function UserLogins() {
  const { m, dateTime } = useI18n();
  const t = m.users;
  const results: Record<string, string> = m.logins.results;
  const methods: Record<string, string> = m.logins.methods;
  const { username, user: u, missing, failed } = useUser();
  const rowLink = useRowLink();
  if (missing || failed) return null;
  const href = (l: LoginRow) => `/admin/users/${encodeURIComponent(username)}/logins/${l.id}`;

  return (
    <div className="admin-table-wrap">
      <table className="admin-table user-logins">
        <thead>
          <tr><th>{t.at}</th><th>{t.result}</th><th>{t.method}</th><th>IP</th><th>{m.logins.place}</th><th>{t.device}</th></tr>
        </thead>
        <tbody>
          {!u ? (
            <tr><td colSpan={6}><Loading /></td></tr>
          ) : u.logins.length === 0 ? (
            <tr><td colSpan={6} className="muted">{t.noLogins}</td></tr>
          ) : (u.logins as LoginRow[]).map((l) => (
            <tr key={l.id} {...rowLink(href(l))}>
              <td className="nowrap"><Link href={href(l)} className="row-anchor"><time dateTime={l.at}>{dateTime(l.at)}</time></Link></td>
              <td className="nowrap">
                <span className={`badge login-${l.result === "success" ? "ok" : "failed"}`}>{results[l.result] ?? l.result}</span>
              </td>
              <td className="nowrap">{methods[l.method] ?? l.method}{l.provider && <> <ProviderIcon provider={l.provider} /></>}</td>
              <td className="nowrap">{l.ip ?? "—"}</td>
              <td className="nowrap"><Place countryCode={l.countryCode} city={l.city} /></td>
              <td className="ua">{l.userAgent ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
