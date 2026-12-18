import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";
import type { Visibility } from "@/lib/types";
import { Icon, faEyeSlash, faGlobe, faLink, faLock } from "./icons";

export const VISIBILITY: Record<Visibility, { label: string; icon: IconDefinition }> = {
  public: { label: "공개", icon: faGlobe },
  unlisted: { label: "링크공개", icon: faLink },
  protected: { label: "보호됨", icon: faLock },
  private: { label: "비공개", icon: faEyeSlash },
};

export function VisibilityBadge({ visibility, showPublic = false }: { visibility: Visibility; showPublic?: boolean }) {
  if (visibility === "public" && !showPublic) return null;
  const v = VISIBILITY[visibility];
  return (
    <span className={`badge badge-${visibility}`}>
      <Icon icon={v.icon} /> {v.label}
    </span>
  );
}
