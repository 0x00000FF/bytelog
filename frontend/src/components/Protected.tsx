"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { formatBytes } from "@/lib/format";
import {
  decryptFile, openPayload, SAFE_INLINE_TYPES, WrongPasswordError,
  type EncryptedFileRef, type EntryPayload,
} from "@/lib/protected-crypto";
import type { Protection } from "@/lib/types";
import { Icon, faCircleExclamation, faFileArrowDown, faLock, faSpinner, faUnlock } from "./icons";

// ---- passwords known on this page (memory only, never stored) ------------------------------------

interface UnlockCtx {
  known: string[];
  remember: (password: string) => void;
}

const Ctx = createContext<UnlockCtx>({ known: [], remember: () => {} });

/** Shares passwords entered on this page, so replies in a protected thread open with the root's. */
export function UnlockProvider({ children }: { children: React.ReactNode }) {
  const [known, setKnown] = useState<string[]>([]);
  const remember = useCallback(
    (pw: string) => setKnown((k) => (k.includes(pw) ? k : [pw, ...k].slice(0, 3))), []);
  const value = useMemo(() => ({ known, remember }), [known, remember]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useUnlock = () => useContext(Ctx);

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
  const { known, remember } = useUnlock();
  const [payload, setPayload] = useState<EntryPayload | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tried = useRef(new Set<string>());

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
      if (!quiet) setError(e instanceof WrongPasswordError ? e.message : "복호화하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }, [protection, remember, onUnlocked]);

  useEffect(() => {
    if (payload || busy) return;
    const next = known.find((pw) => !tried.current.has(pw));
    if (next) void attempt(next, true);
  }, [known, payload, busy, attempt]);

  if (payload) return <>{children(payload)}</>;

  return (
    <form
      className="unlock"
      onSubmit={(e) => {
        e.preventDefault();
        if (password) void attempt(password, false);
      }}
    >
      <p className="muted">
        <Icon icon={faLock} /> 비밀번호로 보호된 내용입니다. 복호화는 이 브라우저에서만 이루어집니다.
      </p>
      <div className="row">
        <input
          type="password"
          autoComplete="off"
          placeholder="비밀번호"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-label="비밀번호"
        />
        <button type="submit" disabled={busy || !password}>
          <Icon icon={busy ? faSpinner : faUnlock} spin={busy} /> 열기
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
      setError(e instanceof Error ? e.message : "파일을 복호화하지 못했습니다.");
      return null;
    } finally {
      setBusy(false);
    }
  }, [file]);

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
      <span className="muted">{formatBytes(file.size)} · <Icon icon={faLock} /> 암호화됨</span>
      {error && <span className="error"> {error}</span>}
    </li>
  );
}
