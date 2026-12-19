export interface TwoFactorState {
  enabled: boolean;
  recoveryCodesLeft: number;
}

export interface Security {
  kind: "local" | "external";
  provider: string | null;
  hasPassword: boolean;
  twoFactor: TwoFactorState;
  passkeys?: number;
}

/** GET /api/me/email: the confirmed address and one waiting for its link. */
export interface EmailState {
  email: string | null;
  verified: boolean;
  pending: string | null;
}

/** GET /api/me/passkeys items. */
export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  backedUp: boolean;
}

export interface Session {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

export interface LoginEvent {
  at: string;
  ip: string | null;
  userAgent: string | null;
  method: "password" | "sns" | "2fa";
  result: "success" | "wrong_password" | "two_factor_failed" | "suspended";
}

/** GET /api/me/identities items: accounts at other services linked to this one. */
export interface Identity {
  id: number;
  provider: string;
  email: string | null;
  displayName: string | null;
  linkedAt: string;
  lastUsedAt: string | null;
}
