"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Loading } from "@/components/Loading";
import {
  Icon, faCheck, faCircleExclamation, faKey, faPalette, faPuzzlePiece, faSliders, faSpinner, faTrash, faTriangleExclamation, faUpload,
} from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { labelIn } from "@/lib/plugins";
import { extensionsChanged } from "./actions";
import { groupFingerprint, type ExtensionInfo, type ExtensionsState, type Inspection, type Signature } from "./shared";
import "@/styles/extensions-admin.css";

const MAX_PACKAGE = 2 * 1024 * 1024;

export function SignatureBadge({ sig }: { sig: Signature | null }) {
  const { m } = useI18n();
  const t = m.extensions.signature;
  if (!sig) return null;
  const [cls, text] = sig.status === "valid"
    ? sig.trusted ? ["sig-trusted", t.trusted] : ["sig-untrusted", t.untrusted]
    : sig.status === "unknown_key" ? ["sig-unknown", t.unknownKey]
      : sig.status === "invalid" ? ["sig-invalid", t.invalid] : ["sig-none", t.unsigned];
  return <span className={`badge sig-badge ${cls}`}><Icon icon={sig.status === "valid" ? faKey : faTriangleExclamation} /> {text}</span>;
}

/** Who made it, as the package says, and who signed it, as the key says. */
export function Maker({ info, sig }: { info: ExtensionInfo; sig: Signature | null }) {
  const { m } = useI18n();
  const t = m.extensions;
  const a = info.author;
  return (
    <dl className="ext-facts">
      <dt>{t.by}</dt>
      <dd>
        <span className="ext-author">{a.name}</span>
        {a.email && <> · <a href={`mailto:${a.email}`}>{a.email}</a></>}
        {a.url && <> · <a href={a.url}>{a.url}</a></>}
      </dd>
      {sig && sig.status !== "unsigned" && (sig.userIds.length > 0 || sig.fingerprint) && (
        <>
          <dt>{t.signature.signer}</dt>
          <dd className="ext-signer">
            {/* The key's fingerprint is what was checked; a name in an untrusted key is only its claim. */}
            {sig.fingerprint && <code className="ext-fp ext-fp-main" title={t.signature.fingerprint}>{groupFingerprint(sig.fingerprint)}</code>}
            {!sig.fingerprint && sig.keyId && <code className="ext-fp ext-fp-main">{sig.keyId}</code>}
            {sig.userIds.length > 0 && (sig.trusted
              ? <span className="ext-author">{sig.userIds.join(", ")}</span>
              : <span className="ext-claimed">{t.signature.claimed} {sig.userIds.join(", ")}</span>)}
          </dd>
        </>
      )}
      {info.homepage && <><dt>{t.homepage}</dt><dd><a href={info.homepage}>{info.homepage}</a></dd></>}
      {info.license && <><dt>{t.license}</dt><dd>{info.license}</dd></>}
    </dl>
  );
}

