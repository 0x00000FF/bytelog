"use client";

import { HashMismatchError } from "@/lib/doc/files";
import { useEffect, useState } from "react";
import type { FileRef } from "@/lib/doc/schema";
import { PreviewStatus } from "./PreviewStatus";

/**
 * An audio or video player. Plain files play from their URL (`href`); encrypted ones from an
 * object URL of the decrypted bytes, released when the preview closes.
 */
export function MediaPreview({ file, kind, href, open }: {
  file: FileRef;
  kind: "audio" | "video";
  href?: string;
  open: (file: FileRef) => Promise<Blob>;
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState<boolean | "hash">(false);

  useEffect(() => {
    if (href) return;
    let live = true;
    let url: string | null = null;
    open(file)
      .then((blob) => {
        if (!live) return;
        // Decrypted blobs may come back as octet-stream; the player needs the real type.
        url = URL.createObjectURL(blob.type === file.type ? blob : new Blob([blob], { type: file.type }));
        setBlobUrl(url);
      })
      .catch((e: unknown) => { if (live) setFailed(e instanceof HashMismatchError ? "hash" : true); });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file, href, open]);

  const src = href ?? blobUrl;
  if (failed) return <PreviewStatus failed={failed} />;
  if (!src) return <PreviewStatus />;
  return kind === "audio"
    ? <audio className="doc-media-preview" controls preload="metadata" src={src} />
    : <video className="doc-media-preview" controls preload="metadata" playsInline src={src} />;
}
