"use client";

import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";
import { useI18n } from "@/i18n/client";
import type { Visibility } from "@/lib/types";
import { Icon, faEyeSlash, faGlobe, faLink, faLock } from "./icons";

/** Icons per visibility; the words are `m.common.visibility`. */
export const VISIBILITY: Record<Visibility, { icon: IconDefinition }> = {
  public: { icon: faGlobe },
  unlisted: { icon: faLink },
  protected: { icon: faLock },
  private: { icon: faEyeSlash },
};

export function VisibilityBadge({ visibility, showPublic = false }: { visibility: Visibility; showPublic?: boolean }) {
  const { m } = useI18n();
  if (visibility === "public" && !showPublic) return null;
  return (
    <span className={`badge badge-${visibility}`}>
      <Icon icon={VISIBILITY[visibility].icon} /> {m.common.visibility[visibility]}
    </span>
  );
}
