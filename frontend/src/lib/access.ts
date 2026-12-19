import { accessToken } from "./protected-crypto";
import type { ThreadKey } from "./types";

/**
 * A protected post's replies are handed out only to readers who show its access proof: the token
 * derived from the post's key (lib/protected-crypto). It travels in a header, never in the URL.
 */
export const ACCESS_HEADER = "X-Bytelog-Access";

/** Headers carrying the proof for the thread `key` opens; none without a key. */
export async function accessHeaders(key: ThreadKey | null): Promise<Record<string, string>> {
  return key ? { [ACCESS_HEADER]: await accessToken(key.password, key.salt, key.iterations) } : {};
}
