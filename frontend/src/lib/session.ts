import "server-only";
import { cache } from "react";
import { apiGet } from "./api-server";
import type { AuthState } from "./types";

/** One /api/auth/state call per request, however many parts of the page ask. */
export const getAuthState = cache(async (): Promise<AuthState> =>
  (await apiGet<AuthState>("/api/auth/state")) ?? { setupRequired: false, registrationOpen: false, user: null });
