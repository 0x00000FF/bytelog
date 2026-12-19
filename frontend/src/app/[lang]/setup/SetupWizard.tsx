"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Select } from "@/components/Select";
import {
  Icon, faArrowLeft, faBoxArchive, faCheck, faChevronRight, faCircleExclamation, faDatabase, faEnvelope, faFeather, faFileContract, faKey,
  faLock, faPlug, faServer, faSpinner, faUpload, faUser,
} from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { ApiError, api } from "@/lib/api-client";
import { formatBytes } from "@/lib/format";
import type { Problem } from "@/lib/types";
import { forgetSite } from "./actions";

export interface SetupStatus {
  databaseConfigured: boolean;
  database: { host: string; port: number; database: string; username: string; sslMode: string } | null;
}

type Mode = "fresh" | "migrate";
type Step = "start" | "license" | "database" | "admin" | "backup" | "done";
type SslMode = "disable" | "prefer" | "require" | "verify-ca" | "verify-full";

const TOKEN_HEADER = "X-Bytelog-Setup-Token";
const MIN_PASSWORD = 8;

/** The site was installed meanwhile (here or elsewhere): the wizard is gone, and the page says so. */
class Gone extends Error {}

/** A problem found here, shown as it is. */
class Shown extends Error {}

function Field({ label, icon, optional, children }: { label: string; icon?: Parameters<typeof Icon>[0]["icon"]; optional?: string; children: React.ReactNode }) {
  return (
    <label className="auth-field">
      <span className="auth-label">{label}{optional && <span className="auth-optional">{optional}</span>}</span>
      <span className="auth-input">
        {icon && <Icon icon={icon} className="auth-input-icon" />}
        {children}
      </span>
    </label>
  );
}

