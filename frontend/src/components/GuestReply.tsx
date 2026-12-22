"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { newId, type Doc } from "@/lib/doc/schema";
import { useI18n } from "@/i18n/client";
import { accessHeaders } from "@/lib/access";
import { api } from "@/lib/api-client";
import { sealPayload } from "@/lib/protected-crypto";
import type { ThreadKey } from "@/lib/types";
import { Icon, faCircleExclamation, faSpinner } from "./icons";
import { useEditorFeatures } from "./PluginRuntime";
import { BlockEditor } from "./editor/BlockEditor";
import { CaptchaWidget, answerStillGood, useCaptcha } from "./Captcha";
import { docProblem, flaggedBlocks } from "./editor/composer-doc";

const emptyDoc = (): Doc => ({ v: 1, rows: [{ id: newId(), blocks: [{ id: newId(), type: "paragraph", text: [] }] }], refs: [] });

/**
 * A reply from someone without an account: name, email and a document — what comments may hold,
 * never pictures or files (guests upload nothing). In a protected post's thread it is encrypted with
 * the post's key (the post has to be opened first).
 */
export function GuestReply({ parentId, replyKey, onDone }: {
  parentId: string; replyKey: { locked: boolean; key: ThreadKey | null }; onDone?: () => void;
}) {
  const { m, errorText, error: i18nError } = useI18n();
  const comment = useEditorFeatures("comment");
  // Guests upload nothing: no pictures, files or videos, whatever comments may hold.
  const features = useMemo(() => new Set([...comment].filter((k) => k !== "image" && k !== "file" && k !== "video")), [comment]);
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [doc, setDoc] = useState<Doc>(emptyDoc);
  const [docKey, setDocKey] = useState(0);
  const [flagged, setFlagged] = useState<Map<string, string>>(() => new Map());
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const captcha = useCaptcha();
  const [answer, setAnswer] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  const { locked, key } = replyKey;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (docProblem(doc)) return setErrors([m.editor.publish.empty]);
    if (captcha && !answer) return setErrors([i18nError("captcha.required")]);
    setBusy(true);
    setErrors([]);
    setFlagged(new Map());
    try {
      const body = JSON.stringify(doc);
      const content = key
        ? { format: "doc", body: "", protection: await sealPayload(key.password, { v: 1, format: "doc", body, references: [], files: [] }, { salt: key.salt, iterations: key.iterations }) }
        : { format: "doc", body };
      await api("/api/entries/guest", { method: "POST", json: { parentId, name, email, ...content, ...(captcha ? { captcha: answer } : {}) }, headers: await accessHeaders(key) });
      setDoc(emptyDoc());
      setDocKey((k) => k + 1);
      setRound((r) => r + 1);
      onDone?.();
      router.refresh();
    } catch (err) {
      setErrors(errorText(err, m.auth.guest.failed));
      setFlagged(flaggedBlocks(err, doc, i18nError));
      if (!answerStillGood(err)) setRound((r) => r + 1);
    } finally {
      setBusy(false);
    }
  }

  if (locked) return null;
  return (
    <form method="post" noValidate className="composer compact guest-reply" onSubmit={submit}>
      <div className="row">
        <input placeholder={m.auth.guest.name} aria-label={m.auth.guest.name} value={name} maxLength={20} onChange={(e) => setName(e.target.value)} required />
        <input type="email" placeholder={m.auth.guest.email} aria-label={m.auth.guest.email} value={email} maxLength={254} onChange={(e) => setEmail(e.target.value)} required />
      </div>
      <BlockEditor key={docKey} initial={doc} onChange={setDoc} variant="comment" features={features} allowImages={false} flagged={flagged}
        upload={() => Promise.reject(new Error("guests upload nothing"))} encrypted={!!key} />
      {captcha && <CaptchaWidget config={captcha} onToken={setAnswer} round={round} />}
      {errors.length > 0 && <ul className="error">{errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}</ul>}
      <div className="actions">
        <button type="submit" disabled={busy}>{busy && <Icon icon={faSpinner} spin />} {m.auth.guest.submit}</button>
      </div>
    </form>
  );
}
