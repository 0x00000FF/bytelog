import { accessToken, rememberFileAccess } from "./protected-crypto";
import type { ThreadKey } from "./types";

/**
 * A protected post's replies are handed out only to readers who show its access proof: the token
 * derived from the post's key (lib/protected-crypto). It travels in a header, never in the URL.
 */
export const ACCESS_HEADER = "X-Bytelog-Access";

// Deriving the proof takes the post's whole key stretching (PBKDF2): once per key is enough.
const derived = new Map<string, Promise<string>>();

/**
 * Headers carrying the proof for the thread `key` opens; none without a key. The proof is also kept
 * for the thread's encrypted attachments, which the server hands out on the same terms.
 */
export async function accessHeaders(key: ThreadKey | null): Promise<Record<string, string>> {
  if (!key) return {};
  const id = `${key.iterations}\u0000${key.salt}\u0000${key.password}`;
  let token = derived.get(id);
  if (!token) {
    token = accessToken(key.password, key.salt, key.iterations);
    derived.set(id, token);
    token.catch(() => derived.delete(id));
  }
  rememberFileAccess(token);
  return { [ACCESS_HEADER]: await token };
}
