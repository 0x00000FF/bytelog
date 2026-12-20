"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { BUILTIN_LOCALES, type Locale, type PackInfo } from "@/i18n/config";
import { ApiError, api, uploadFile } from "@/lib/api-client";
import {
  deleteDraft, draftTarget, findDraft, loadDraft, storeDraft, type ComposerState, type DraftSummary,
} from "@/lib/drafts";
import { categoryPath } from "@/lib/categories";
import { formatBytes } from "@/lib/format";
import {
  accessToken, encryptFile, openDraft, sealDraft, sealPayload, WrongPasswordError,
  type EncryptedFileRef, type EntryPayload, type Sealed,
} from "@/lib/protected-crypto";
import { RekeyError } from "@/lib/rekey";
import { accessHeaders } from "@/lib/access";
import type { Category, EntryInput, FileInfo, ReferenceInput, ReplyRewriteInput, ThreadKey, Visibility } from "@/lib/types";
import { toInput, toRow, type ReferenceRow } from "@/lib/reference-rows";
import { useCryptoErrorText } from "./Protected";
import { TagInput } from "./TagInput";
import { VISIBILITY } from "./VisibilityBadge";
import { Icon, faClock, faFolder, faCircleExclamation, faFloppyDisk, faGlobe, faLanguage, faLock, faPaperclip, faSpinner, faXmark } from "./icons";
import { Select, type SelectOption } from "./Select";
import { useChoose } from "./ConfirmDialog";
import { DateTimePicker } from "./DateTimePicker";
import { BlockEditor } from "./editor/BlockEditor";
import { docProblem, filesOf, flaggedBlocks, openingDoc, reconcileFiles, uploadForDoc } from "./editor/composer-doc";
import { DOC_VERSION, docText, type Doc } from "@/lib/doc/schema";
import "@/styles/translate.css";
import "@/styles/categories.css";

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
  /** A protected post's current salt and iterations: kept while its password stays the same. */
  protection?: { salt: string; iterations: number };
  /** Posts: the language written in (null for older posts) and the languages to translate into. */
  lang?: Locale | null;
  translateTo?: Locale[] | null;
  /** Posts: the post's document (format "doc"); posts from before it open converted from the fields above. */
  doc?: Doc | null;
  /** Posts: a private post scheduled to go public then (ISO time). */
  publishAt?: string | null;
}

/** The languages a post can be written in and translated into: the built-in ones and the packs switched on. */
const postLanguages = (packs: readonly PackInfo[]): Locale[] =>
  [...BUILTIN_LOCALES, ...packs.filter((p) => !p.builtin).map((p) => p.code)];
/** The languages a post in `lang` can be translated into. */
const othersOf = (langs: readonly Locale[], lang: Locale) => langs.filter((l) => l !== lang);
const targetsFor = (langs: readonly Locale[], lang: Locale, list: readonly string[] | null | undefined) =>
  othersOf(langs, lang).filter((l) => list?.includes(l));

const isPast = (d: Date) => d.getTime() <= Date.now();

/** The next full hour: where a new schedule starts. */
const nextHour = () => {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return d;
};

const EMPTY: ComposerInitial = {
  visibility: "public", title: "", body: "", tags: [], references: [], plainFiles: [], encryptedFiles: [],
};

const AUTOSAVE_MS = 5000;

/**
 * The category tree as dropdown options: indented in the list, the full path on the button and
 * for type-ahead.
 */
const categoryOptions = (list: Category[]): SelectOption<string>[] => list.map((c) => {
  const path = categoryPath(list, c);
  const prefix = path.slice(0, path.length - c.name.length);
  return {
    value: c.slug,
    text: path,
    label: (
      <span className="category-option" style={{ "--depth": c.depth } as React.CSSProperties}>
        {prefix && <span className="category-option-path">{prefix}</span>}
        {c.name}
      </span>
    ),
  };
});

/**
 * One editor for posts and replies alike. Encrypted content is encrypted here, in the browser:
 * attachments with their own random keys, then title/body/references/file keys under the password.
 * A post is encrypted when protected; a reply when its post is (with the post's key, `threadKey`).
 * Work in progress is kept as a draft (autosaved); drafts of encrypted entries are sealed the same way.
 */
