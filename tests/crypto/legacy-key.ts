/**
 * Keys now come from PBKDF2 deriveBits (so the same bytes can also make the access token). A
 * payload sealed by the earlier deriveKey code (legacy-fixture.json) must still open, and the
 * access token must be plain HMAC-SHA256(PBKDF2 bytes, "bytelog:access:v1").
 *
 *   node --experimental-transform-types --no-warnings tests/crypto/legacy-key.ts
 */
import { createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { readFileSync } from "node:fs";
import { accessToken, openPayload, sealPayload } from "../../frontend/src/lib/protected-crypto.ts";

const fixture = JSON.parse(readFileSync(new URL("./legacy-fixture.json", import.meta.url), "utf8"));
let failed = 0;
const check = (name: string, ok: boolean) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) failed++; };

const opened = await openPayload(fixture.password, fixture);
check("deriveKey-era ciphertext opens with the deriveBits key", opened.body === fixture.body);

const bits = pbkdf2Sync(fixture.password, Buffer.from(fixture.salt, "base64"), fixture.iterations, 32, "sha256");
const expected = createHmac("sha256", bits).update("bytelog:access:v1").digest("base64");
const token = await accessToken(fixture.password, fixture.salt, fixture.iterations);
check("access token = HMAC-SHA256(PBKDF2 bytes, info)", token === expected);
check("access token is 32 bytes", Buffer.from(token, "base64").length === 32);
check("access token is not the key", Buffer.from(token, "base64").compare(bits) !== 0);
check("another password gives another token", (await accessToken(fixture.password + "x", fixture.salt, fixture.iterations)) !== token);

const sealed = await sealPayload("새 비밀번호", { v: 1, body: "new", references: [], files: [] });
const again = await openPayload("새 비밀번호", sealed);
check("new seal round-trips", again.body === "new");
console.log("access hash (SHA-256 of token, what the server stores):", createHash("sha256").update(Buffer.from(token, "base64")).digest("hex"));
process.exit(failed ? 1 : 0);
