"use client";

import { useI18n } from "@/i18n/client";
import { formatBytes } from "@/lib/format";
import type { FileInfo } from "@/lib/types";
import { Citation, type CitationProps } from "./Citation";
import { Icon, faFileArrowDown, faQuoteLeft } from "./icons";

/** Plain text only: React escapes it, CSS keeps line breaks. Never rendered as markup. */
export function PlainText({ text, lang }: { text: string; lang?: string }) {
  if (!text) return null;
  return <div className="plain body-text" lang={lang}>{text}</div>;
}

export function Files({ files }: { files: FileInfo[] }) {
  if (files.length === 0) return null;
  return (
    <ul className="files">
      {files.map((f) => (
        <li key={f.id} className="file">
          {f.contentType.startsWith("image/") && (
            // eslint-disable-next-line @next/next/no-img-element -- served by the API with its own headers
            <img src={f.url} alt={f.name} className="attachment-image" loading="lazy" />
          )}
          <a href={f.url} download={f.name}>
            <Icon icon={faFileArrowDown} /> {f.name}
          </a>{" "}
          <span className="muted">{formatBytes(f.size)}</span>
        </li>
      ))}
    </ul>
  );
}

export function References({ refs }: { refs: CitationProps[] }) {
  const { m } = useI18n();
  if (refs.length === 0) return null;
  return (
    <section className="refs">
      <h3><Icon icon={faQuoteLeft} /> {m.entry.references}</h3>
      <ol>
        {refs.map((r, i) => <li key={i} className="citation"><Citation {...r} /></li>)}
      </ol>
    </section>
  );
}
