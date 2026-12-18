import Link from "next/link";
import type { CommentOptions } from "@/lib/types";
import { ProviderIcon } from "./ProviderIcon";
import { Icon, faRightToBracket } from "./icons";

/** SNS buttons and the member login link, as allowed by the admin. */
export function SignInOptions({ options, returnUrl }: { options: CommentOptions; returnUrl: string }) {
  if (!options.members && options.providers.length === 0) return null;
  return (
    <div className="signin-options">
      {options.providers.map((p) => (
        // A full navigation, not a client-side route: it leaves for the provider.
        <a key={p.key} className={`sns-button ${p.key}`} href={`/api/auth/external/${p.key}?returnUrl=${encodeURIComponent(returnUrl)}`}>
          <ProviderIcon provider={p.key} /> {p.name}
        </a>
      ))}
      {options.members && (
        <Link className="sns-button member" href={`/login?next=${encodeURIComponent(returnUrl)}`}>
          <Icon icon={faRightToBracket} /> 로그인
        </Link>
      )}
    </div>
  );
}
