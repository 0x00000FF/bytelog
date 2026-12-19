"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/client";
import { Icon, faTag, faXmark } from "./icons";

export const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 32;

/** Same rules as the server: '#' stripped, lower-case, spaces → '-', letters/digits/'-'/'_'. */
export function normalizeTag(raw: string): string | null {
  const t = raw.normalize("NFC").trim().replace(/^#+/, "").trim().toLowerCase().replace(/\s+/g, "-");
  if (!t || [...t].length > MAX_TAG_LENGTH) return null;
  return /^[\p{L}\p{N}][\p{L}\p{N}\p{M}_-]*$/u.test(t) ? t : null;
}

/** Tags as removable badges. Typing "," or Enter turns the text into a badge; pasted "a, b, c" becomes three. */
export function TagInput({ value, onChange }: { value: string[]; onChange: (tags: string[]) => void }) {
  const { m, fmt } = useI18n();
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState<string | null>(null);

  const commit = (text: string) => {
    const next = [...value];
    let bad: string | null = null;
    for (const part of text.split(",")) {
      if (!part.trim()) continue;
      const tag = normalizeTag(part);
      if (!tag) { bad = part.trim(); continue; }
      if (!next.includes(tag) && next.length < MAX_TAGS) next.push(tag);
    }
    if (next.length !== value.length) onChange(next);
    setInvalid(bad);
    return bad;
  };

  return (
    <div className="tag-input">
      <ul className="tag-input-list">
        {value.map((t) => (
          <li key={t} className="tag tag-chip">
            <Icon icon={faTag} /> {t}
            <button type="button" className="chip-remove" aria-label={fmt(m.composer.tag.remove, { tag: t })} onClick={() => onChange(value.filter((x) => x !== t))}>
              <Icon icon={faXmark} />
            </button>
          </li>
        ))}
        {value.length < MAX_TAGS && (
          <li className="tag-input-field">
            <input
              value={draft}
              placeholder={value.length === 0 ? m.common.tags : ""}
              aria-label={m.composer.tag.add}
              aria-invalid={invalid !== null}
              onChange={(e) => {
                const v = e.target.value;
                if (v.includes(",")) {
                  const lastComma = v.lastIndexOf(",");
                  commit(v.slice(0, lastComma));
                  setDraft(v.slice(lastComma + 1).trimStart()); // "a, b": no stray space after the comma
                } else {
                  setDraft(v.trimStart());
                  setInvalid(null);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (!commit(draft)) setDraft("");
                } else if (e.key === "Backspace" && draft === "" && value.length > 0) {
                  onChange(value.slice(0, -1));
                }
              }}
              onBlur={() => { if (draft.trim() && !commit(draft)) setDraft(""); }}
            />
          </li>
        )}
      </ul>
      {invalid && <p className="error">{fmt(m.composer.tag.invalid, { tag: invalid })}</p>}
    </div>
  );
}
