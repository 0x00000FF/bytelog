"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/client";
import type { CommentOptions } from "@/lib/types";
import { ProviderIcon } from "./ProviderIcon";
import { Icon, faRightToBracket } from "./icons";

/** SNS buttons and the member login link, as allowed by the admin. */
export function SignInOptions({ options, returnUrl }: { options: CommentOptions; returnUrl: string }) {
  const { m } = useI18n();
  if (!options.members && options.providers.length === 0) return null;
  const providers: Record<string, string> = m.common.providers;
  return (
    <div className="signin-options">
      {options.providers.map((p) => (
        // A full navigation, not a client-side route: it leaves for the provider.
        <a key={p.key} className={`sns-button ${p.key}`} href={`/api/auth/external/${p.key}?returnUrl=${encodeURIComponent(returnUrl)}`}>
          <ProviderIcon provider={p.key} /> {providers[p.key] ?? p.name}
        </a>
      ))}
      {options.members && (
        <Link className="sns-button member" href={`/login?next=${encodeURIComponent(returnUrl)}`}>
          <Icon icon={faRightToBracket} /> {m.auth.login}
        </Link>
      )}
    </div>
  );
}
