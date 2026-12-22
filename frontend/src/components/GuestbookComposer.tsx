"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { ApiError, api } from "@/lib/api-client";
import { deleteDraft, findDraft, loadDraft, storeDraft, type DraftSummary } from "@/lib/drafts";
import { DOC_VERSION, docText, type Doc } from "@/lib/doc/schema";
import { BlockEditor } from "./editor/BlockEditor";
import { CaptchaWidget, answerStillGood, useCaptcha } from "./Captcha";
import { useEditorFeatures } from "./PluginRuntime";
import { filesOf, flaggedBlocks, normalizeDoc, uploadForDoc } from "./editor/composer-doc";
import { VISIBILITY } from "./VisibilityBadge";
import { Icon, faCircleExclamation, faFloppyDisk, faSpinner } from "./icons";
import "@/styles/guestbook.css";

type GuestbookVisibility = "public" | "private";

/** What a guestbook draft holds (the server checks it like the entry it becomes). */
interface GuestbookDraft { v: 1; visibility: GuestbookVisibility; doc: Doc }

const AUTOSAVE_MS = 5000;
const emptyDoc = (): Doc => normalizeDoc({ v: DOC_VERSION, rows: [], refs: [] });

/**
 * Writes in the guestbook: a new entry, a reply in a guestbook thread, or an edit of either. The
 * block editor in its guestbook form (paragraphs and, for members and SNS accounts, pictures).
 * Guests give a name and an email, write in public, and keep no drafts; members' work is kept as
 * a draft like a comment's.
 */
