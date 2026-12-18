import "server-only";
import { apiGet } from "./api-server";
import type { AuthState } from "./types";

export async function getAuthState(): Promise<AuthState> {
  return (await apiGet<AuthState>("/api/auth/state")) ?? { setupRequired: false, registrationOpen: false, user: null };
}
