"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Icon, faCheck, faCircleExclamation, faEnvelope, faPaperPlane, faSpinner, faXmark } from "@/components/icons";
import { usePasswordPrompt } from "@/components/PasswordPrompt";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import type { EmailState } from "./types";
import "@/styles/account-auth.css";

type Busy = "change" | "resend" | "cancel";

/** Fills `{name}` placeholders with elements (an address in bold inside a sentence). */
function rich(template: string, parts: Record<string, React.ReactNode>): React.ReactNode[] {
  return template.split(/(\{\w+\})/).map((piece, i) => {
    const key = /^\{(\w+)\}$/.exec(piece)?.[1];
    return key && key in parts ? <span key={i}>{parts[key]}</span> : piece;
  });
}

/** The account's email address: its state, the address waiting for its link, and changing it (password accounts). */
export function EmailSettings({ initial, canChange, mustVerify }: { initial: EmailState; canChange: boolean; mustVerify: boolean }) {
  const router = useRouter();
  const { m, error, errorText } = useI18n();
  const askPassword = usePasswordPrompt();
  const t = m.account.email;
  const [state, setState] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState<Busy | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [sent, setSent] = useState(false);

  async function run(kind: Busy, call: () => Promise<void>) {
    setBusy(kind);
    setErrors([]);
    setSent(false);
    try {
      await call();
    } catch (err) {
      setErrors(errorText(err, m.common.requestFailed));
    } finally {
      setBusy(null);
    }
  }

  const reload = async () => setState(await api<EmailState>("/api/me/email"));

  /** The new address first, then the current password in a dialog that says where the link goes. */
  async function change(e: React.FormEvent) {
    e.preventDefault();
    const next = address.trim();
    setErrors([]);
    setSent(false);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next)) {
      setErrors([error("email.invalid")]);
      return;
    }
    const r = m.account.reauth.email;
    const strong = (text: string) => <strong>{text}</strong>;
    try {
      const done = await askPassword(
        {
          title: state.email || state.pending ? r.title : r.titleAdd,
          description: (
            <>
              <p>{rich(r.what, { email: strong(next) })}</p>
              <p>{r.then}</p>
              {state.email && state.verified && <p>{rich(r.keep, { current: strong(state.email) })}</p>}
            </>
          ),
          confirmLabel: r.confirm,
          icon: faEnvelope,
        },
        (password) => api("/api/me/email", { method: "PUT", json: { email: next, password } }),
      );
      if (!done) return;
      setEditing(false);
      setAddress("");
      await reload();
      setSent(true);
    } catch (err) {
      setErrors(errorText(err, m.common.requestFailed));
    }
  }

  const resend = () => run("resend", async () => {
    await api("/api/me/email/resend", { method: "POST" });
    setSent(true);
  });

  const cancelPending = () => run("cancel", async () => {
    await api("/api/me/email/pending", { method: "DELETE" });
    await reload();
    router.refresh();
  });

  const waiting = state.pending ?? (state.email && !state.verified ? state.email : null);
  const errorList = errors.length > 0 && (
    <ul className="error">{errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}</ul>
  );

  return (
    <div className="security-box email-settings">
      <div className="security-status">
        <Icon icon={faEnvelope} className="muted" />
        {state.email ? <span className="email-address">{state.email}</span> : <span className="muted">{t.none}</span>}
        {state.email && (
          <span className={state.verified ? "badge badge-success" : "badge"}>{state.verified ? t.verified : t.unverified}</span>
        )}
        {mustVerify && !state.verified && <span className="badge badge-failure email-required">{t.required}</span>}
        <span className="spacer" />
        {canChange && !editing && (
          <button type="button" className="secondary small" disabled={busy !== null}
            onClick={() => { setEditing(true); setErrors([]); setSent(false); }}>
            {state.email || state.pending ? t.change : t.add}
          </button>
        )}
      </div>

      {waiting && (
        <div className="security-status email-pending">
          <span className="badge badge-pending">{t.pending}</span>
          <span className="email-address">{waiting}</span>
          <span className="spacer" />
          <button type="button" className="secondary small" disabled={busy !== null} onClick={resend}>
            <Icon icon={busy === "resend" ? faSpinner : faPaperPlane} spin={busy === "resend"} /> {t.resend}
          </button>
          {state.pending && (
            <button type="button" className="link-button" disabled={busy !== null} onClick={cancelPending}>
              {busy === "cancel" ? <Icon icon={faSpinner} spin /> : <Icon icon={faXmark} />} {t.cancelPending}
            </button>
          )}
        </div>
      )}

      {!editing && errorList}
      {sent && <p className="success email-sent" role="status"><Icon icon={faCheck} /> {t.sent}</p>}

      {editing && (
        <form method="post" noValidate className="security-form security-step" onSubmit={change}>
          <label>
            <span>{t.newAddress}</span>
            <input type="email" name="email" autoComplete="email" value={address} onChange={(e) => setAddress(e.target.value)} required autoFocus />
          </label>
          {errorList}
          <div className="actions">
            <button type="submit" disabled={busy !== null}>
              <Icon icon={busy === "change" ? faSpinner : faPaperPlane} spin={busy === "change"} /> {t.submit}
            </button>
            <button type="button" className="link-button" disabled={busy !== null}
              onClick={() => { setEditing(false); setErrors([]); setAddress(""); }}>
              <Icon icon={faXmark} /> {m.common.cancel}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
