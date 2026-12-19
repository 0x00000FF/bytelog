/** A row of a sign-in list (`GET /api/me/logins`, `logins` of `GET /api/admin/users/{username}`). */
export interface LoginRow {
  id: number;
  at: string;
  ip: string | null;
  userAgent: string | null;
  method: string;
  result: string;
  countryCode: string | null;
  city: string | null;
  /** "sns" sign-ins: the provider key. */
  provider?: string | null;
}

export interface Geo {
  countryCode: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  timeZone: string | null;
  asn: number | null;
  organization: string | null;
  private: boolean;
}

export interface Seen {
  count: number;
  firstSeen: string | null;
}

/** `GET /api/me/logins/{id}`, `GET /api/admin/users/{username}/logins/{id}`. */
export interface LoginDetailDto {
  id: number;
  at: string;
  ip: string | null;
  userAgent: string | null;
  method: string;
  result: string;
  acceptLanguage: string | null;
  clientHints: Record<string, string> | null;
  geo: Geo | null;
  /** Whatever `collectFingerprint()` sent. */
  fingerprint: Record<string, unknown> | null;
  fingerprintHash: string | null;
  sessionId: string | null;
  sessionLive: boolean;
  sameFingerprint: Seen;
  sameIp: Seen;
  /** Admin only. */
  otherAccounts: string[] | null;
}
