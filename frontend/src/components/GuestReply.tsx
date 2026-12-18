"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiError, api } from "@/lib/api-client";
import { sealPayload } from "@/lib/protected-crypto";
import { useUnlock } from "./Protected";
import { Icon, faCircleExclamation, faSpinner } from "./icons";

/**
 * A reply from someone without an account: name, email and text. In a protected thread the text is
 * encrypted with the thread's password (the thread has to be opened first).
 */
export function GuestReply({ parentId, protectedThread, onDone }: { parentId: string; protectedThread: boolean; onDone?: () => void }) {
  const router = useRouter();
  const { known } = useUnlock();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const locked = protectedThread && known.length === 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors([]);
    try {
      const content = protectedThread
        ? { visibility: "protected", protection: await sealPayload(known[0], { v: 1, body, references: [], files: [] }) }
        : { visibility: "public", body };
      await api("/api/entries/guest", { method: "POST", json: { parentId, name, email, ...content } });
      setBody("");
      onDone?.();
      router.refresh();
    } catch (err) {
      setErrors(err instanceof ApiError ? err.messages : ["등록하지 못했습니다."]);
    } finally {
      setBusy(false);
    }
  }

  if (locked) return null;
  return (
    <form className="composer compact guest-reply" onSubmit={submit}>
      <div className="row">
        <input placeholder="이름" aria-label="이름" value={name} maxLength={20} onChange={(e) => setName(e.target.value)} required />
        <input type="email" placeholder="이메일" aria-label="이메일" value={email} maxLength={254} onChange={(e) => setEmail(e.target.value)} required />
      </div>
      <textarea className="body-input plain" placeholder="댓글" rows={4} value={body} onChange={(e) => setBody(e.target.value)} required />
      {errors.length > 0 && <ul className="error">{errors.map((m, i) => <li key={i}><Icon icon={faCircleExclamation} /> {m}</li>)}</ul>}
      <div className="actions">
        <button type="submit" disabled={busy}>{busy && <Icon icon={faSpinner} spin />} 댓글 달기</button>
      </div>
    </form>
  );
}
