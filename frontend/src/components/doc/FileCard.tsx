"use client";

import { HashMismatchError } from "@/lib/doc/files";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import type { ArchiveListing, FileRef } from "@/lib/doc/schema";
import { formatBytes } from "@/lib/format";
import {
  Icon, faCheck, faChevronDown, faCopy, faFile, faFileArrowDown, faFileAudio, faFileCode, faFileImage, faFilePdf,
  faFileVideo, faFileZipper, faSpinner,
} from "../icons";
import { ArchiveTree } from "./file-preview/ArchiveTree";
import { iconKind, previewKind, type PreviewKind } from "./file-preview/kinds";
import { MediaPreview } from "./file-preview/MediaPreview";
import { PdfPreview } from "./file-preview/PdfPreview";
import { TextPreview } from "./file-preview/TextPreview";
import "@/styles/doc.css";
import "@/styles/file-card.css";

export { previewKind, type PreviewKind } from "./file-preview/kinds";
export { TEXT_PREVIEW_BYTES } from "./file-preview/kinds";

const ICONS = {
  archive: faFileZipper, pdf: faFilePdf, text: faFileCode, audio: faFileAudio, video: faFileVideo, image: faFileImage, file: faFile,
};

/** The SHA-256 in monospace with a copy button; a spinner while it is still being computed. */
function Sha({ sha256 }: { sha256: string }) {
  const { m } = useI18n();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <div className="doc-file-sha">
      <span className="doc-file-sha-label">SHA-256</span>
      {sha256 ? (
        <>
          <code title={sha256}>{sha256}</code>
          <button type="button" className={`doc-copy${copied ? " done" : ""}`} aria-label={copied ? m.fileCard.copied : m.fileCard.copySha}
            title={copied ? m.fileCard.copied : m.fileCard.copySha}
            onClick={() => { void navigator.clipboard?.writeText(sha256).then(() => setCopied(true), () => {}); }}>
            <Icon icon={copied ? faCheck : faCopy} />
          </button>
        </>
      ) : (
        <span className="doc-file-sha-pending muted" role="status"><Icon icon={faSpinner} spin /> {m.fileCard.hashing}</span>
      )}
    </div>
  );
}

const TOGGLE_LABEL: Record<PreviewKind, "contents" | "preview" | "play"> = {
  archive: "contents", pdf: "preview", text: "preview", audio: "play", video: "play",
};

/**
 * An attached file: name, type, size, SHA-256 and a download. Archives, PDFs, text files and
 * audio/video have a preview that stays collapsed until opened; its bytes are fetched (and
 * decrypted, for protected posts) through `open` only then. Shared by the editor and the page.
 */
export function FileCard({ file, archive, open, href, actions }: {
  file: FileRef;
  archive?: ArchiveListing;
  /** The original bytes (plain fetch or decrypted): previews and, without href, the download. */
  open: (file: FileRef) => Promise<Blob>;
  /** Plain files: a direct download link (/api/files/{id}); encrypted ones download through `open`. */
  href?: string;
  /** Extra controls on the card's head (the editor's remove/replace buttons). */
  actions?: React.ReactNode;
}) {
  const { m } = useI18n();
  const kind = previewKind(file, archive);
  const [expanded, setExpanded] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Previews refetch when these change, not whenever the parent passes a new function or object.
  const openRef = useRef(open);
  useEffect(() => { openRef.current = open; });
  const openStable = useCallback((f: FileRef) => openRef.current(f), []);
  const fileKey = `${file.id}\n${file.key ?? ""}\n${file.name}\n${file.type}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by what the previews read
  const stableFile = useMemo(() => file, [fileKey]);

  async function download() {
    setError(null);
    setDownloading(true);
    try {
      const blob = await openStable(stableFile);
      const url = URL.createObjectURL(new Blob([blob], { type: "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setError(e instanceof HashMismatchError ? m.doc.hashMismatch : m.fileCard.loadFailed);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="doc-file" data-kind={iconKind(file, archive)}>
      <div className="doc-file-head">
        <Icon icon={ICONS[iconKind(file, archive)]} className="doc-file-icon" />
        <div className="doc-file-main">
          <div className="doc-file-name">{file.name}</div>
          <div className="doc-file-meta">
            <span>{file.type || "application/octet-stream"}</span>
            <span>{formatBytes(file.size)}</span>
          </div>
          <Sha sha256={file.sha256} />
        </div>
        <div className="doc-file-actions">
          {actions}
          {href ? (
            <a className="doc-file-button" href={href} download={file.name}>
              <Icon icon={faFileArrowDown} /> {m.fileCard.download}
            </a>
          ) : (
            <button type="button" className="doc-file-button" onClick={() => void download()} disabled={downloading}>
              <Icon icon={downloading ? faSpinner : faFileArrowDown} spin={downloading} /> {m.fileCard.download}
            </button>
          )}
        </div>
      </div>
      {error && <p className="doc-file-error">{error}</p>}
      {kind && (
        <>
          <button type="button" className="doc-file-toggle" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            <Icon icon={faChevronDown} className="doc-file-chevron" />
            {expanded ? m.fileCard.hide : m.fileCard[TOGGLE_LABEL[kind]]}
          </button>
          {expanded && (
            <div className="doc-file-preview">
              {kind === "archive" && archive && <ArchiveTree archive={archive} />}
              {kind === "pdf" && <PdfPreview file={stableFile} open={openStable} />}
              {kind === "text" && <TextPreview file={stableFile} open={openStable} />}
              {(kind === "audio" || kind === "video") && <MediaPreview file={stableFile} kind={kind} href={href} open={openStable} />}
            </div>
          )}
        </>
      )}
    </div>
  );
}
