import Link from "next/link";
import { entryHref, formatBytes } from "@/lib/format";
import { safeHttpUrl, type PayloadReference } from "@/lib/protected-crypto";
import type { FileInfo, Reference } from "@/lib/types";
import { Icon, faArrowUpRightFromSquare, faFileArrowDown, faQuoteLeft } from "./icons";

/** Plain text only: React escapes it, CSS keeps line breaks. Never rendered as markup. */
export function PlainText({ text }: { text: string }) {
  if (!text) return null;
  return <div className="plain body-text">{text}</div>;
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

function ExternalLink({ url, label }: { url: string; label?: string | null }) {
  const safe = safeHttpUrl(url);
  if (!safe) return <span className="muted">{label ?? url}</span>;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer nofollow ugc">
      {label ?? safe} <Icon icon={faArrowUpRightFromSquare} />
    </a>
  );
}

export function References({ refs }: { refs: Reference[] }) {
  if (refs.length === 0) return null;
  return (
    <section className="refs">
      <h3><Icon icon={faQuoteLeft} /> 레퍼런스</h3>
      <ul>
        {refs.map((r, i) => (
          <li key={i}>
            {r.kind === "url" && r.url ? (
              <ExternalLink url={r.url} label={r.label} />
            ) : r.unavailable || !r.entryId ? (
              <span className="muted">{r.label ? `${r.label} — ` : ""}{r.deleted ? "삭제된 엔트리" : "볼 수 없는 엔트리"}</span>
            ) : (
              <Link href={entryHref(r.entryId)}>
                {r.label ?? r.title ?? r.entryId}
                {r.label && r.title && <span className="muted"> · {r.title}</span>}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** References decrypted from a protected payload: the server never saw them, so check URLs here. */
export function PayloadReferences({ refs }: { refs: PayloadReference[] }) {
  if (refs.length === 0) return null;
  return (
    <section className="refs">
      <h3><Icon icon={faQuoteLeft} /> 레퍼런스</h3>
      <ul>
        {refs.map((r, i) => (
          <li key={i}>
            {r.entryId ? (
              <Link href={entryHref(r.entryId)}>{r.label ?? r.entryId}</Link>
            ) : r.url ? (
              <ExternalLink url={r.url} label={r.label} />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
