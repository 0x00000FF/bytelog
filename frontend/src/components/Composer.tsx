"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, uploadFile } from "@/lib/api-client";
import {
  deleteDraft, draftTarget, findDraft, loadDraft, storeDraft, type ComposerState, type DraftSummary,
} from "@/lib/drafts";
import { formatBytes, formatDateTime } from "@/lib/format";
import {
  encryptFile, openDraft, sealDraft, sealPayload, WrongPasswordError,
  type EncryptedFileRef, type EntryPayload, type Sealed,
} from "@/lib/protected-crypto";
import type { Category, EntryInput, FileInfo, ReferenceInput, Visibility } from "@/lib/types";
import { ReferenceEditor, toInput, toRow, type ReferenceRow } from "./ReferenceEditor";
import { TagInput } from "./TagInput";
import { VISIBILITY } from "./VisibilityBadge";
import { Icon, faCircleExclamation, faFloppyDisk, faLock, faPaperclip, faSpinner, faXmark } from "./icons";

export interface ComposerInitial {
  visibility: Visibility;
  category?: string | null;
  title: string;
  body: string;
  tags: string[];
  references: ReferenceInput[];
  plainFiles: FileInfo[];
  encryptedFiles: EncryptedFileRef[];
  password?: string;
}

const EMPTY: ComposerInitial = {
  visibility: "public", title: "", body: "", tags: [], references: [], plainFiles: [], encryptedFiles: [],
};

const AUTOSAVE_MS = 5000;

/**
 * One editor for posts and replies alike. A protected entry is encrypted here, in the browser:
 * attachments with their own random keys, then title/body/references/file keys under the password.
 * Work in progress is kept as a draft (autosaved); drafts of protected entries are sealed the same way.
 */
