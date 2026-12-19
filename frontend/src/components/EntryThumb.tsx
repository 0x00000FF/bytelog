"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/client";
import type { Thumbnail } from "@/lib/types";
import { Icon, faPlay } from "./icons";
import "@/styles/entry-thumb.css";

/** A list item's thumbnail on its right: the post's picked image, or a video's poster with a play mark. */
export function EntryThumb({ thumb, href }: { thumb: Thumbnail | null | undefined; href: string }) {
  const { m } = useI18n();
  if (!thumb) return null;
  return (
    <Link href={href} className={`entry-thumb${thumb.video ? " video" : ""}`} tabIndex={-1} aria-hidden={thumb.video ? undefined : true}
      aria-label={thumb.video ? m.doc.videoMark : undefined}>
      {/* eslint-disable-next-line @next/next/no-img-element -- the API's re-encoded thumbnail */}
      <img src={thumb.url} width={thumb.width} height={thumb.height} alt={thumb.alt} loading="lazy" decoding="async" />
      {thumb.video && <span className="entry-thumb-play" aria-hidden="true"><Icon icon={faPlay} /></span>}
    </Link>
  );
}

/** "사진 n장" for a photo post. */
export function PhotoBadge({ thumb }: { thumb: Thumbnail | null | undefined }) {
  const { plur, m } = useI18n();
  if (!thumb || thumb.shape !== "image") return null;
  return <span className="photo-badge">{plur(m.doc.photos, Math.max(1, thumb.images))}</span>;
}