export function ExtensionsAdmin() {
  const { m, errorText, error: codeText, locale } = useI18n();
  const t = m.extensions;
  const router = useRouter();
  const confirm = useConfirm();
  const [state, setState] = useState<ExtensionsState | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [review, setReview] = useState<{ file: File; inspection: Inspection } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(() => api<ExtensionsState>("/api/admin/extensions").then(setState, () => setLoadError(true)), []);
  useEffect(() => { void load(); }, [load]);

  /** After a change: every page (this one too) renders with it. */
  const changed = async () => {
    await extensionsChanged();
    await load();
    router.refresh();
  };

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      await changed();
    } catch (err) {
      setError(errorText(err, m.common.saveFailed).join(" "));
      await load();
    } finally {
      setBusy(null);
    }
  };

  async function choose(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (file.size > MAX_PACKAGE) return setError(codeText("extension.too_large"));
    setBusy("inspect");
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      const inspection = await api<Inspection>("/api/admin/extensions/inspect", { method: "POST", body: form });
      setReview({ file, inspection });
    } catch (err) {
      setError(errorText(err, m.common.saveFailed).join(" "));
    } finally {
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  }

  const remove = (x: ExtensionInfo) => async () => {
    const message = (x.kind === "plugin" ? t.confirmRemovePlugin : t.confirmRemove).replace("{name}", x.name);
    if (!(await confirm({ message, confirmLabel: t.remove, danger: true }))) return;
    await run(`remove:${x.kind}:${x.id}`, () => api(`/api/admin/extensions/${x.kind}/${encodeURIComponent(x.id)}`, { method: "DELETE" }));
  };
  const setEnabled = (x: ExtensionInfo, enabled: boolean) => {
    if (x.kind === "plugin") setState((s) => s && { ...s, plugins: s.plugins.map((p) => (p.id === x.id ? { ...p, enabled } : p)) });
    return run(`enable:${x.kind}:${x.id}`, () => api(`/api/admin/extensions/${x.kind}/${encodeURIComponent(x.id)}`, { method: "PUT", json: { enabled } }));
  };

  if (loadError) return <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>;
  if (!state) return <Loading />;

  return (
    <div className="settings-list extensions-admin">
      <section>
        <h2>{t.safeMode.title}</h2>
        <ul className="setting-rows">
          <li>
            <label className="check">
              <input type="checkbox" checked={state.safeMode} disabled={state.safeModeForced || busy !== null}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  setState((x) => x && { ...x, safeMode: enabled });
                  // The whole page loads again: nothing of a theme or plugin stays in it.
                  void run("safe", () => api("/api/admin/extensions/safe-mode", { method: "PUT", json: { enabled } })).then(() => location.reload());
                }} />
              {" "}{t.safeMode.label}
            </label>
            {state.safeModeForced && <span className="muted ext-forced">{t.safeMode.forced}</span>}
          </li>
        </ul>
      </section>

      <section>
        <div className="ext-section-head">
          <h2>{t.themes} · {t.plugins}</h2>
          <input ref={input} type="file" accept=".zip,application/zip" hidden onChange={(e) => choose(e.target.files?.[0])} />
          <button type="button" onClick={() => input.current?.click()} disabled={busy !== null}>
            <Icon icon={busy === "inspect" ? faSpinner : faUpload} spin={busy === "inspect"} /> {t.upload}
          </button>
        </div>
        {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      </section>

      <section>
        <h2><Icon icon={faPalette} /> {t.themes}</h2>
        <ul className="ext-list">
          {state.themes.map((x) => (
            <li key={x.id} className={`ext-card${x.enabled ? " active" : ""}`}>
              <div className="ext-card-head">
                <strong className="ext-name">{x.name}</strong>
                <span className="muted ext-version">{x.version}</span>
                {x.builtin && <span className="badge">{t.builtin}</span>}
                {x.enabled && <span className="badge badge-active"><Icon icon={faCheck} /> {t.active}</span>}
                {!x.builtin && <SignatureBadge sig={x.signature} />}
              </div>
              {x.description && <p className="ext-desc">{x.description}</p>}
              <Maker info={x} sig={x.signature} />
              <div className="ext-actions">
                {!x.enabled && (
                  <button type="button" className="secondary" disabled={busy !== null} onClick={() => setEnabled(x, true)}>{t.apply}</button>
                )}
                <Link className="button secondary" href={`/admin/extensions/theme/${encodeURIComponent(x.id)}`}><Icon icon={faSliders} /> {t.customize}</Link>
                {!x.builtin && !x.enabled && (
                  <button type="button" className="link-button danger" disabled={busy !== null} onClick={remove(x)}><Icon icon={faTrash} /> {t.remove}</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2><Icon icon={faPuzzlePiece} /> {t.plugins}</h2>
        {state.plugins.length === 0 ? <p className="muted">{t.noPlugins}</p> : (
          <ul className="ext-list">
            {state.plugins.map((x) => (
              <li key={x.id} className={`ext-card${x.enabled ? " active" : ""}`}>
                <div className="ext-card-head">
                  <strong className="ext-name">{x.name}</strong>
                  <span className="muted ext-version">{x.version}</span>
                  <SignatureBadge sig={x.signature} />
                </div>
                {x.description && <p className="ext-desc">{x.description}</p>}
                <Maker info={x} sig={x.signature} />
                {x.blocks.length > 0 && (
                  <p className="ext-blocks"><span className="muted">{t.blocks}</span> {x.blocks.map((b) => labelIn(b.label, locale, b.name)).join(", ")}</p>
                )}
                <div className="ext-actions">
                  <label className="check">
                    <input type="checkbox" checked={x.enabled} disabled={busy !== null} onChange={(e) => setEnabled(x, e.target.checked)} /> {t.enabled}
                  </label>
                  <button type="button" className="link-button danger" disabled={busy !== null} onClick={remove(x)}><Icon icon={faTrash} /> {t.remove}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <TrustedKeys state={state} onChanged={load} />

      {review && (
        <InstallDialog file={review.file} inspection={review.inspection} onClose={() => setReview(null)}
          onInstalled={async () => { setReview(null); await changed(); }} />
      )}
    </div>
  );
}

/** The overlay before installing: what it is, who made it, who signed it, and what installing means. */
function InstallDialog({ file, inspection, onClose, onInstalled }: {
  file: File; inspection: Inspection; onClose: () => void; onInstalled: () => Promise<void>;
}) {
  const { m, plur, errorText } = useI18n();
  const t = m.extensions;
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [trust, setTrust] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { info, signature: sig, existing } = inspection;
  const runsCode = info.kind === "plugin" || !!info.features?.script;

  useEffect(() => {
    dialog.current?.showModal();
    cancel.current?.focus();
  }, []);

  async function install(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      form.append("trustKey", trust ? "true" : "false");
      await api("/api/admin/extensions", { method: "POST", body: form });
      dialog.current?.close();
      await onInstalled();
    } catch (err) {
      setError(errorText(err, m.common.saveFailed).join(" "));
      setBusy(false);
    }
  }

  const close = () => { dialog.current?.close(); onClose(); };

  return (
    <dialog ref={dialog} className="confirm-dialog install-dialog" aria-labelledby="install-title"
      onCancel={(e) => { e.preventDefault(); if (!busy) close(); }}>
      <form method="post" noValidate onSubmit={install}>
        <p className="install-kind muted">{t.kinds[info.kind]}</p>
        <h2 id="install-title" className="install-title">
          {info.name} <span className="muted ext-version">{existing ? `${existing.version} → ${info.version}` : info.version}</span>
        </h2>
        {info.description && <p className="ext-desc">{info.description}</p>}
        <Maker info={info} sig={sig} />
        <p className="install-sig"><SignatureBadge sig={sig} /> <span className="muted">{plur(t.review.files, inspection.files.length)}</span></p>
        {existing && (existing.signature?.fingerprint ?? null) !== (sig.fingerprint ?? null) && (
          <p className="install-change">
            <span className="muted">{t.review.previousSigner}</span>{" "}
            {existing.signature?.fingerprint ? <code className="ext-fp">{groupFingerprint(existing.signature.fingerprint)}</code> : t.signature.unsigned}
          </p>
        )}
        {existing?.downgrade && <p className="install-change warn"><Icon icon={faTriangleExclamation} /> {t.review.downgrade}</p>}
        {existing?.disables && <p className="install-change warn"><Icon icon={faTriangleExclamation} /> {t.review.disables}</p>}

        <div className={`install-warning${runsCode ? " code" : ""}`} role="note">
          <Icon icon={faTriangleExclamation} />
          <div>
            <p>{runsCode ? t.review.warningPlugin : t.review.warningTheme}</p>
            {!(sig.status === "valid" && sig.trusted) && <p>{t.review.unverified}</p>}
          </div>
        </div>

        {sig.status === "valid" && !sig.trusted && (
          <label className="check install-trust">
            <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} /> {t.signature.trustKey}
          </label>
        )}
        {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
        <div className="actions">
          <button ref={cancel} type="button" className="secondary" onClick={close} disabled={busy}>{m.common.cancel}</button>
          <button type="submit" className="danger" disabled={busy || sig.status === "invalid"}>
            {busy && <Icon icon={faSpinner} spin />} {existing ? t.review.update : t.review.install}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function TrustedKeys({ state, onChanged }: { state: ExtensionsState; onChanged: () => Promise<unknown> }) {
  const { m, errorText, dateTime } = useI18n();
  const t = m.extensions.keys;
  const confirm = useConfirm();
  const [armored, setArmored] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!armored.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/admin/extensions/keys", { method: "POST", json: { armored } });
      setArmored("");
      await onChanged();
    } catch (err) {
      setError(errorText(err, m.common.saveFailed).join(" "));
    } finally {
      setBusy(false);
    }
  }

  const remove = (fp: string) => async () => {
    if (!(await confirm({ message: t.confirmRemove, confirmLabel: m.extensions.remove, danger: true }))) return;
    try {
      await api(`/api/admin/extensions/keys/${encodeURIComponent(fp)}`, { method: "DELETE" });
      await onChanged();
    } catch (err) {
      setError(errorText(err, m.common.deleteFailed).join(" "));
    }
  };

  return (
    <section>
      <h2><Icon icon={faKey} /> {t.title}</h2>
      {state.trustedKeys.length === 0 ? <p className="muted">{t.none}</p> : (
        <ul className="ext-keys">
          {state.trustedKeys.map((k) => (
            <li key={k.fingerprint}>
              <div>
                <span className="ext-author">{k.userIds.join(", ") || k.fingerprint.slice(-16)}</span>
                <code className="ext-fp">{groupFingerprint(k.fingerprint)}</code>
                <span className="muted ext-added">{dateTime(k.addedAt)}</span>
              </div>
              <button type="button" className="icon-button" aria-label={m.extensions.remove} title={m.extensions.remove} onClick={remove(k.fingerprint)}>
                <Icon icon={faTrash} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form method="post" noValidate className="ext-key-form" onSubmit={add}>
        <label className="setting-field">
          <span>{t.armored}</span>
          <textarea rows={4} value={armored} onChange={(e) => setArmored(e.target.value)} spellCheck={false} className="ext-armored"
            placeholder="-----BEGIN PGP PUBLIC KEY BLOCK-----" />
        </label>
        {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
        <div className="actions">
          <button type="submit" disabled={busy || !armored.trim()}><Icon icon={busy ? faSpinner : faKey} spin={busy} /> {t.add}</button>
        </div>
      </form>
    </section>
  );
}