export function Composer({
  mode, entryId, parentId, isRoot, initial = EMPTY, protectedThread = false, defaultPassword, onDone, onCancel,
  compact = false, draftId: initialDraftId,
}: {
  mode: "create" | "edit";
  entryId?: string;
  parentId?: string;
  isRoot: boolean;
  initial?: ComposerInitial;
  /** Replying inside a protected thread: the reply is protected, nothing else. */
  protectedThread?: boolean;
  defaultPassword?: string;
  onDone: (id: string) => void;
  onCancel?: () => void;
  compact?: boolean;
  /** Resume this draft (new posts). Reply and edit drafts are found by their target. */
  draftId?: string;
}) {
  const allowed: Visibility[] = protectedThread ? ["protected"] : ["public", "unlisted", "protected", "private"];
  const [visibility, setVisibility] = useState<Visibility>(
    allowed.includes(initial.visibility) ? initial.visibility : allowed[0]);
  const [category, setCategory] = useState(initial.category ?? "");
  const [categories, setCategories] = useState<Category[] | null>(null);
  useEffect(() => {
    if (!isRoot) return;
    let live = true;
    api<Category[]>("/api/categories").then((c) => { if (live) setCategories(c); }).catch(() => {});
    return () => { live = false; };
  }, [isRoot]);
  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  const [tags, setTags] = useState<string[]>(initial.tags);
  const [refs, setRefs] = useState<ReferenceRow[]>(initial.references.map(toRow));
  const [plainFiles, setPlainFiles] = useState(initial.plainFiles);
  const [encryptedFiles, setEncryptedFiles] = useState(initial.encryptedFiles);
  const [newFiles, setNewFiles] = useState<File[]>([]);
  // Until the user types one, follow the thread's password: the reply box mounts before the
  // thread is unlocked, so the default can arrive later.
  const [typedPassword, setTypedPassword] = useState<{ pw: string; pw2: string } | null>(
    initial.password ? { pw: initial.password, pw2: initial.password } : null);
  const password = typedPassword?.pw ?? defaultPassword ?? "";
  const password2 = typedPassword?.pw2 ?? defaultPassword ?? "";
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  const isProtected = visibility === "protected";
  // Already-uploaded files are either plain or encrypted; they cannot switch sides.
  const droppedFiles = isProtected ? plainFiles.length : encryptedFiles.length;

  // ---- drafts -----------------------------------------------------------------------------------

  const target = draftTarget(mode, entryId, parentId);
  const [draftId, setDraftId] = useState<string | null>(initialDraftId ?? null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [offer, setOffer] = useState<DraftSummary | null>(null);
  const [locked, setLocked] = useState<Sealed | null>(null);
  const [unlockPassword, setUnlockPassword] = useState("");
  const savedJson = useRef<string | null>(null);
  const saving = useRef(false);

  const state: ComposerState = useMemo(() => ({
    v: 1, visibility, category, title, body, tags, refs, plainFiles, encryptedFiles,
  }), [visibility, category, title, body, tags, refs, plainFiles, encryptedFiles]);
  const stateJson = useMemo(() => JSON.stringify(state), [state]);
  // Opening an editor must not create a draft by itself: compare against the state it opened with.
  const pristineJson = useRef(stateJson);
  const hasContent = !!(title.trim() || body.trim() || tags.length || refs.length || plainFiles.length
    || encryptedFiles.length || newFiles.length);

  const applyState = useCallback((s: ComposerState) => {
    setVisibility(allowed.includes(s.visibility) ? s.visibility : allowed[0]);
    setCategory(s.category ?? "");
    setTitle(s.title ?? "");
    setBody(s.body ?? "");
    setTags(s.tags ?? []);
    setRefs(s.refs ?? []);
    setPlainFiles(s.plainFiles ?? []);
    setEncryptedFiles(s.encryptedFiles ?? []);
    savedJson.current = JSON.stringify({ ...s, v: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- allowed depends only on protectedThread
  }, [protectedThread]);

  const openSealed = useCallback(async (sealed: Sealed, pw: string) => {
    const s = (await openDraft(pw, sealed)) as ComposerState;
    applyState(s);
    setTypedPassword({ pw, pw2: pw });
    setLocked(null);
  }, [applyState]);

  const resume = useCallback(async (id: string) => {
    const d = await loadDraft(id);
    setDraftId(d.id);
    setSavedAt(d.updatedAt);
    setOffer(null);
    if (!d.sealed) { applyState(d.data as ComposerState); return; }
    const known = initial.password ?? defaultPassword;
    if (known) {
      try { await openSealed(d.data as Sealed, known); return; } catch { /* ask */ }
    }
    setLocked(d.data as Sealed);
  }, [applyState, openSealed, initial.password, defaultPassword]);

  useEffect(() => {
    let live = true;
    if (initialDraftId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- async load; state changes after the fetch
      resume(initialDraftId).catch(() => { if (live) setErrors(["임시저장본을 불러오지 못했습니다."]); });
    } else if (target !== "new") {
      findDraft(target).then((d) => { if (live && d) setOffer(d); }).catch(() => {});
    }
    return () => { live = false; };
    // Run once per target.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, initialDraftId]);

  /** Uploads files picked since the last save, plain or encrypted to match the visibility. */
  async function uploadPending(): Promise<{ plain: FileInfo[]; encrypted: EncryptedFileRef[] }> {
    let plain = plainFiles;
    let encrypted = encryptedFiles;
    if (newFiles.length === 0) return { plain, encrypted };
    for (const f of newFiles) {
      setBusy(`올리는 중: ${f.name}`);
      if (isProtected) {
        const enc = await encryptFile(f);
        const up = await uploadFile(enc.blob, "encrypted.bin", true);
        encrypted = [...encrypted, { id: up.id, name: f.name, type: f.type || "application/octet-stream", size: f.size, key: enc.key, iv: enc.iv }];
      } else {
        const up = await uploadFile(f, f.name, false);
        plain = [...plain, { ...up, encrypted: false }];
      }
    }
    setNewFiles([]);
    setPlainFiles(plain);
    setEncryptedFiles(encrypted);
    return { plain, encrypted };
  }

  async function saveDraft(manual: boolean) {
    if (saving.current || locked) return;
    if (isProtected && password.length < 8) {
      if (manual) setErrors(["비밀번호를 입력하세요."]);
      return;
    }
    saving.current = true;
    try {
      if (manual) setErrors([]);
      const { plain, encrypted } = await uploadPending();
      const snapshot: ComposerState = { ...state, plainFiles: plain, encryptedFiles: encrypted };
      const data = isProtected ? await sealDraft(password, snapshot) : snapshot;
      const saved = await storeDraft(draftId, target, title, isProtected, data);
      setDraftId(saved.id);
      setSavedAt(saved.updatedAt);
      savedJson.current = JSON.stringify(snapshot);
    } catch (err) {
      if (manual) setErrors(err instanceof ApiError ? err.messages : ["임시저장하지 못했습니다."]);
    } finally {
      saving.current = false;
      setBusy(null);
    }
  }

  // Autosave a few seconds after the last change.
  const saveRef = useRef(saveDraft);
  useEffect(() => { saveRef.current = saveDraft; });
  useEffect(() => {
    if (locked || offer || busy || !hasContent) return;
    const unchanged = stateJson === (savedJson.current ?? pristineJson.current);
    if (unchanged && newFiles.length === 0) return;
    const t = setTimeout(() => void saveRef.current(false), AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [stateJson, newFiles.length, locked, offer, busy, hasContent]);

  // ---- publish ----------------------------------------------------------------------------------

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrors([]);
    const references = refs.map(toInput).filter((r): r is ReferenceInput => r !== null);

    if (isProtected) {
      if (password.length < 8) return setErrors(["비밀번호는 8자 이상이어야 합니다."]);
      if (password !== password2) return setErrors(["비밀번호 확인이 일치하지 않습니다."]);
    }

    try {
      const { plain, encrypted } = await uploadPending();
      let input: EntryInput;
      if (isProtected) {
        setBusy("저장하는 중…");
        const payload: EntryPayload = {
          v: 1,
          ...(isRoot ? {} : { title: title.trim() || undefined }),
          body,
          references,
          files: encrypted,
        };
        input = {
          visibility,
          ...(isRoot ? { title, ...(category ? { category } : {}) } : {}),
          tags,
          fileIds: encrypted.map((f) => f.id),
          protection: await sealPayload(password, payload),
        };
      } else {
        input = { visibility, ...(isRoot && category ? { category } : {}), title, body, tags, fileIds: plain.map((f) => f.id), references };
      }

      setBusy("저장하는 중…");
      let id: string;
      if (mode === "create") {
        id = (await api<{ id: string }>("/api/entries", { method: "POST", json: { ...input, parentId } })).id;
      } else {
        await api(`/api/entries/${entryId}`, { method: "PUT", json: input });
        id = entryId!;
      }
      if (draftId) await deleteDraft(draftId).catch(() => {});
      setDraftId(null);
      savedJson.current = stateJson;
      onDone(id);
    } catch (err) {
      setErrors(err instanceof ApiError ? err.messages : [err instanceof Error ? err.message : String(err)]);
    } finally {
      setBusy(null);
    }
  }

  // ---- render -----------------------------------------------------------------------------------

  if (locked) {
    return (
      <form
        className={`composer unlock${compact ? " compact" : ""}`}
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await openSealed(locked, unlockPassword);
          } catch (err) {
            setErrors([err instanceof WrongPasswordError ? err.message : "열지 못했습니다."]);
          }
        }}
      >
        <div className="row">
          <Icon icon={faLock} className="muted" />
          <input type="password" autoComplete="off" placeholder="비밀번호" aria-label="비밀번호"
            value={unlockPassword} onChange={(e) => setUnlockPassword(e.target.value)} />
          <button type="submit" disabled={!unlockPassword}>열기</button>
        </div>
        {errors.length > 0 && <p className="error"><Icon icon={faCircleExclamation} /> {errors[0]}</p>}
      </form>
    );
  }

  return (
    <form className={`composer${compact ? " compact" : ""}`} onSubmit={submit}>
      {offer && (
        <div className="draft-offer">
          <span><Icon icon={faFloppyDisk} /> 임시저장 · {formatDateTime(offer.updatedAt)}</span>
          <span className="draft-offer-actions">
            <button type="button" className="link-button" onClick={() => resume(offer.id).catch(() => setErrors(["임시저장본을 불러오지 못했습니다."]))}>불러오기</button>
            <button type="button" className="link-button danger" onClick={() => { void deleteDraft(offer.id).catch(() => {}); setOffer(null); }}>버리기</button>
          </span>
        </div>
      )}

      {allowed.length > 1 && (
        <fieldset className="visibility-picker">
          <legend className="sr-only">공개 범위</legend>
          {allowed.map((v) => (
            <label key={v} className={visibility === v ? "selected" : ""}>
              <input type="radio" name="visibility" value={v} checked={visibility === v} onChange={() => setVisibility(v)} />
              <Icon icon={VISIBILITY[v].icon} /> {VISIBILITY[v].label}
            </label>
          ))}
        </fieldset>
      )}

      {isRoot && categories && categories.length > 0 && (
        <select className="category-select" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="카테고리">
          <option value="">카테고리 없음</option>
          {categories.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
        </select>
      )}

      {(isRoot || !compact) && (
        <input
          className="title-input"
          placeholder={isRoot ? "제목" : "제목 (선택)"}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required={isRoot}
          maxLength={200}
        />
      )}

      <textarea
        className="body-input plain"
        placeholder={isRoot ? "본문" : "댓글"}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={compact ? 4 : 14}
      />

      <TagInput value={tags} onChange={setTags} />

      <ReferenceEditor rows={refs} onChange={setRefs} />

      <div className="files-editor">
        <ul className="files">
          {(isProtected ? encryptedFiles : plainFiles).map((f) => (
            <li key={f.id} className="file">
              <Icon icon={faPaperclip} /> {f.name} <span className="muted">{formatBytes(f.size)}</span>
              <button type="button" className="icon-button" aria-label="첨부 제거"
                onClick={() => isProtected
                  ? setEncryptedFiles(encryptedFiles.filter((x) => x.id !== f.id))
                  : setPlainFiles(plainFiles.filter((x) => x.id !== f.id))}>
                <Icon icon={faXmark} />
              </button>
            </li>
          ))}
          {newFiles.map((f, i) => (
            <li key={`new-${i}`} className="file">
              <Icon icon={faPaperclip} /> {f.name} <span className="muted">{formatBytes(f.size)} · 새 파일</span>
              <button type="button" className="icon-button" aria-label="첨부 제거" onClick={() => setNewFiles(newFiles.filter((_, j) => j !== i))}>
                <Icon icon={faXmark} />
              </button>
            </li>
          ))}
        </ul>
        {droppedFiles > 0 && (
          <p className="hint warn">기존 첨부 {droppedFiles}개가 빠집니다.</p>
        )}
        <label className="link-button file-picker">
          <Icon icon={faPaperclip} /> 파일 첨부
          <input
            type="file"
            multiple
            onChange={(e) => {
              setNewFiles([...newFiles, ...Array.from(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
        </label>
      </div>

      {isProtected && (
        <div className="password-box">
          <div className="row">
            <input type="password" autoComplete="new-password" placeholder="비밀번호" value={password} onChange={(e) => setTypedPassword({ pw: e.target.value, pw2: password2 })} />
            <input type="password" autoComplete="new-password" placeholder="비밀번호 확인" value={password2} onChange={(e) => setTypedPassword({ pw: password, pw2: e.target.value })} />
          </div>
        </div>
      )}

      {errors.length > 0 && (
        <ul className="error">
          {errors.map((m, i) => <li key={i}><Icon icon={faCircleExclamation} /> {m}</li>)}
        </ul>
      )}

      <div className="actions">
        {savedAt && <span className="muted draft-status">임시저장 {formatDateTime(savedAt)}</span>}
        {onCancel && <button type="button" className="secondary" onClick={onCancel} disabled={!!busy}>취소</button>}
        <button type="button" className="secondary" onClick={() => void saveDraft(true)} disabled={!!busy || !hasContent}>
          <Icon icon={faFloppyDisk} /> 임시저장
        </button>
        <button type="submit" disabled={!!busy}>
          {busy ? <><Icon icon={faSpinner} spin /> {busy}</> : mode === "create" ? (isRoot ? "발행" : "댓글 달기") : "저장"}
        </button>
      </div>
    </form>
  );
}
