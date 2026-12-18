import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";
import { Icon, faComment, faFacebook, faGithub, faGoogle, faLinkedin, faXTwitter } from "./icons";

const BRAND: Record<string, IconDefinition> = {
  google: faGoogle, github: faGithub, facebook: faFacebook, linkedin: faLinkedin, x: faXTwitter,
};

/** Font Awesome brand icons; Naver and Kakao are not in Font Awesome, so they get a lettered/bubble badge. */
export function ProviderIcon({ provider }: { provider: string }) {
  if (provider === "naver") return <span className="brand-badge naver" aria-hidden="true">N</span>;
  if (provider === "kakao") return <span className="brand-badge kakao" aria-hidden="true"><Icon icon={faComment} /></span>;
  const icon = BRAND[provider];
  return icon ? <Icon icon={icon} className={`brand-icon ${provider}`} /> : null;
}
