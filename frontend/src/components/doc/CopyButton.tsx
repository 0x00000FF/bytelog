"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/i18n/client";
import { Icon, faCheck, faCopy } from "../icons";

/** Copies `text` to the clipboard; says so for a moment. */
export function CopyButton({ text, label }: { text: string; label?: string }) {
  const { m } = useI18n();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(t);
  }, [done]);
  const name = done ? m.doc.copied : label ?? m.doc.copy;
  return (
    <button type="button" className={`doc-copy${done ? " done" : ""}`} aria-label={name} title={name}
      onClick={() => { void navigator.clipboard?.writeText(text).then(() => setDone(true), () => {}); }}>
      <Icon icon={done ? faCheck : faCopy} /> {done ? m.doc.copied : m.doc.copy}
    </button>
  );
}
