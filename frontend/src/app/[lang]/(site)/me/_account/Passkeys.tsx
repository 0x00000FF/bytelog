"use client";

import { useState, useSyncExternalStore } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { usePasswordPrompt } from "@/components/PasswordPrompt";
import {
  Icon, faCheck, faCircleExclamation, faFingerprint, faPen, faPlus, faSpinner, faTrash, faXmark,
} from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { ApiError, api } from "@/lib/api-client";
import { createPasskey, isCeremonyCancelled, passkeysSupported, type PasskeyFlow } from "@/lib/webauthn";
import { describeDevice } from "./device";
import type { Passkey } from "./types";
import "@/styles/account-auth.css";

const NAME_MAX = 60;
const noSubscribe = () => () => {};

type Step = { kind: "idle" } | { kind: "name"; flow: PasskeyFlow | null };

/** The account's passkeys: the list, adding one (password first for password accounts), renaming, deleting. */
export function Passkeys({ initial, hasPassword }: { initial: Passkey[]; hasPassword: boolean }) {
  const { m, fmt, dateTime, error, errorText } = useI18n();
  const confirm = useConfirm();
  const askPassword = usePasswordPrompt();
  const t = m.account.passkeys;
  const supported = useSyncExternalStore(noSubscribe, passkeysSupported, () => false);
  const [list, setList] = useState(initial);
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [added, setAdded] = useState(false);

  const reload = async () => setList(await api<Passkey[]>("/api/me/passkeys"));

  async function run(key: string, call: () => Promise<void>) {
    setBusy(key);
    setErrors([]);
    setAdded(false);
    try {
      await call();
    } catch (err) {
      setErrors(errorText(err, m.common.requestFailed));
      // The options are only good for a few minutes: start the add over.
      if (err instanceof ApiError && err.problem.detail === "passkey.expired") setStep(hasPassword ? { kind: "idle" } : { kind: "name", flow: null });
    } finally {
      setBusy(null);
    }
  }

  /** Password accounts confirm the password first (in a dialog); the API then hands out the options. */
  async function startAdd() {
    setErrors([]);
    setAdded(false);
    setName(describeDevice(navigator.userAgent) ?? "");
    setRenaming(null);
    if (!hasPassword) {
      setStep({ kind: "name", flow: null });
      return;
    }
    const r = m.account.reauth.passkey;
    try {
      const done = await askPassword(
        { title: r.title, description: <><p>{r.what}</p><p>{r.then}</p></>, confirmLabel: r.confirm, icon: faFingerprint },
        (password) => api<PasskeyFlow>("/api/me/passkeys/options", { method: "POST", json: { password } }),
      );
      if (done) setStep({ kind: "name", flow: done.value });
    } catch (err) {
      setErrors(errorText(err, m.common.requestFailed));
    }
  }

  const nameError = (value: string) => {
    const n = value.trim();
    return n.length === 0 || n.length > NAME_MAX ? error(`passkey.name|${NAME_MAX}`) : null;
  };

  function create(e: React.FormEvent) {
    e.preventDefault();
    if (step.kind !== "name") return;
    const invalid = nameError(name);
    if (invalid) {
      setErrors([invalid]);
      return;
    }
    void run("create", async () => {
      const flow = step.flow ?? (await api<PasskeyFlow>("/api/me/passkeys/options", { method: "POST", json: {} }));
      if (!step.flow) setStep({ kind: "name", flow });
      let credential;
      try {
        credential = await createPasskey(flow.options);
      } catch (err) {
        if (isCeremonyCancelled(err)) return;
        throw err;
      }
      await api("/api/me/passkeys", { method: "POST", json: { flowId: flow.flowId, name: name.trim(), credential } });
      await reload();
      setStep({ kind: "idle" });
      setAdded(true);
    });
  }

  function rename(e: React.FormEvent) {
    e.preventDefault();
    if (!renaming) return;
    const invalid = nameError(renaming.name);
    if (invalid) {
      setErrors([invalid]);
      return;
    }
    const { id, name: newName } = renaming;
    void run(`rename:${id}`, async () => {
      await api(`/api/me/passkeys/${encodeURIComponent(id)}`, { method: "PATCH", json: { name: newName.trim() } });
      setList((l) => l.map((p) => (p.id === id ? { ...p, name: newName.trim() } : p)));
      setRenaming(null);
    });
  }

  async function remove(p: Passkey) {
    if (!(await confirm({ message: fmt(t.confirmDelete, { name: p.name }), confirmLabel: m.common.delete, danger: true }))) return;
    void run(`delete:${p.id}`, async () => {
      await api(`/api/me/passkeys/${encodeURIComponent(p.id)}`, { method: "DELETE" });
      setList((l) => l.filter((x) => x.id !== p.id));
    });
  }

  const spinning = (key: string) => busy === key;
  const errorList = errors.length > 0 && (
    <ul className="error">{errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}</ul>
  );
  const cancel = (
    <button type="button" className="link-button" disabled={busy !== null} onClick={() => { setStep({ kind: "idle" }); setErrors([]); }}>
      <Icon icon={faXmark} /> {m.common.cancel}
    </button>
  );

  return (
    <div className="passkeys">
      {list.length > 0 ? (
        <div className="admin-table-wrap">
          <table className="admin-table security-table passkey-table">
            <thead>
              <tr><th>{t.name}</th><th>{t.created}</th><th>{t.lastUsed}</th><th /></tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id} data-passkey={p.id}>
                  <td className="passkey-name">
                    {renaming?.id === p.id ? (
                      <form method="post" noValidate className="passkey-rename" onSubmit={rename}>
                        <input name="passkeyName" aria-label={t.name} value={renaming.name} maxLength={NAME_MAX} autoFocus autoComplete="off"
                          onChange={(e) => setRenaming({ id: p.id, name: e.target.value })}
                          onKeyDown={(e) => { if (e.key === "Escape") setRenaming(null); }} />
                        <button type="submit" className="small" disabled={busy !== null}>
                          <Icon icon={spinning(`rename:${p.id}`) ? faSpinner : faCheck} spin={spinning(`rename:${p.id}`)} /> {m.common.save}
                        </button>
                        <button type="button" className="link-button" onClick={() => setRenaming(null)} aria-label={m.common.cancel}>
                          <Icon icon={faXmark} />
                        </button>
                      </form>
                    ) : (
                      <>
                        <Icon icon={faFingerprint} className="muted" /> <span className="name">{p.name}</span>
                        {p.backedUp && <> <span className="badge badge-synced">{t.synced}</span></>}
                      </>
                    )}
                  </td>
                  <td className="nowrap"><time dateTime={p.createdAt}>{dateTime(p.createdAt)}</time></td>
                  <td className="nowrap">{p.lastUsedAt ? <time dateTime={p.lastUsedAt}>{dateTime(p.lastUsedAt)}</time> : "—"}</td>
                  <td className="row-actions">
                    {renaming?.id !== p.id && (
                      <>
                        <button type="button" className="secondary small" disabled={busy !== null}
                          onClick={() => { setRenaming({ id: p.id, name: p.name }); setErrors([]); }}>
                          <Icon icon={faPen} /> {t.rename}
                        </button>
                        <button type="button" className="secondary small" disabled={busy !== null} onClick={() => remove(p)}>
                          <Icon icon={spinning(`delete:${p.id}`) ? faSpinner : faTrash} spin={spinning(`delete:${p.id}`)} /> {m.common.delete}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted passkeys-empty">{t.empty}</p>
      )}

      {step.kind === "idle" && errorList}
      {added && <p className="success" role="status"><Icon icon={faCheck} /> {t.added}</p>}

      {step.kind === "idle" && supported && (
        <div className="security-actions">
          <button type="button" className="secondary small passkey-add" disabled={busy !== null} onClick={() => void startAdd()}>
            <Icon icon={faPlus} /> {t.add}
          </button>
        </div>
      )}

      {step.kind === "name" && (
        <form method="post" noValidate className="security-box security-form passkey-step" onSubmit={create}>
          <label>
            <span>{t.name}</span>
            <input name="passkeyName" value={name} onChange={(e) => setName(e.target.value)} maxLength={NAME_MAX} required autoFocus autoComplete="off" />
          </label>
          {errorList}
          <div className="actions">
            <button type="submit" disabled={busy !== null}>
              <Icon icon={spinning("create") ? faSpinner : faFingerprint} spin={spinning("create")} /> {t.create}
            </button>
            {cancel}
          </div>
        </form>
      )}
    </div>
  );
}
