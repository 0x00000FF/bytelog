export interface TwoFactorState {
  enabled: boolean;
  recoveryCodesLeft: number;
}

export interface Security {
  kind: "local" | "external";
  provider: string | null;
  hasPassword: boolean;
  twoFactor: TwoFactorState;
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
