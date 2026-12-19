"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { usePasswordPrompt } from "@/components/PasswordPrompt";
import { ProviderIcon } from "@/components/ProviderIcon";
import { Icon, faCheck, faCircleExclamation, faLink, faLinkSlash, faSpinner } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import type { ProviderOption } from "@/lib/types";
import type { Identity } from "./types";
import "@/styles/sso.css";

/**
 * Accounts at other services (SNS, the site's OpenID Connect provider) linked to this one: the list,
 * unlinking, and linking another (password accounts confirm it in the password dialog). The provider sends the
 * browser back here with `?sso=linked` or `?sso_error=<code>`.
 */
export function LinkedAccounts({ initial, providers, hasPassword }: {
  initial: Identity[];
  providers: ProviderOption[];
  hasPassword: boolean;
}) {
  const { m, fmt, dateTime, error, errorText } = useI18n();
  const t = m.account.identities;
  const confirm = useConfirm();
  const askPassword = usePasswordPrompt();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [list, setList] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>(() => {
    const code = params.get("sso_error");
    return code ? [error(code)] : [];
  });
  const [linked, setLinked] = useState(() => params.get("sso") === "linked");

  // The outcome is shown once; a reload shouldn't show it again.
  useEffect(() => {
    if (params.get("sso") || params.get("sso_error")) router.replace(pathname, { scroll: false });
  }, [params, pathname, router]);

  const brand: Record<string, string> = m.common.providers;
  const nameOf = (key: string) =>
    brand[key] ?? providers.find((p) => p.key === key)?.name ?? (key === "oidc" ? m.admin.settings.oidc : key);
  const unlinked = providers.filter((p) => !list.some((i) => i.provider === p.key));

  async function run(key: string, call: () => Promise<void>) {
    setBusy(key);
    setErrors([]);
    setLinked(false);
    try {
      await call();
    } catch (err) {
      setErrors(errorText(err, m.common.requestFailed));
    } finally {
      setBusy(null);
    }
  }

  const startLink = (provider: string, password?: string) =>
    api<{ url: string }>(`/api/me/identities/${encodeURIComponent(provider)}/link`, {
      method: "POST", json: password === undefined ? {} : { password },
    });

  /** Off to the provider (after the password, for password accounts); it comes back to this page. */
  const start = (p: ProviderOption) =>
    run(`link:${p.key}`, async () => {
      let url: string;
      if (hasPassword) {
        const r = m.account.reauth.link;
        const provider = nameOf(p.key);
        const done = await askPassword({
          title: fmt(r.title, { provider }),
          description: <><p>{fmt(r.what, { provider })}</p><p>{fmt(r.then, { provider })}</p></>,
          confirmLabel: fmt(r.confirm, { provider }),
          icon: faLink,
        }, (password) => startLink(p.key, password));
        if (!done) return;
        url = done.value.url;
      } else {
        url = (await startLink(p.key)).url;
      }
      window.location.assign(url);
      // Keep the spinner until the page is gone.
      await new Promise(() => {});
    });

  async function unlink(i: Identity) {
    if (!(await confirm({ message: fmt(t.confirmUnlink, { name: nameOf(i.provider) }), confirmLabel: t.unlink, danger: true }))) return;
    void run(`unlink:${i.id}`, async () => {
      await api(`/api/me/identities/${encodeURIComponent(String(i.id))}`, { method: "DELETE" });
      setList((l) => l.filter((x) => x.id !== i.id));
    });
  }

  const spinning = (key: string) => busy === key;
  const errorList = errors.length > 0 && (
    <ul className="error">{errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}</ul>
  );

  return (
    <div className="identities">
      {list.length > 0 ? (
        <div className="admin-table-wrap">
          <table className="admin-table security-table identity-table">
            <thead>
              <tr><th>{t.provider}</th><th>{t.account}</th><th>{t.linked}</th><th>{t.lastUsed}</th><th /></tr>
            </thead>
            <tbody>
              {list.map((i) => (
                <tr key={i.id} data-identity={i.provider}>
                  <td className="identity-provider"><ProviderIcon provider={i.provider} /> <span>{nameOf(i.provider)}</span></td>
                  <td className="identity-account">
                    {i.email ?? i.displayName ?? "—"}
                    {i.email && i.displayName && <span className="muted"> {i.displayName}</span>}
                  </td>
                  <td className="nowrap"><time dateTime={i.linkedAt}>{dateTime(i.linkedAt)}</time></td>
                  <td className="nowrap">{i.lastUsedAt ? <time dateTime={i.lastUsedAt}>{dateTime(i.lastUsedAt)}</time> : "—"}</td>
                  <td className="row-actions">
                    <button type="button" className="secondary small identity-unlink" disabled={busy !== null} onClick={() => unlink(i)}>
                      <Icon icon={spinning(`unlink:${i.id}`) ? faSpinner : faLinkSlash} spin={spinning(`unlink:${i.id}`)} /> {t.unlink}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted identities-empty">{t.empty}</p>
      )}

      {errorList}
      {linked && <p className="success" role="status"><Icon icon={faCheck} /> {t.done}</p>}

      {unlinked.length > 0 && (
        <div className="identity-links">
          {unlinked.map((p) => (
            <button key={p.key} type="button" className={`secondary small identity-link ${p.key}`} disabled={busy !== null}
              onClick={() => void start(p)}>
              {spinning(`link:${p.key}`) ? <Icon icon={faSpinner} spin /> : <ProviderIcon provider={p.key} />} {fmt(t.link, { name: nameOf(p.key) })}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
