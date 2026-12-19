"use client";

import { HashMismatchError } from "@/lib/doc/files";
import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/i18n/client";
import type { FileRef } from "@/lib/doc/schema";
import { formatBytes } from "@/lib/format";
import { languageOfFile, tokens, type Token } from "../highlight";
import { TEXT_PREVIEW_BYTES } from "./kinds";
import { PreviewStatus } from "./PreviewStatus";

/** Tokens cut into lines (a token may hold several newlines). */
function toLines(list: Token[]): Token[][] {
  const lines: Token[][] = [[]];
  for (const t of list) {
    const parts = t.text.split("\n");
    parts.forEach((p, i) => {
      if (i > 0) lines.push([]);
      if (p) lines[lines.length - 1].push({ text: p, classes: t.classes });
    });
  }
  if (lines.length > 1 && lines[lines.length - 1].length === 0) lines.pop();
  return lines;
}

/** The first TEXT_PREVIEW_BYTES of a text file, highlighted by its extension, with line numbers. */
export function TextPreview({ file, open }: { file: FileRef; open: (file: FileRef) => Promise<Blob> }) {
  const { m, fmt } = useI18n();
  const [text, setText] = useState<{ code: string; cut: boolean } | null>(null);
  const [failed, setFailed] = useState<boolean | "hash">(false);

  useEffect(() => {
    let live = true;
    open(file)
      .then(async (blob) => {
        const cut = blob.size > TEXT_PREVIEW_BYTES;
        const bytes = new Uint8Array(await blob.slice(0, TEXT_PREVIEW_BYTES).arrayBuffer());
        // stream: an incomplete character at the cut is held back instead of turning into U+FFFD.
        let code = new TextDecoder("utf-8").decode(bytes, { stream: cut });
        if (code.charCodeAt(0) === 0xfeff) code = code.slice(1);
        if (cut && code.lastIndexOf("\n") > 0) code = code.slice(0, code.lastIndexOf("\n"));
        if (live) setText({ code, cut });
      })
      .catch((e: unknown) => { if (live) setFailed(e instanceof HashMismatchError ? "hash" : true); });
    return () => { live = false; };
  }, [file, open]);

  const lines = useMemo(() => (text ? toLines(tokens(text.code, languageOfFile(file.name))) : []), [text, file.name]);

  if (failed) return <PreviewStatus failed={failed} />;
  if (!text) return <PreviewStatus />;
  return (
    <div className="doc-text-preview">
      <pre><code className="hljs">
        {lines.map((line, i) => (
          <span key={i} className="doc-text-line">
            {line.map((t, j) => (t.classes.length ? <span key={j} className={t.classes.join(" ")}>{t.text}</span> : t.text))}
            {"\n"}
          </span>
        ))}
      </code></pre>
      {text.cut && <p className="doc-text-truncated">{fmt(m.fileCard.textTruncated, { size: formatBytes(TEXT_PREVIEW_BYTES) })}</p>}
    </div>
  );
}
