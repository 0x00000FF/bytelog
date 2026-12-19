"use client";

import { ProviderIcon } from "@/components/ProviderIcon";
import { Icon, faBan, faShieldHalved, faUserShield } from "@/components/icons";
import { useI18n } from "@/i18n/client";

export type UserKind = "local" | "external" | "guest";

/** GET /api/admin/users items. */
export interface UserAdmin {
  username: string;
  name: string;
  kind: UserKind;
  provider: string | null;
  email: string | null;
  isAdmin: boolean;
  suspended: boolean;
  twoFactor: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  posts: number;
  comments: number;
  you: boolean;
  avatarUrl?: string | null;
  emailVerified?: boolean;
  pendingEmail?: string | null;
  passkeys?: number;
}

export interface UserSession {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  ip: string | null;
  userAgent: string | null;
}

export interface LoginEvent {
  at: string;
  ip: string | null;
  userAgent: string | null;
  method: string;
  result: string;
}

/** An account at another service linked to the user. */
export interface UserIdentity {
  id: number;
  provider: string;
  email: string | null;
  displayName: string | null;
  linkedAt: string;
  lastUsedAt: string | null;
}

/** GET /api/admin/users/{username}. */
export interface UserAdminDetail extends UserAdmin {
  sessions: UserSession[];
  logins: LoginEvent[];
  identities?: UserIdentity[];
}

/** The contract's flat shape, or the user nested under `user` next to its sessions, sign-ins and identities. */
export type UserAdminDetailResponse = UserAdminDetail
  | { user: UserAdmin; sessions: UserSession[]; logins: LoginEvent[]; identities?: UserIdentity[] };

export const detailOf = (d: UserAdminDetailResponse): UserAdminDetail =>
  "user" in d ? { ...d.user, sessions: d.sessions, logins: d.logins, identities: d.identities } : d;

export const userHref = (username: string) => `/admin/users/${encodeURIComponent(username)}`;

/** Member, guest, or the SNS the account signs in with. */
export function KindBadge({ user }: { user: UserAdmin }) {
  const { m } = useI18n();
  if (user.kind === "external" && user.provider) {
    const name = (m.common.providers as Record<string, string>)[user.provider]
      ?? (user.provider === "oidc" ? m.admin.settings.oidc : user.provider);
    return <span className="badge badge-kind"><ProviderIcon provider={user.provider} /> {name}</span>;
  }
  return <span className="badge badge-kind">{m.users.kinds[user.kind]}</span>;
}

/** Admin, suspended and "you" marks next to a name. */
export function UserBadges({ user }: { user: UserAdmin }) {
  const { m } = useI18n();
  return (
    <>
      {user.isAdmin && <span className="badge badge-admin"><Icon icon={faUserShield} /> {m.users.admin}</span>}
      {user.suspended && <span className="badge badge-suspended"><Icon icon={faBan} /> {m.users.statuses.suspended}</span>}
      {user.you && <span className="badge badge-you">{m.users.you}</span>}
    </>
  );
}

export function TwoFactorMark() {
  const { m } = useI18n();
  return (
    <span className="two-factor-mark" title={m.users.twoFactor} aria-label={m.users.twoFactor} role="img">
      <Icon icon={faShieldHalved} />
    </span>
  );
}
