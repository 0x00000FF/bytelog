"use client";

import { useRef } from "react";
import { useI18n } from "@/i18n/client";
import type { ImageBlock } from "@/lib/doc/schema";
import { useOpenLightbox } from "./DocInteractive";
import { useFileUrl } from "./useFileUrl";

/** An image of the post; a click (or Enter) opens it in the lightbox. */
export function DocImage({ block }: { block: ImageBlock }) {
  const { m } = useI18n();
  const open = useOpenLightbox();
  const { url, failed } = useFileUrl(block.file);
  const button = useRef<HTMLButtonElement>(null);
  if (failed) return <p className="doc-file-error">{m.doc.fileUnavailable}</p>;
  const img = (
    // eslint-disable-next-line @next/next/no-img-element -- served by the API with its own headers (or decrypted here)
    <img src={url ?? undefined} alt={block.alt} width={block.width} height={block.height} loading="lazy" decoding="async"
      style={!url && block.width && block.height ? { aspectRatio: `${block.width} / ${block.height}` } : undefined} />
  );
  if (!open) return img;
  return (
    <button ref={button} type="button" className="doc-image-button" data-image={block.id}
      aria-label={block.alt ? `${block.alt} — ${m.doc.openImage}` : m.doc.openImage}
      onClick={() => open(block.id, button.current)}>
      {img}
    </button>
  );
}
