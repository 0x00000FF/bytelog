"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePasswordPrompt } from "@/components/PasswordPrompt";
import { Icon, faBoxArchive, faCheck, faCircleExclamation, faDownload, faSpinner } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { formatBytes } from "@/lib/format";

const MIN_PASSWORD = 8;

interface Ticket { ticket: string; fileName: string; estimatedBytes: number }
interface Progress { state: "ready" | "running" | "done" | "failed"; bytes: number; estimatedBytes: number }

export interface AdminEvent {
  id: number;
  at: string;
  action: "install" | "backup" | "restore";
  user: string | null;
  ip: string | null;
  details: Record<string, unknown>;
}

/** Backup: options, the backup password twice, the admin's password in the dialog, then a download with its progress. */
export function BackupSection({ onRecorded }: { onRecorded: () => void }) {
  const { m, fmt, errorText } = useI18n();
  const t = m.storage.backup;
  const askPassword = usePasswordPrompt();
  const [encrypt, setEncrypt] = useState(true);
  const [thumbnails, setThumbnails] = useState(true);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [estimate, setEstimate] = useState<number | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [progress, setProgress] = useState<Progress | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let live = true;
    api<{ estimatedBytes: number }>(`/api/admin/backups/estimate?thumbnails=${thumbnails}`)
      .then((r) => live && setEstimate(r.estimatedBytes), () => live && setEstimate(null));
    return () => { live = false; };
  }, [thumbnails]);

  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);

  const follow = useCallback((ticket: string) => {
    if (timer.current) clearInterval(timer.current);
    timer.current = setInterval(async () => {
      try {
        const p = await api<Progress>(`/api/admin/backups/${encodeURIComponent(ticket)}/progress`);
        setProgress(p);
        if (p.state === "done" || p.state === "failed") {
          clearInterval(timer.current!);
          timer.current = null;
          onRecorded();
        }
      } catch {
        clearInterval(timer.current!);
        timer.current = null;
        setProgress((p) => (p ? { ...p, state: "failed" } : p));
      }
    }, 500);
  }, [onRecorded]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const problems: string[] = [];
    if (password.length < MIN_PASSWORD) problems.push(fmt(t.tooShort, { n: MIN_PASSWORD }));
    else if (password !== again) problems.push(t.mismatch);
    setErrors(problems);
    if (problems.length) return;
    try {
      const done = await askPassword(
        { title: t.promptTitle, description: <p>{t.promptBody}</p>, confirmLabel: t.create, icon: faBoxArchive },
        (adminPassword) => api<Ticket>("/api/admin/backups", {
          method: "POST", json: { password: adminPassword, backupPassword: password, encrypt, thumbnails },
        }),
      );
      if (!done) return;
      const ticket = done.value;
      setProgress({ state: "running", bytes: 0, estimatedBytes: ticket.estimatedBytes });
      // The browser downloads it as it is written; the page only follows how far it got.
      const a = document.createElement("a");
      a.href = `/api/admin/backups/${encodeURIComponent(ticket.ticket)}`;
      a.download = ticket.fileName;
      document.body.append(a);
      a.click();
      a.remove();
      setPassword("");
      setAgain("");
      follow(ticket.ticket);
    } catch (err) {
      setErrors(errorText(err, t.failed));
    }
  }

  const running = progress?.state === "running" || progress?.state === "ready";
  // The estimate is rough: the bar stops short of the end until the server says it is done.
  const share = !progress ? 0 : progress.state === "done" ? 100 : Math.min(99, (progress.bytes / Math.max(1, progress.estimatedBytes)) * 100);
  return (
    <section>
      <h2><Icon icon={faBoxArchive} /> {t.title}</h2>
      <form method="post" noValidate className="backup-form" onSubmit={submit}>
        <ul className="setting-rows">
          <li>
            <label className="check">
              <input type="checkbox" name="encrypt" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} disabled={running} /> {t.encrypt}
            </label>
          </li>
          <li>
            <label className="check">
              <input type="checkbox" name="thumbnails" checked={thumbnails} onChange={(e) => setThumbnails(e.target.checked)} disabled={running} /> {t.thumbnails}
            </label>
          </li>
          <li className="backup-passwords">
            <label className="setting-field">
              <span>{encrypt ? t.password : t.verifyPassword}</span>
              <input type="password" name="backup-password" autoComplete="new-password" value={password} disabled={running}
                aria-invalid={errors.length > 0 || undefined} onChange={(e) => { setPassword(e.target.value); setErrors([]); }} />
            </label>
            <label className="setting-field">
              <span>{t.confirm}</span>
              <input type="password" name="backup-password-again" autoComplete="new-password" value={again} disabled={running}
                aria-invalid={errors.length > 0 || undefined} onChange={(e) => { setAgain(e.target.value); setErrors([]); }} />
            </label>
          </li>
        </ul>
        {errors.length > 0 && <p className="error" role="alert"><Icon icon={faCircleExclamation} /> {errors.join(" ")}</p>}
        <div className="actions">
          <button type="submit" disabled={running}>
            <Icon icon={running ? faSpinner : faDownload} spin={running} /> {running ? t.running : t.create}
          </button>
          {estimate !== null && <span className="muted backup-estimate">{t.estimate} ~{formatBytes(estimate)}</span>}
        </div>
        {progress && (
          <div className="backup-progress" aria-live="polite">
            <div className="backup-progress-bar viz-root" role="progressbar" aria-label={t.running}
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share)}>
              <span style={{ width: `${share}%` }} />
            </div>
            <span className="backup-progress-text">
              {progress.state === "done" ? <><Icon icon={faCheck} /> {t.done} </>
                : progress.state === "failed" ? <><Icon icon={faCircleExclamation} /> {t.failed} </> : null}
              {formatBytes(progress.bytes)}
            </span>
          </div>
        )}
      </form>
    </section>
  );
}

/** Installs, backups and restores, newest first. */
export function EventList({ events }: { events: AdminEvent[] | null }) {
  const { m, fmt, dateTime } = useI18n();
  const t = m.storage.events;
  if (!events) return null;
  return (
    <section>
      <h2>{t.title}</h2>
      {events.length === 0 ? <p className="muted">{t.empty}</p> : (
        <ul className="setting-rows admin-events">
          {events.map((e) => {
            const d = e.details;
            const notes: string[] = [];
            if (e.action === "backup") {
              notes.push(d.encrypted ? t.encrypted : t.plain);
              if (typeof d.bytes === "number") notes.push(formatBytes(d.bytes));
              if (d.completed === false) notes.push(t.stopped);
            }
            if (e.action === "restore" && typeof d.siteName === "string" && typeof d.createdAt === "string")
              notes.push(fmt(t.restoredFrom, { site: d.siteName, date: dateTime(d.createdAt) }));
            return (
              <li key={e.id} className={e.action === "backup" && d.completed === false ? "stopped" : undefined}>
                <strong>{t.actions[e.action]}</strong>
                <span className="muted">{dateTime(e.at)}</span>
                <span>{e.user ?? t.setup}</span>
                {e.ip && <code>{e.ip}</code>}
                {notes.length > 0 && <span className="muted">{notes.join(" · ")}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
