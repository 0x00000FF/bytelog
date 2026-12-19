"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useI18n } from "@/i18n/client";
import { accessHeaders } from "@/lib/access";
import { api } from "@/lib/api-client";
import { sealPayload } from "@/lib/protected-crypto";
import type { ThreadKey } from "@/lib/types";
import { Icon, faCircleExclamation, faSpinner } from "./icons";

/**
 * A reply from someone without an account: name, email and text. In a protected post's thread the
 * text is encrypted with the post's key (the post has to be opened first).
 */
export function GuestReply({ parentId, replyKey, onDone }: {
  parentId: string; replyKey: { locked: boolean; key: ThreadKey | null }; onDone?: () => void;
}) {
  const { m, errorText } = useI18n();
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const { locked, key } = replyKey;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors([]);
    try {
      const content = key
        ? { protection: await sealPayload(key.password, { v: 1, body, references: [], files: [] }, { salt: key.salt, iterations: key.iterations }) }
        : { body };
      await api("/api/entries/guest", { method: "POST", json: { parentId, name, email, ...content }, headers: await accessHeaders(key) });
      setBody("");
      onDone?.();
      router.refresh();
    } catch (err) {
      setErrors(errorText(err, m.auth.guest.failed));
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
      <textarea className="body-input plain" placeholder={m.auth.guest.body} rows={4} value={body} onChange={(e) => setBody(e.target.value)} required />
      {errors.length > 0 && <ul className="error">{errors.map((msg, i) => <li key={i}><Icon icon={faCircleExclamation} /> {msg}</li>)}</ul>}
      <div className="actions">
        <button type="submit" disabled={busy}>{busy && <Icon icon={faSpinner} spin />} {m.auth.guest.submit}</button>
      </div>
    </form>
  );
}
