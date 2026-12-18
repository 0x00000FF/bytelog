"use client";

import { useEffect, useState } from "react";
import { ApiError, api, uploadFile } from "@/lib/api-client";
import { formatBytes } from "@/lib/format";
import { encryptFile, sealPayload, type EncryptedFileRef, type EntryPayload } from "@/lib/protected-crypto";
import type { Category, EntryInput, FileInfo, ReferenceInput, Visibility } from "@/lib/types";
import { TagInput } from "./TagInput";
import { VISIBILITY } from "./VisibilityBadge";
import { Icon, faCircleExclamation, faPaperclip, faPlus, faSpinner, faXmark } from "./icons";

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

interface RefRow { target: string; label: string }

const ENTRY_ID = /^[A-Za-z0-9]{12}$/;

/** "AbCdEfGh1234", "/e/AbCdEfGh1234" or this site's full permalink → entry; anything else → URL. */
function parseTarget(raw: string): ReferenceInput | null {
  const t = raw.trim();
  if (!t) return null;
  if (ENTRY_ID.test(t)) return { entryId: t };
  try {
    const u = new URL(t, window.location.origin);
    const m = u.pathname.match(/^\/e\/([A-Za-z0-9]{12})\/?$/);
    if (m && u.origin === window.location.origin) return { entryId: m[1] };
  } catch { /* fall through */ }
  return { url: t };
}

const toRow = (r: ReferenceInput): RefRow => ({ target: r.entryId ?? r.url ?? "", label: r.label ?? "" });

/**
 * One editor for posts and replies alike. A protected entry is encrypted here, in the browser:
 * attachments with their own random keys, then title/body/references/file keys under the password.
 */
export function Composer({
  mode, entryId, parentId, isRoot, initial = EMPTY, protectedThread = false, defaultPassword, onDone, onCancel, compact = false,
}: {
  mode: "create" | "edit";
  entryId?: string;
  parentId?: string;
  isRoot: boolean;
  initial?: ComposerInitial;
  /** Replying inside a protected thread: only protected or private are allowed. */
  protectedThread?: boolean;
  defaultPassword?: string;
  onDone: (id: string) => void;
  onCancel?: () => void;
  compact?: boolean;
}) {
  const allowed: Visibility[] = protectedThread ? ["protected", "private"] : ["public", "unlisted", "protected", "private"];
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
  const [refs, setRefs] = useState<RefRow[]>(initial.references.map(toRow));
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

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrors([]);
    const references = refs.map((r) => {
      const p = parseTarget(r.target);
      return p ? { ...p, ...(r.label.trim() ? { label: r.label.trim() } : {}) } : null;
    }).filter((r): r is ReferenceInput => r !== null);

    if (isProtected) {
      if (password.length < 8) return setErrors(["비밀번호는 8자 이상이어야 합니다."]);
      if (password !== password2) return setErrors(["비밀번호 확인이 일치하지 않습니다."]);
    }

    try {
      let input: EntryInput;
      if (isProtected) {
        const files: EncryptedFileRef[] = [...encryptedFiles];
        for (const f of newFiles) {
          setBusy(`올리는 중: ${f.name}`);
          const enc = await encryptFile(f);
          const up = await uploadFile(enc.blob, "encrypted.bin", true);
          files.push({ id: up.id, name: f.name, type: f.type || "application/octet-stream", size: f.size, key: enc.key, iv: enc.iv });
        }
        setBusy("저장하는 중…");
        const payload: EntryPayload = {
          v: 1,
          ...(isRoot ? {} : { title: title.trim() || undefined }),
          body,
          references,
          files,
        };
        const sealed = await sealPayload(password, payload);
        input = {
          visibility,
          ...(isRoot ? { title, ...(category ? { category } : {}) } : {}),
          tags,
          fileIds: files.map((f) => f.id),
          protection: sealed,
        };
      } else {
        const ids = plainFiles.map((f) => f.id);
        for (const f of newFiles) {
          setBusy(`올리는 중: ${f.name}`);
          ids.push((await uploadFile(f, f.name, false)).id);
        }
        input = { visibility, ...(isRoot && category ? { category } : {}), title, body, tags, fileIds: ids, references };
      }

      setBusy("저장하는 중…");
      if (mode === "create") {
        const created = await api<{ id: string }>("/api/entries", { method: "POST", json: { ...input, parentId } });
        onDone(created.id);
      } else {
        await api(`/api/entries/${entryId}`, { method: "PUT", json: input });
        onDone(entryId!);
      }
    } catch (err) {
      setErrors(err instanceof ApiError ? err.messages : [err instanceof Error ? err.message : String(err)]);
    } finally {
      setBusy(null);
    }
  }

  return (
    <form className={`composer${compact ? " compact" : ""}`} onSubmit={submit}>
      <fieldset className="visibility-picker">
        <legend className="sr-only">공개 범위</legend>
        {allowed.map((v) => (
          <label key={v} className={visibility === v ? "selected" : ""}>
            <input type="radio" name="visibility" value={v} checked={visibility === v} onChange={() => setVisibility(v)} />
            <Icon icon={VISIBILITY[v].icon} /> {VISIBILITY[v].label}
          </label>
        ))}
      </fieldset>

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

      <div className="refs-editor">
        {refs.map((r, i) => (
          <div className="row" key={i}>
            <input
              placeholder="URL 또는 엔트리 퍼멀링크/ID"
              value={r.target}
              onChange={(e) => setRefs(refs.map((x, j) => (j === i ? { ...x, target: e.target.value } : x)))}
            />
            <input
              placeholder="설명 (선택)"
              value={r.label}
              onChange={(e) => setRefs(refs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
            />
            <button type="button" className="icon-button" aria-label="레퍼런스 삭제" onClick={() => setRefs(refs.filter((_, j) => j !== i))}>
              <Icon icon={faXmark} />
            </button>
          </div>
        ))}
        <button type="button" className="link-button" onClick={() => setRefs([...refs, { target: "", label: "" }])}>
          <Icon icon={faPlus} /> 레퍼런스 추가
        </button>
      </div>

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
        {onCancel && <button type="button" className="secondary" onClick={onCancel} disabled={!!busy}>취소</button>}
        <button type="submit" disabled={!!busy}>
          {busy ? <><Icon icon={faSpinner} spin /> {busy}</> : mode === "create" ? (isRoot ? "발행" : "댓글 달기") : "저장"}
        </button>
      </div>
    </form>
  );
}