export function SetupWizard({ status: initial, license }: { status: SetupStatus; license: string }) {
  const { m, fmt, errorText } = useI18n();
  const t = m.setup;
  const [step, setStep] = useState<Step>("start");
  const [status, setStatus] = useState(initial);
  const [mode, setMode] = useState<Mode>("fresh");
  const [token, setToken] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [db, setDb] = useState({ host: "localhost", port: "5432", database: "", username: "", password: "", sslMode: "prefer" as SslMode });
  const [checked, setChecked] = useState<string | null>(null);
  const [admin, setAdmin] = useState({ username: "", email: "", password: "", again: "", displayName: "", siteName: "" });
  const [file, setFile] = useState<File | null>(null);
  const [encrypted, setEncrypted] = useState<boolean | null>(null);
  const [backupPassword, setBackupPassword] = useState("");
  const [upload, setUpload] = useState<{ sent: number; total: number } | null>(null);
  const [result, setResult] = useState<{ siteName: string; admins?: string[]; ready: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const router = useRouter();

  useEffect(() => {
    forgetSite().then((forgot) => forgot && router.refresh(), () => {});
  }, [router]);

  const steps: Step[] = ["start", "license", "database", mode === "fresh" ? "admin" : "backup", "done"];
  const at = step === "done" && result?.ready ? steps.length : steps.indexOf(step);

  const database = () => (status.databaseConfigured ? null : { ...db, port: Number(db.port) || 0 });

  /** A setup call with the token; a 404 means the wizard no longer exists. */
  async function call<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
    try {
      return await api<T>(path, { ...init, headers: { [TOKEN_HEADER]: token.trim(), ...init.headers } });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) throw new Gone();
      throw e;
    }
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setErrors([]);
    try {
      await action();
    } catch (e) {
      if (e instanceof Gone) {
        window.location.reload();
        return;
      }
      setUpload(null);
      setErrors(e instanceof Shown ? [e.message] : errorText(e, m.common.requestFailed));
    } finally {
      setBusy(false);
    }
  }

  /** Waits for the site to answer in place of the wizard (same addresses, a moment later). */
  async function siteUp() {
    for (let i = 0; i < 120; i++) {
      try {
        const res = await fetch("/api/auth/state", { cache: "no-store" });
        if (res.ok) return;
      } catch {
        /* restarting */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  const next = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      switch (step) {
        case "start":
          await call("/api/setup/check", { method: "POST" });
          setStatus(await call<SetupStatus>("/api/setup/status"));
          setStep("license");
          break;
        case "license":
          if (!agreed) throw new ApiError(400, { detail: "setup.license" } as Problem);
          await call("/api/setup/check", { method: "POST" });
          setStep("database");
          break;
        case "database": {
          const r = await call<{ serverVersion: string }>("/api/setup/database", { method: "POST", json: database() ?? {} });
          setChecked(r.serverVersion);
          setStep(mode === "fresh" ? "admin" : "backup");
          break;
        }
        case "admin": {
          if (admin.password.length < MIN_PASSWORD) throw new ApiError(400, { detail: `auth.password_length|${MIN_PASSWORD}|256` } as Problem);
          if (admin.password !== admin.again) throw new Shown(t.mismatch);
          const r = await call<{ username: string; siteName: string }>("/api/setup/install", {
            method: "POST",
            json: {
              licenseAccepted: agreed, database: database(), siteName: admin.siteName,
              admin: { username: admin.username, email: admin.email, password: admin.password, displayName: admin.displayName },
            },
          });
          setResult({ siteName: r.siteName, ready: false });
          setStep("done");
          await siteUp();
          await api("/api/auth/login", { method: "POST", json: { username: admin.username, password: admin.password } }).catch(() => {});
          await fetch("/site-installed.json", { method: "POST" }).catch(() => null); // the new site's name on the next page
          setResult({ siteName: r.siteName, ready: true });
          break;
        }
        case "backup": {
          if (!file) throw new ApiError(400, { detail: "setup.backup_required" } as Problem);
          if (!backupPassword) throw new ApiError(400, { detail: "setup.backup_password" } as Problem);
          const r = await restore(file);
          setResult({ siteName: r.siteName, admins: r.admins, ready: false });
          setStep("done");
          await siteUp();
          await fetch("/site-installed.json", { method: "POST" }).catch(() => null); // the new site's name on the next page
          setResult({ siteName: r.siteName, admins: r.admins, ready: true });
          break;
        }
      }
    });
  };

  /** multipart with the fields before the file, sent with XMLHttpRequest for its upload progress. */
  function restore(f: File) {
    const form = new FormData();
    form.append("licenseAccepted", String(agreed));
    if (!status.databaseConfigured) form.append("database", JSON.stringify(database()));
    form.append("password", backupPassword);
    form.append("file", f, f.name);
    return new Promise<{ siteName: string; admins: string[] }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/setup/restore");
      xhr.setRequestHeader("X-Bytelog-Request", "1");
      xhr.setRequestHeader(TOKEN_HEADER, token.trim());
      xhr.upload.onprogress = (e) => setUpload({ sent: e.loaded, total: e.lengthComputable ? e.total : f.size });
      xhr.onload = () => {
        let body: unknown = null;
        try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
        if (xhr.status === 404) reject(new Gone());
        else if (xhr.status >= 200 && xhr.status < 300) resolve(body as { siteName: string; admins: string[] });
        else reject(new ApiError(xhr.status, (body ?? { status: xhr.status }) as Problem));
      };
      xhr.onerror = () => reject(new Shown(m.common.requestFailed));
      xhr.send(form);
    });
  }

  /** The backup's header says whether it is encrypted (magic, version, flags): read from the file here. */
  async function pick(f: File | null) {
    setFile(f);
    setEncrypted(null);
    setErrors([]);
    if (!f) return;
    const head = new Uint8Array(await f.slice(0, 10).arrayBuffer());
    if (new TextDecoder().decode(head.slice(0, 8)) !== "BYTELOGB") {
      setErrors([t.notBackup]);
      return;
    }
    setEncrypted((head[9] & 1) === 1);
  }

  const checkDatabase = () => run(async () => {
    setChecked(null);
    const r = await call<{ serverVersion: string }>("/api/setup/database", { method: "POST", json: database() ?? {} });
    setChecked(r.serverVersion);
  });

  const stepLabel = (s: Step) => (s === "admin" ? t.steps.admin : s === "backup" ? t.steps.backup : t.steps[s]);
  const editDb = (patch: Partial<typeof db>) => { setDb((d) => ({ ...d, ...patch })); setChecked(null); };

  return (
    <div className="auth-panel setup">
      <header className="auth-head">
        <span className="auth-emblem" aria-hidden="true"><Icon icon={faFeather} /></span>
        <h1>{t.title}</h1>
      </header>
      <ol className="setup-steps" aria-label={t.title}>
        {steps.map((s, i) => (
          <li key={s} className={i < at ? "done" : i === at ? "current" : undefined} aria-current={i === at ? "step" : undefined}>
            <span className="setup-step-dot">{i < at ? <Icon icon={faCheck} /> : i + 1}</span>
            <span className="setup-step-label">{stepLabel(s)}</span>
          </li>
        ))}
      </ol>

      <form method="post" noValidate className="auth-form" onSubmit={next}>
        {step === "start" && (
          <>
            <Field label={t.token} icon={faKey}>
              <input name="setup-token" className="setup-token" value={token} autoComplete="off" spellCheck={false} autoFocus
                onChange={(e) => setToken(e.target.value)} />
            </Field>
            <div className="setup-modes" role="radiogroup">
              {(["fresh", "migrate"] as const).map((x) => (
                <label key={x} className={`setup-mode${mode === x ? " selected" : ""}`}>
                  <input type="radio" name="mode" value={x} checked={mode === x} onChange={() => setMode(x)} />
                  <Icon icon={x === "fresh" ? faFeather : faBoxArchive} />
                  <span>{t.modes[x]}</span>
                </label>
              ))}
            </div>
          </>
        )}

        {step === "license" && (
          <>
            <div className="setup-license" tabIndex={0} aria-label={t.license}>
              <Icon icon={faFileContract} className="setup-license-icon" />
              <pre>{license}</pre>
            </div>
            <label className="check setup-agree">
              <input type="checkbox" name="agree" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> {t.agree}
            </label>
          </>
        )}

        {step === "database" && (status.databaseConfigured && status.database ? (
          <div className="setup-db-fixed">
            <span className="auth-label"><Icon icon={faServer} /> {t.db.configured}</span>
            <dl>
              <dt>{t.db.host}</dt><dd><code>{status.database.host}:{status.database.port}</code></dd>
              <dt>{t.db.name}</dt><dd><code>{status.database.database}</code></dd>
              <dt>{t.db.user}</dt><dd><code>{status.database.username}</code></dd>
              <dt>{t.db.ssl}</dt><dd>{t.db.sslModes[status.database.sslMode as SslMode] ?? status.database.sslMode}</dd>
            </dl>
          </div>
        ) : (
          <>
            <div className="setup-row">
              <Field label={t.db.host} icon={faServer}>
                <input name="db-host" value={db.host} autoComplete="off" spellCheck={false} onChange={(e) => editDb({ host: e.target.value })} />
              </Field>
              <Field label={t.db.port}>
                <input name="db-port" inputMode="numeric" value={db.port} className="setup-port" onChange={(e) => editDb({ port: e.target.value.replace(/\D/g, "") })} />
              </Field>
            </div>
            <Field label={t.db.name} icon={faDatabase}>
              <input name="db-name" value={db.database} autoComplete="off" spellCheck={false} onChange={(e) => editDb({ database: e.target.value })} />
            </Field>
            <div className="setup-row">
              <Field label={t.db.user} icon={faUser}>
                <input name="db-user" value={db.username} autoComplete="off" spellCheck={false} onChange={(e) => editDb({ username: e.target.value })} />
              </Field>
              <Field label={t.db.password} icon={faLock}>
                <input name="db-password" type="password" value={db.password} autoComplete="off" onChange={(e) => editDb({ password: e.target.value })} />
              </Field>
            </div>
            <div className="auth-field">
              <span className="auth-label">{t.db.ssl}</span>
              <Select<SslMode>
                label={t.db.ssl}
                value={db.sslMode}
                onChange={(sslMode) => editDb({ sslMode })}
                options={(["disable", "prefer", "require", "verify-ca", "verify-full"] as const).map((v) => ({ value: v, label: t.db.sslModes[v] }))}
              />
            </div>
          </>
        ))}
        {step === "database" && (
          <div className="setup-check">
            <button type="button" className="secondary" disabled={busy} onClick={() => void checkDatabase()}>
              <Icon icon={busy ? faSpinner : faPlug} spin={busy} /> {t.db.check}
            </button>
            {checked && <span className="setup-ok" role="status"><Icon icon={faCheck} /> {fmt(t.db.ok, { version: checked })}</span>}
          </div>
        )}

        {step === "admin" && (
          <>
            <Field label={t.admin.siteName} icon={faFeather}>
              <input name="site-name" value={admin.siteName} maxLength={60} autoComplete="off" onChange={(e) => setAdmin({ ...admin, siteName: e.target.value })} />
            </Field>
            <div className="setup-row">
              <Field label={t.admin.username} icon={faUser}>
                <input name="username" value={admin.username} autoComplete="username" spellCheck={false} onChange={(e) => setAdmin({ ...admin, username: e.target.value })} />
              </Field>
              <Field label={t.admin.displayName} optional={t.optional}>
                <input name="display-name" value={admin.displayName} maxLength={40} autoComplete="name" onChange={(e) => setAdmin({ ...admin, displayName: e.target.value })} />
              </Field>
            </div>
            <Field label={t.admin.email} icon={faEnvelope}>
              <input name="email" type="email" value={admin.email} autoComplete="email" spellCheck={false} onChange={(e) => setAdmin({ ...admin, email: e.target.value })} />
            </Field>
            <div className="setup-row">
              <Field label={t.admin.password} icon={faLock}>
                <input name="password" type="password" value={admin.password} autoComplete="new-password" onChange={(e) => setAdmin({ ...admin, password: e.target.value })} />
              </Field>
              <Field label={t.admin.passwordAgain} icon={faLock}>
                <input name="password-again" type="password" value={admin.again} autoComplete="new-password" onChange={(e) => setAdmin({ ...admin, again: e.target.value })} />
              </Field>
            </div>
          </>
        )}

        {step === "backup" && (
          <>
            <div className="auth-field">
              <span className="auth-label">{t.backup.file}</span>
              <div className="setup-file">
                <input ref={fileInput} type="file" name="backup" accept=".bytelog-backup" hidden onChange={(e) => void pick(e.target.files?.[0] ?? null)} />
                <button type="button" className="secondary" disabled={busy} onClick={() => fileInput.current?.click()}>
                  <Icon icon={faUpload} /> {t.backup.choose}
                </button>
                {file && <span className="setup-file-name">{file.name} <span className="muted">{formatBytes(file.size)}</span></span>}
              </div>
            </div>
            {file && encrypted !== null && (
              <Field label={encrypted ? t.backup.password : t.backup.verifyPassword} icon={faLock}>
                <input name="backup-password" type="password" value={backupPassword} autoComplete="off" onChange={(e) => setBackupPassword(e.target.value)} />
              </Field>
            )}
            {upload && (
              <div className="setup-upload" aria-live="polite">
                <div className="setup-bar"><span style={{ width: `${Math.min(100, (upload.sent / Math.max(1, upload.total)) * 100)}%` }} /></div>
                <span className="muted">{upload.sent < upload.total ? t.backup.uploading : t.backup.restoring} · {formatBytes(upload.sent)} / {formatBytes(upload.total)}</span>
              </div>
            )}
          </>
        )}

        {step === "done" && result && (
          <div className="setup-done" role="status">
            <span className="setup-done-mark"><Icon icon={result.ready ? faCheck : faSpinner} spin={!result.ready} /></span>
            <strong>{result.ready ? (mode === "fresh" ? t.done.installed : t.done.restored) : t.done.starting}</strong>
            <span className="setup-done-site">{result.siteName}</span>
            {result.admins && <span className="muted">{fmt(t.done.admins, { names: result.admins.join(", ") })}</span>}
            {result.ready && (
              <div className="setup-done-links">
                {/* Whole page loads, not the router's: the header around the wizard was drawn before the
                    site existed (no name, nobody signed in), and a client-side move keeps it. */}
                {mode === "fresh" ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a whole page load, on purpose */}
                    <a className="button secondary" href="/">{t.done.site}</a>
                    {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a whole page load, on purpose */}
                    <a className="button" href="/admin">{t.done.admin}</a>
                  </>
                ) : (
                  <>
                    {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a whole page load, on purpose */}
                    <a className="button secondary" href="/">{t.done.site}</a>
                    {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a whole page load, on purpose */}
                    <a className="button" href="/login?next=%2Fadmin">{t.done.login}</a>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {errors.length > 0 && (
          <div className="auth-alert" role="alert"><Icon icon={faCircleExclamation} /><p>{errors.join(" ")}</p></div>
        )}

        {step !== "done" && (
          <div className="setup-nav">
            {at > 0 && (
              <button type="button" className="secondary" disabled={busy || upload !== null} onClick={() => { setErrors([]); setStep(steps[at - 1]); }}>
                <Icon icon={faArrowLeft} /> {t.back}
              </button>
            )}
            <button type="submit" className="auth-submit" disabled={busy}>
              {busy && <Icon icon={faSpinner} spin />}{" "}
              {step === "admin" ? t.admin.install : step === "backup" ? t.backup.restore : <>{t.next} <Icon icon={faChevronRight} /></>}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}