export function GuestbookComposer({
  mode, entryId, parentId, guest = false, initial, onDone, onCancel, compact = false,
}: {
  mode: "create" | "edit";
  entryId?: string;
  /** A reply in a guestbook thread. */
  parentId?: string;
  /** Someone without an account. */
  guest?: boolean;
  initial?: { visibility: GuestbookVisibility; doc: Doc | null };
  onDone: (id: string) => void;
  onCancel?: () => void;
  compact?: boolean;
}) {
  const { m, fmt, dateTime, errorText, error: i18nError } = useI18n();
  const features = useEditorFeatures("guestbook");
  const [visibility, setVisibility] = useState<GuestbookVisibility>(initial?.visibility ?? "public");
  const [doc, setDoc] = useState<Doc>(() => (initial?.doc ? normalizeDoc(initial.doc) : emptyDoc()));
  const [docKey, setDocKey] = useState(0);
  const [docBusy, setDocBusy] = useState(0);
  const [flagged, setFlagged] = useState<Map<string, string>>(() => new Map());
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const scopeCaptcha = useCaptcha();
  const captcha = guest && mode === "create" ? scopeCaptcha : null;
  const [answer, setAnswer] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  const hasContent = docText(doc).trim().length > 0 || filesOf(doc).length > 0;

  // ---- drafts (members) ---------------------------------------------------------------------------
  const target = mode === "edit" ? `edit:${entryId}` : parentId ? `reply:${parentId}` : "guestbook";
  const [draftId, setDraftId] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [offer, setOffer] = useState<DraftSummary | null>(null);
  const state: GuestbookDraft = useMemo(() => ({ v: 1, visibility, doc }), [visibility, doc]);
  const stateJson = useMemo(() => JSON.stringify(state), [state]);
  const savedJson = useRef<string | null>(null);
  const pristineJson = useRef(stateJson);
  const silentChange = useRef(false);
  const lastJson = useRef(stateJson);
  const saving = useRef(false);

  // Facts the editor fills in by itself (image sizes) don't make an opened entry a change.
  useEffect(() => {
    if (silentChange.current && lastJson.current === (savedJson.current ?? pristineJson.current)) {
      if (savedJson.current) savedJson.current = stateJson; else pristineJson.current = stateJson;
    }
    silentChange.current = false;
    lastJson.current = stateJson;
  }, [stateJson]);

  useEffect(() => {
    if (guest) return;
    let live = true;
    findDraft(target).then((d) => { if (live && d) setOffer(d); }).catch(() => {});
    return () => { live = false; };
  }, [guest, target]);

  async function resume(id: string) {
    const d = await loadDraft(id);
    const data = d.data as Partial<GuestbookDraft>;
    setDraftId(d.id);
    setSavedAt(d.updatedAt);
    setOffer(null);
    setVisibility(data.visibility === "private" ? "private" : "public");
    setDoc(data.doc ? normalizeDoc(data.doc) : emptyDoc());
    setDocKey((k) => k + 1);
    savedJson.current = JSON.stringify({ v: 1, visibility: data.visibility ?? "public", doc: data.doc });
  }

  async function saveDraft(manual: boolean) {
    if (guest || saving.current) return;
    saving.current = true;
    try {
      if (manual) setErrors([]);
      const saved = await storeDraft(draftId, target, "", false, state);
      setDraftId(saved.id);
      setSavedAt(saved.updatedAt);
      savedJson.current = stateJson;
    } catch (err) {
      if (manual) setErrors(errorText(err, m.composer.draft.saveFailed));
    } finally {
      saving.current = false;
    }
  }

  const saveRef = useRef(saveDraft);
  useEffect(() => { saveRef.current = saveDraft; });
  useEffect(() => {
    if (guest || offer || busy || docBusy > 0 || !hasContent) return;
    if (stateJson === (savedJson.current ?? pristineJson.current)) return;
    const t = setTimeout(() => void saveRef.current(false), AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [guest, stateJson, offer, busy, docBusy, hasContent]);

  // ---- publish ------------------------------------------------------------------------------------
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrors([]);
    if (docBusy > 0) return setErrors([m.editor.publish.busy]);
    if (!hasContent) return setErrors([m.editor.publish.empty]);
    if (captcha && !answer) return setErrors([i18nError("captcha.required")]);
    setFlagged(new Map());
    setBusy(true);
    try {
      const content = { format: "doc", body: doc };
      let id: string;
      if (mode === "edit") {
        await api(`/api/entries/${entryId}`, { method: "PUT", json: { visibility, ...content } });
        id = entryId!;
      } else if (guest) {
        const path = parentId ? "/api/entries/guest" : "/api/guestbook/guest";
        id = (await api<{ id: string }>(path, { method: "POST", json: { ...(parentId ? { parentId } : {}), name, email, ...content, ...(captcha ? { captcha: answer } : {}) } })).id;
      } else {
        const path = parentId ? "/api/entries" : "/api/guestbook";
        id = (await api<{ id: string }>(path, { method: "POST", json: { ...(parentId ? { parentId } : {}), visibility, ...content } })).id;
      }
      if (draftId) await deleteDraft(draftId).catch(() => {});
      setDraftId(null);
      setSavedAt(null);
      savedJson.current = null;
      if (mode === "create") {
        setDoc(emptyDoc());
        setDocKey((k) => k + 1);
        pristineJson.current = JSON.stringify({ v: 1, visibility, doc: emptyDoc() });
      }
      if (captcha) setRound((r) => r + 1);
      onDone(id);
    } catch (err) {
      setErrors(err instanceof ApiError ? errorText(err, m.common.saveFailed) : [m.common.saveFailed]);
      setFlagged(flaggedBlocks(err, doc, i18nError));
      if (captcha && !answerStillGood(err)) setRound((r) => r + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form method="post" noValidate className={`composer guestbook-composer${compact ? " compact" : ""}`} onSubmit={submit}>
      {offer && (
        <div className="draft-offer">
          <span><Icon icon={faFloppyDisk} /> {fmt(m.composer.draft.offer, { date: dateTime(offer.updatedAt) })}</span>
          <span className="draft-offer-actions">
            <button type="button" className="link-button" onClick={() => resume(offer.id).catch(() => setErrors([m.composer.draft.loadFailed]))}>{m.composer.draft.load}</button>
            <button type="button" className="link-button danger" onClick={() => { void deleteDraft(offer.id).catch(() => {}); setOffer(null); }}>{m.composer.draft.discard}</button>
          </span>
        </div>
      )}

      {guest ? (
        <div className="row guest-fields">
          <input placeholder={m.auth.guest.name} aria-label={m.auth.guest.name} value={name} maxLength={20} autoComplete="name"
            onChange={(e) => setName(e.target.value)} />
          <input type="email" placeholder={m.auth.guest.email} aria-label={m.auth.guest.email} value={email} maxLength={254} autoComplete="email"
            onChange={(e) => setEmail(e.target.value)} />
        </div>
      ) : (
        <fieldset className="visibility-picker">
          <legend className="sr-only">{m.composer.visibility}</legend>
          {(["public", "private"] as const).map((v) => (
            <label key={v} className={visibility === v ? "selected" : ""}>
              <input type="radio" name={`visibility-${target}`} value={v} checked={visibility === v} onChange={() => setVisibility(v)} />
              <Icon icon={VISIBILITY[v].icon} /> {m.common.visibility[v]}
            </label>
          ))}
        </fieldset>
      )}

      <BlockEditor key={docKey} initial={doc} variant="guestbook" features={features} allowImages={!guest} flagged={flagged}
        onChange={(d, meta) => { if (meta?.silent) silentChange.current = true; setDoc(d); }}
        onBusy={setDocBusy}
        upload={(f) => uploadForDoc(f, false)} />

      {captcha && <CaptchaWidget config={captcha} onToken={setAnswer} round={round} />}

      {errors.length > 0 && (
        <ul className="error">
          {errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}
        </ul>
      )}

      <div className="actions">
        {savedAt && <span className="muted draft-status">{fmt(m.composer.draft.savedAt, { date: dateTime(savedAt) })}</span>}
        {onCancel && <button type="button" className="secondary" onClick={onCancel} disabled={busy}>{m.common.cancel}</button>}
        {!guest && (
          <button type="button" className="secondary" onClick={() => void saveDraft(true)} disabled={busy || !hasContent}>
            <Icon icon={faFloppyDisk} /> {m.composer.draft.save}
          </button>
        )}
        <button type="submit" disabled={busy || docBusy > 0}>
          {busy ? <><Icon icon={faSpinner} spin /> {m.composer.saving}</>
            : mode === "edit" ? m.common.save : parentId ? m.composer.postComment : m.pages.guestbook.submit}
        </button>
      </div>
    </form>
  );
}
