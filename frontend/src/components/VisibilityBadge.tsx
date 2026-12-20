"use client";

import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";
import { useI18n } from "@/i18n/client";
import type { Visibility } from "@/lib/types";
import { Icon, faClock, faEyeSlash, faGlobe, faLink, faLock } from "./icons";

/** Icons per visibility; the words are `m.common.visibility`. */
export const VISIBILITY: Record<Visibility, { icon: IconDefinition }> = {
  public: { icon: faGlobe },
  unlisted: { icon: faLink },
  protected: { icon: faLock },
  private: { icon: faEyeSlash },
};

/** A post's visibility; a private one scheduled to go public (`publishAt`) says when. */
export function VisibilityBadge({ visibility, showPublic = false, publishAt }: {
  visibility: Visibility; showPublic?: boolean; publishAt?: string | null;
}) {
  const { m, fmt, dateTime } = useI18n();
  if (visibility === "public" && !showPublic) return null;
  if (visibility === "private" && publishAt) {
    return (
      <span className="badge badge-scheduled">
        <Icon icon={faClock} /> {fmt(m.common.scheduled, { date: dateTime(publishAt) })}
      </span>
    );
  }
  return (
    <span className={`badge badge-${visibility}`}>
      <Icon icon={VISIBILITY[visibility].icon} /> {m.common.visibility[visibility]}
    </span>
  );
}
