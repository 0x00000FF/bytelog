"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { formatBytes } from "@/lib/format";
import {
  decryptFile, FileFetchError, openPayload, SAFE_INLINE_TYPES, WrongPasswordError,
  type EncryptedFileRef, type EntryPayload,
} from "@/lib/protected-crypto";
import type { Protection } from "@/lib/types";
import { Icon, faCircleExclamation, faFileArrowDown, faLock, faSpinner, faUnlock } from "./icons";

// ---- passwords known on this page (memory only, never stored) ------------------------------------

interface UnlockCtx {
  known: string[];
  remember: (password: string) => void;
  /** Inside a provider (a nested one then shares it). */
  provided: boolean;
}

const Ctx = createContext<UnlockCtx>({ known: [], remember: () => {}, provided: false });

/**
 * Shares passwords entered in this tab (memory only), so replies in a protected thread open with
 * the root's, and a post opened once opens again while moving around the site. The site layout
 * holds one; a nested provider uses the outer one.
 */
export function UnlockProvider({ children }: { children: React.ReactNode }) {
  const outer = useContext(Ctx);
  const [known, setKnown] = useState<string[]>([]);
  const remember = useCallback(
    (pw: string) => setKnown((k) => (k.includes(pw) ? k : [pw, ...k].slice(0, 3))), []);
  const value = useMemo(() => ({ known, remember, provided: true }), [known, remember]);
  if (outer.provided) return <>{children}</>;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useUnlock = () => useContext(Ctx);

/** Words for the errors lib/protected-crypto throws (it has none of its own); null for others. */
export function useCryptoErrorText() {
  const { m, fmt } = useI18n();
  return useCallback((err: unknown): string | null => {
    if (err instanceof WrongPasswordError) return m.protect.wrongPassword;
    if (err instanceof FileFetchError) return fmt(m.protect.fileFetchFailed, { status: err.status });
    return null;
  }, [m, fmt]);
}

// ---- unlocking ---------------------------------------------------------------------------------

/**
 * Asks for the password and decrypts in the browser (PBKDF2 + AES-GCM via WebCrypto, async).
 * Passwords already entered on the page are tried first, quietly.
 */
export function ProtectedContent({ protection, children, onUnlocked }: {
  protection: Protection;
  children: (payload: EntryPayload) => React.ReactNode;
  onUnlocked?: (payload: EntryPayload, password: string) => void;
}) {
  const { m } = useI18n();
  const { known, remember } = useUnlock();
  const [payload, setPayload] = useState<EntryPayload | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tried = useRef(new Set<string>());
  // While passwords known on the page are tried, show nothing rather than the form.
  const [checking, setChecking] = useState(known.length > 0);

  const attempt = useCallback(async (pw: string, quiet: boolean) => {
    tried.current.add(pw);
    setBusy(true);
    if (!quiet) setError(null);
    try {
      const p = await openPayload(pw, protection);
      setPayload(p);
      remember(pw);
      onUnlocked?.(p, pw);
    } catch (e) {
      if (!quiet) setError(e instanceof WrongPasswordError ? m.protect.wrongPassword : m.protect.decryptFailed);
    } finally {
      setBusy(false);
      if (quiet) setChecking(known.some((k) => !tried.current.has(k)));
    }
  }, [protection, remember, onUnlocked, m, known]);

  useEffect(() => {
    if (payload || busy) return;
    const next = known.find((pw) => !tried.current.has(pw));
    if (next) void attempt(next, true);
  }, [known, payload, busy, attempt]);

  if (payload) return <>{children(payload)}</>;
  if (checking) return null;

  return (
    <form method="post" noValidate
      className="unlock"
      onSubmit={(e) => {
        e.preventDefault();
        if (password) void attempt(password, false);
      }}
    >
      <div className="row">
        <Icon icon={faLock} className="muted" />
        <input
          type="password"
          autoComplete="off"
          placeholder={m.common.password}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-label={m.common.password}
        />
        <button type="submit" disabled={busy || !password}>
          <Icon icon={busy ? faSpinner : faUnlock} spin={busy} /> {m.protect.open}
        </button>
      </div>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
    </form>
  );
}

// ---- encrypted attachments ---------------------------------------------------------------------

export function EncryptedFiles({ files }: { files: EncryptedFileRef[] }) {
  if (files.length === 0) return null;
  return (
    <ul className="files">
      {files.map((f) => <EncryptedFile key={f.id} file={f} />)}
    </ul>
  );
}

function EncryptedFile({ file }: { file: EncryptedFileRef }) {
  const { m } = useI18n();
  const cryptoErrorText = useCryptoErrorText();
  const isImage = SAFE_INLINE_TYPES.has(file.type);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const blob = await decryptFile(file);
      const objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
      return objectUrl;
    } catch (e) {
      setError(cryptoErrorText(e) ?? m.protect.fileDecryptFailed);
      return null;
    } finally {
      setBusy(false);
    }
  }, [file, cryptoErrorText, m]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- previews decrypt as soon as they mount
    if (isImage) void load();
  }, [isImage, load]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const download = async () => {
    const u = url ?? (await load());
    if (!u) return;
    const a = document.createElement("a");
    a.href = u;
    a.download = file.name;
    a.click();
  };

  return (
    <li className="file">
      {isImage && url && (
        // eslint-disable-next-line @next/next/no-img-element -- object URL of a decrypted blob
        <img src={url} alt={file.name} className="attachment-image" />
      )}
      <button type="button" className="link-button" onClick={download} disabled={busy}>
        <Icon icon={busy ? faSpinner : faFileArrowDown} spin={busy} /> {file.name}
      </button>{" "}
      <span className="muted">{formatBytes(file.size)}</span>
      {error && <span className="error"> {error}</span>}
    </li>
  );
}
