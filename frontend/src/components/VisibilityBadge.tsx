import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";
import type { Visibility } from "@/lib/types";
import { Icon, faEyeSlash, faGlobe, faLink, faLock } from "./icons";

export const VISIBILITY: Record<Visibility, { label: string; icon: IconDefinition; hint: string }> = {
  public: { label: "공개", icon: faGlobe, hint: "목록에 표시되고 누구나 볼 수 있습니다." },
  unlisted: { label: "링크공개", icon: faLink, hint: "목록에는 없고, 링크를 아는 사람만 볼 수 있습니다." },
  protected: { label: "보호됨", icon: faLock, hint: "비밀번호로 암호화됩니다. 글의 제목과 태그는 목록에 공개됩니다." },
  private: { label: "비공개", icon: faEyeSlash, hint: "작성자만 볼 수 있습니다." },
};

export function VisibilityBadge({ visibility, showPublic = false }: { visibility: Visibility; showPublic?: boolean }) {
  if (visibility === "public" && !showPublic) return null;
  const v = VISIBILITY[visibility];
  return (
    <span className={`badge badge-${visibility}`} title={v.hint}>
      <Icon icon={v.icon} /> {v.label}
    </span>
  );
}
