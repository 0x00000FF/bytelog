import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";
import { Icon, faBuildingLock, faFacebook, faGithub, faGoogle, faLinkedin, faXTwitter } from "./icons";

const BRAND: Record<string, IconDefinition> = {
  google: faGoogle, github: faGithub, facebook: faFacebook, linkedin: faLinkedin, x: faXTwitter,
  // The generic OpenID Connect provider: a company or school sign-in, no brand of its own.
  oidc: faBuildingLock,
};

/** Font Awesome has no Naver or Kakao marks; these follow their sign-in button symbols. */
function NaverMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect width="24" height="24" rx="5" fill="#03C75A" />
      <path fill="#fff" d="M14.03 12.36 9.74 6.2H6.2v11.6h3.77v-6.16l4.29 6.16h3.54V6.2h-3.77z" />
    </svg>
  );
}

function KakaoMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect width="24" height="24" rx="5" fill="#FEE500" />
      <path fill="#191919" d="M12 5.4c-4.25 0-7.7 2.7-7.7 6.04 0 2.15 1.43 4.04 3.6 5.11l-.73 2.67c-.07.24.2.43.41.29l3.19-2.11c.4.05.81.08 1.23.08 4.25 0 7.7-2.7 7.7-6.04S16.25 5.4 12 5.4z" />
    </svg>
  );
}

export function ProviderIcon({ provider }: { provider: string }) {
  if (provider === "naver") return <NaverMark />;
  if (provider === "kakao") return <KakaoMark />;
  const icon = BRAND[provider];
  return icon ? <Icon icon={icon} className={`brand-icon ${provider}`} /> : null;
}