export function Composer({
  mode, entryId, parentId, isRoot, initial = EMPTY, threadKey = null, rekey, onDone, onCancel,
  compact = false, draftId: initialDraftId,
}: {
  mode: "create" | "edit";
  entryId?: string;
  parentId?: string;
  isRoot: boolean;
  initial?: ComposerInitial;
  /** Replies in a protected post's thread: the post's key. Replies are then always encrypted. */
  threadKey?: ThreadKey | null;
  /** Editing a post: re-encodes its replies when its protection changes (null target = plain). */
  rekey?: (target: ThreadKey | null) => Promise<ReplyRewriteInput[]>;
  onDone: (id: string) => void;
  onCancel?: () => void;
  compact?: boolean;
  /** Resume this draft (new posts). Reply and edit drafts are found by their target. */
  draftId?: string;
}) {
  const { m, fmt, plur, dateTime, errorText, locale, error: i18nError, packs, langName } = useI18n();
  const langs = useMemo(() => postLanguages(packs), [packs]);
  const isLang = (l: string | null | undefined): l is Locale => !!l && langs.includes(l);
  const cryptoErrorText = useCryptoErrorText();
  const allowed: Visibility[] = isRoot ? ["public", "unlisted", "protected", "private"] : ["public", "private"];
  const [visibility, setVisibility] = useState<Visibility>(
    allowed.includes(initial.visibility) ? initial.visibility : allowed[0]);
  // A scheduled post is saved as private until its time comes.
  const [publishAt, setPublishAt] = useState<Date | null>(
    () => (isRoot && initial.visibility === "private" && initial.publishAt ? new Date(initial.publishAt) : null));
  const choose = useChoose();
  const [category, setCategory] = useState(initial.category ?? "");
  const [categories, setCategories] = useState<Category[] | null>(null);
  useEffect(() => {
    if (!isRoot) return;
    let live = true;
    api<Category[]>("/api/categories").then((c) => { if (live) setCategories(c); }).catch(() => {});
    return () => { live = false; };
  }, [isRoot]);
  const [lang, setLang] = useState<Locale>(isLang(initial.lang) ? initial.lang : isLang(locale) ? locale : langs[0]);
  /** Empty: no automatic translation. */
  const [translateTo, setTranslateTo] = useState<Locale[]>(() => targetsFor(langs, lang, initial.translateTo));
  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  const [tags, setTags] = useState<string[]>(initial.tags);
  const [refs, setRefs] = useState<ReferenceRow[]>(initial.references.map(toRow));
  const [plainFiles, setPlainFiles] = useState(initial.plainFiles);
  const [encryptedFiles, setEncryptedFiles] = useState(initial.encryptedFiles);
  const [newFiles, setNewFiles] = useState<File[]>([]);
  // Posts are written in the block editor; `docKey` reloads it (a draft opened, files moved).
  const [doc, setDoc] = useState<Doc>(() => (isRoot ? openingDoc(initial) : { v: DOC_VERSION, rows: [], refs: [] }));
  const [docKey, setDocKey] = useState(0);
  const [docBusy, setDocBusy] = useState(0);
  const [flagged, setFlagged] = useState<Map<string, string>>(() => new Map());
  // A post's password is typed here; a reply uses its post's.
  const [typedPassword, setTypedPassword] = useState<{ pw: string; pw2: string } | null>(
    initial.password ? { pw: initial.password, pw2: initial.password } : null);
  const password = isRoot ? typedPassword?.pw ?? "" : threadKey?.password ?? "";
  const password2 = isRoot ? typedPassword?.pw2 ?? "" : threadKey?.password ?? "";
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  const isProtected = isRoot ? visibility === "protected" : threadKey !== null;
  /** Encrypt under the post's salt when replying, or keep a post's salt while its password is unchanged. */
  const keyParams = isRoot
    ? (initial.protection && password === initial.password ? initial.protection : undefined)
    : threadKey ? { salt: threadKey.salt, iterations: threadKey.iterations } : undefined;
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

  const state: ComposerState = useMemo(() => (isRoot
    ? {
        v: 1, visibility, category, title, body: "", tags, refs: [], plainFiles: [], encryptedFiles: [], lang, translateTo, format: "doc", doc,
        ...(publishAt ? { publishAt: publishAt.toISOString() } : {}),
      }
    : { v: 1, visibility, category, title, body, tags, refs, plainFiles, encryptedFiles }),
  [visibility, category, title, body, tags, refs, plainFiles, encryptedFiles, isRoot, lang, translateTo, doc, publishAt]);
  const stateJson = useMemo(() => JSON.stringify(state), [state]);
  // Opening an editor must not create a draft by itself: compare against the state it opened with.
  const pristineJson = useRef(stateJson);
  const hasContent = !!(title.trim() || body.trim() || tags.length || refs.length || plainFiles.length
    || encryptedFiles.length || newFiles.length || (isRoot && (docText(doc).trim() || filesOf(doc).length || doc.refs.length)));
  // Facts the editor fills in by itself (file hashes, image sizes) don't make an opened post a change.
  const silentChange = useRef(false);
  const lastJson = useRef(stateJson);
  useEffect(() => {
    if (silentChange.current && lastJson.current === (savedJson.current ?? pristineJson.current)) {
      if (savedJson.current) savedJson.current = stateJson; else pristineJson.current = stateJson;
    }
    silentChange.current = false;
    lastJson.current = stateJson;
  }, [stateJson]);
  const problem = isRoot ? docProblem(doc) : null;

  const applyState = useCallback((s: ComposerState) => {
    setVisibility(allowed.includes(s.visibility) ? s.visibility : allowed[0]);
    setPublishAt(isRoot && s.visibility === "private" && s.publishAt ? new Date(s.publishAt) : null);
    setCategory(s.category ?? "");
    setTitle(s.title ?? "");
    setBody(s.body ?? "");
    setTags(s.tags ?? []);
    setRefs(s.refs ?? []);
    setPlainFiles(s.plainFiles ?? []);
    setEncryptedFiles(s.encryptedFiles ?? []);
    if (isRoot) {
      setDoc(openingDoc({
        doc: s.doc, body: s.body ?? "", plainFiles: s.plainFiles ?? [], encryptedFiles: s.encryptedFiles ?? [],
        references: (s.refs ?? []).map(toInput).filter((r): r is ReferenceInput => r !== null),
      }));
      setDocKey((k) => k + 1);
      const l = isLang(s.lang) ? s.lang : isLang(initial.lang) ? initial.lang : isLang(locale) ? locale : langs[0];
      setLang(l);
      setTranslateTo(targetsFor(langs, l, s.translateTo ?? initial.translateTo));
    }
    savedJson.current = JSON.stringify({ ...s, v: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- allowed depends only on isRoot
  }, [isRoot, locale, initial.lang, initial.translateTo]);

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
    const known = initial.password ?? threadKey?.password;
    if (known) {
      try { await openSealed(d.data as Sealed, known); return; } catch { /* ask */ }
    }
    setLocked(d.data as Sealed);
  }, [applyState, openSealed, initial.password, threadKey?.password]);

  useEffect(() => {
    let live = true;
    if (initialDraftId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- async load; state changes after the fetch
      resume(initialDraftId).catch(() => { if (live) setErrors([m.composer.draft.loadFailed]); });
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
      setBusy(fmt(m.composer.uploading, { name: f.name }));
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
      if (manual) setErrors([m.composer.passwordRequired]);
      return;
    }
    saving.current = true;
    try {
      if (manual) setErrors([]);
      const { plain, encrypted } = await uploadPending();
      let snapshot: ComposerState = { ...state, plainFiles: plain, encryptedFiles: encrypted };
      // A plain draft must not carry file keys: encrypted files go back to plain first.
      if (isRoot && !isProtected) {
        const fixed = await reconcileFiles(doc, false);
        if (fixed !== doc) { setDoc(fixed); setDocKey((k) => k + 1); snapshot = { ...snapshot, doc: fixed }; }
      }
      const data = isProtected ? await sealDraft(password, snapshot, keyParams) : snapshot;
      const saved = await storeDraft(draftId, target, title, isProtected, data);
      setDraftId(saved.id);
      setSavedAt(saved.updatedAt);
      savedJson.current = JSON.stringify(snapshot);
    } catch (err) {
      if (manual) setErrors(errorText(err, m.composer.draft.saveFailed));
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

    if (isProtected && isRoot) {
      if (password.length < 8) return setErrors([m.composer.passwordTooShort]);
      if (password !== password2) return setErrors([m.composer.passwordMismatch]);
    }
    if (isRoot && docBusy > 0) return setErrors([m.editor.publish.busy]);
    if (isRoot && problem) return setErrors([problem === "empty" ? m.editor.publish.empty : m.editor.publish.ref]);
    if (publishAt && isPast(publishAt)) return setErrors([m.composer.schedule.past]);
    // A private post made visible may take today's date, as if it were published just now.
    let republish = false;
    if (mode === "edit" && isRoot && initial.visibility === "private" && visibility !== "private") {
      const t = m.composer.republish;
      const choice = await choose({ message: t.message, confirmLabel: t.now, alternativeLabel: t.keep });
      if (choice === null) return;
      republish = choice === "confirm";
    }
    const schedule = publishAt ? { publishAt: publishAt.toISOString() } : {};
    setFlagged(new Map());
    let sentDoc = doc;

    try {
      const { plain, encrypted } = await uploadPending();
      let input: EntryInput;
      if (isRoot) {
        // Files uploaded before the visibility changed move to the other side first.
        sentDoc = await reconcileFiles(doc, isProtected, (name) => setBusy(fmt(m.composer.uploading, { name })));
        if (sentDoc !== doc) { setDoc(sentDoc); setDocKey((k) => k + 1); }
        setBusy(m.composer.saving);
        const json = JSON.stringify(sentDoc);
        if (isProtected) {
          const payload: EntryPayload = { v: 1, format: "doc", body: json, references: [], files: [] };
          input = {
            visibility, title, ...(category ? { category } : {}), tags, format: "doc", body: "",
            fileIds: filesOf(sentDoc).map((f) => f.id),
            protection: await sealPayload(password, payload, keyParams),
          };
          if (input.protection) input.protection.accessToken = await accessToken(password, input.protection.salt, input.protection.iterations);
        } else {
          input = { visibility, ...(category ? { category } : {}), title, format: "doc", body: json, tags, fileIds: filesOf(sentDoc).map((f) => f.id) };
        }
      } else if (isProtected) {
        setBusy(m.composer.saving);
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
          protection: await sealPayload(password, payload, keyParams),
        };
        // A protected post carries its access proof; a reply shows it on the request instead.
        if (isRoot && input.protection) {
          input.protection.accessToken = await accessToken(password, input.protection.salt, input.protection.iterations);
        }
      } else {
        input = { visibility, ...(isRoot && category ? { category } : {}), title, body, tags: isRoot ? tags : [], fileIds: plain.map((f) => f.id), references };
      }

      setBusy(m.composer.saving);
      // A post whose protection changes (on, off, or a new password) takes its replies along.
      let replies: ReplyRewriteInput[] | undefined;
      if (mode === "edit" && isRoot && rekey) {
        const before = initial.protection ?? null;
        const after = input.protection ?? null;
        const sameKey = before === null
          ? after === null
          : after !== null && after.salt === before.salt && after.iterations === before.iterations;
        if (!sameKey) replies = await rekey(after ? { password, salt: after.salt, iterations: after.iterations } : null);
      }
      // Posts name their language; protected posts are never translated.
      const language = isRoot ? { lang, translateTo: isProtected ? [] : translateTo } : {};
      let id: string;
      if (mode === "create") {
        id = (await api<{ id: string }>("/api/entries", {
          method: "POST", json: { ...input, ...language, ...schedule, parentId }, headers: await accessHeaders(isRoot ? null : threadKey),
        })).id;
      } else {
        await api(`/api/entries/${entryId}`, { method: "PUT", json: { ...input, ...language, ...schedule, ...(republish ? { republish } : {}), ...(replies ? { replies } : {}) } });
        id = entryId!;
      }
      if (draftId) await deleteDraft(draftId).catch(() => {});
      setDraftId(null);
      savedJson.current = stateJson;
      onDone(id);
    } catch (err) {
      setErrors(err instanceof ApiError ? errorText(err, m.common.saveFailed) : [describeError(err)]);
      if (isRoot) setFlagged(flaggedBlocks(err, sentDoc, i18nError));
    } finally {
      setBusy(null);
    }
  }

  /** Errors thrown in the browser (encryption, re-encoding replies) in the reader's language. */
  function describeError(err: unknown): string {
    if (err instanceof RekeyError) {
      return err.code === "noPassword" ? m.protect.noReplyPassword : fmt(m.protect.attachmentFetchFailed, { name: err.fileName ?? "" });
    }
    return cryptoErrorText(err) ?? (err instanceof Error ? err.message : String(err));
  }

  // ---- render -----------------------------------------------------------------------------------

  if (locked) {
    return (
      <form method="post" noValidate
        className={`composer unlock${compact ? " compact" : ""}`}
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await openSealed(locked, unlockPassword);
          } catch (err) {
            setErrors([err instanceof WrongPasswordError ? m.protect.wrongPassword : m.composer.openFailed]);
          }
        }}
      >
        <div className="row">
          <Icon icon={faLock} className="muted" />
          <input type="password" autoComplete="off" placeholder={m.common.password} aria-label={m.common.password}
            value={unlockPassword} onChange={(e) => setUnlockPassword(e.target.value)} />
          <button type="submit" disabled={!unlockPassword}>{m.protect.open}</button>
        </div>
        {errors.length > 0 && <p className="error"><Icon icon={faCircleExclamation} /> {errors[0]}</p>}
      </form>
    );
  }

  return (
    <form method="post" noValidate className={`composer${compact ? " compact" : ""}`} onSubmit={submit}>
      {offer && (
        <div className="draft-offer">
          <span><Icon icon={faFloppyDisk} /> {fmt(m.composer.draft.offer, { date: dateTime(offer.updatedAt) })}</span>
          <span className="draft-offer-actions">
            <button type="button" className="link-button" onClick={() => resume(offer.id).catch(() => setErrors([m.composer.draft.loadFailed]))}>{m.composer.draft.load}</button>
            <button type="button" className="link-button danger" onClick={() => { void deleteDraft(offer.id).catch(() => {}); setOffer(null); }}>{m.composer.draft.discard}</button>
          </span>
        </div>
      )}

      {allowed.length > 1 && (
        <fieldset className="visibility-picker">
          <legend className="sr-only">{m.composer.visibility}</legend>
          {allowed.map((v) => (
            <label key={v} className={visibility === v && !publishAt ? "selected" : ""}>
              <input type="radio" name="visibility" value={v} checked={visibility === v && !publishAt}
                onChange={() => { setVisibility(v); setPublishAt(null); }} />
              <Icon icon={VISIBILITY[v].icon} /> {m.common.visibility[v]}
            </label>
          ))}
          {isRoot && (
            <label className={publishAt ? "selected" : ""}>
              <input type="radio" name="visibility" value="scheduled" checked={!!publishAt}
                onChange={() => { setVisibility("private"); setPublishAt(nextHour()); }} />
              <Icon icon={faClock} /> {m.composer.schedule.option}
            </label>
          )}
        </fieldset>
      )}

      {publishAt && (
        <DateTimePicker className="schedule-picker" label={m.composer.schedule.at} value={publishAt} onChange={setPublishAt} future />
      )}

      {isRoot && categories && categories.length > 0 && (
        <Select
          className="category-select"
          label={m.common.category}
          value={category}
          onChange={setCategory}
          prefix={<Icon icon={faFolder} className="muted" />}
          options={[{ value: "", label: m.composer.noCategory }, ...categoryOptions(categories)]}
        />
      )}

      {isRoot && (
        <div className="translate-options">
          <Select<Locale>
            className="lang-select"
            label={m.translate.language}
            value={lang}
            onChange={(l) => {
              setLang(l);
              if (translateTo.length > 0) setTranslateTo(othersOf(langs, l));
            }}
            prefix={<Icon icon={faGlobe} className="muted" />}
            options={langs.map((l) => ({ value: l, label: langName(l), lang: l }))}
          />
          {!isProtected && (
            <>
              <label className="check">
                <input type="checkbox" checked={translateTo.length > 0}
                  onChange={(e) => setTranslateTo(e.target.checked ? othersOf(langs, lang) : [])} />
                <Icon icon={faLanguage} className="muted" /> {m.translate.auto}
              </label>
              {translateTo.length > 0 && (
                <fieldset className="visibility-picker translate-targets">
                  <legend className="sr-only">{m.translate.targets}</legend>
                  {othersOf(langs, lang).map((l) => {
                    const on = translateTo.includes(l);
                    return (
                      <label key={l} className={on ? "selected" : ""} lang={l}>
                        <input type="checkbox" checked={on}
                          onChange={() => setTranslateTo(on ? translateTo.filter((x) => x !== l) : othersOf(langs, lang).filter((x) => x === l || translateTo.includes(x)))} />
                        {langName(l)}
                      </label>
                    );
                  })}
                </fieldset>
              )}
            </>
          )}
        </div>
      )}

      {(isRoot || !compact) && (
        <input
          className="title-input"
          placeholder={isRoot ? m.composer.title : m.composer.titleOptional}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required={isRoot}
          maxLength={200}
        />
      )}

      {isRoot ? (
        <BlockEditor key={docKey} initial={doc} lang={lang} flagged={flagged}
          onChange={(d, meta) => { if (meta?.silent) silentChange.current = true; setDoc(d); }}
          onBusy={setDocBusy}
          upload={(f) => uploadForDoc(f, isProtected)} encrypted={isProtected} />
      ) : (
        <>
        <textarea
          className="body-input plain"
          placeholder={isRoot ? m.composer.body : m.composer.comment}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={compact ? 4 : 14}
        />


        <div className="files-editor">
          <ul className="files">
            {(isProtected ? encryptedFiles : plainFiles).map((f) => (
              <li key={f.id} className="file">
                <Icon icon={faPaperclip} /> {f.name} <span className="muted">{formatBytes(f.size)}</span>
                <button type="button" className="icon-button" aria-label={m.composer.removeAttachment}
                  onClick={() => isProtected
                    ? setEncryptedFiles(encryptedFiles.filter((x) => x.id !== f.id))
                    : setPlainFiles(plainFiles.filter((x) => x.id !== f.id))}>
                  <Icon icon={faXmark} />
                </button>
              </li>
            ))}
            {newFiles.map((f, i) => (
              <li key={`new-${i}`} className="file">
                <Icon icon={faPaperclip} /> {f.name} <span className="muted">{formatBytes(f.size)} · {m.composer.newFile}</span>
                <button type="button" className="icon-button" aria-label={m.composer.removeAttachment} onClick={() => setNewFiles(newFiles.filter((_, j) => j !== i))}>
                  <Icon icon={faXmark} />
                </button>
              </li>
            ))}
          </ul>
          {droppedFiles > 0 && (
            <p className="hint warn">{plur(m.composer.droppedFiles, droppedFiles)}</p>
          )}
          <label className="link-button file-picker">
            <Icon icon={faPaperclip} /> {m.composer.attachFile}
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
        </>
      )}

      {isRoot && <TagInput value={tags} onChange={setTags} />}

      {isProtected && isRoot && (
        <div className="password-box">
          <div className="row">
            <input type="password" autoComplete="new-password" placeholder={m.common.password} value={password} onChange={(e) => setTypedPassword({ pw: e.target.value, pw2: password2 })} />
            <input type="password" autoComplete="new-password" placeholder={m.composer.passwordConfirm} value={password2} onChange={(e) => setTypedPassword({ pw: password, pw2: e.target.value })} />
          </div>
        </div>
      )}

      {errors.length > 0 && (
        <ul className="error">
          {errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}
        </ul>
      )}

      <div className="actions">
        {savedAt && <span className="muted draft-status">{fmt(m.composer.draft.savedAt, { date: dateTime(savedAt) })}</span>}
        {onCancel && <button type="button" className="secondary" onClick={onCancel} disabled={!!busy}>{m.common.cancel}</button>}
        <button type="button" className="secondary" onClick={() => void saveDraft(true)} disabled={!!busy || !hasContent}>
          <Icon icon={faFloppyDisk} /> {m.composer.draft.save}
        </button>
        {isRoot && problem === "empty" && <span className="error publish-blocked">{m.editor.publish.empty}</span>}
        <button type="submit" disabled={!!busy || (isRoot && (problem === "empty" || docBusy > 0))}>
          {busy ? <><Icon icon={faSpinner} spin /> {busy}</> : mode === "create" ? (isRoot ? m.composer.publish : m.composer.postComment) : m.common.save}
        </button>
      </div>
    </form>
  );
}
