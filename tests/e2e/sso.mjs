// Linked accounts (SSO) end to end, against a stand-in OpenID Connect provider (tests/sso/standin_oidc.py)
// started here: the admin sets the provider up and allows it for sign-in; a throwaway password account
// links it (password first) → signs out → signs in with it and lands in that same account; the same
// identity linked from another account → sso.taken; an unknown identity → not_linked; a commenter
// account made by the provider can't unlink its only way in; an account with two-step verification
// goes through the code step after the provider; the admin sees and unlinks identities. Removes the
// OIDC settings and restores the sign-in/comment switches at the end.
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const API = process.env.BYTELOG_API ?? "http://localhost:5080";
const ADMIN = process.env.BYTELOG_USER ?? "owner";
const ADMIN_PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const OIDC_PORT = Number(process.env.BYTELOG_OIDC_PORT ?? 5092);
const SHOTS = process.argv[2] ?? "screenshots";
mkdirSync(SHOTS, { recursive: true });
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};
const H = { "X-Bytelog-Request": "1" };
const RUN = Date.now().toString(36).slice(-6);
const ip = () => `198.51.100.${1 + Math.floor(Math.random() * 250)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- TOTP ---------------------------------------------------------------------------------------
function base32(s) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of s.replace(/[\s=]/g, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
}
const step = () => Math.floor(Date.now() / 30000);
function totp(secret, counter = step()) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", base32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

// ---- the stand-in provider ----------------------------------------------------------------------
const CLIENT_ID = "bytelog-e2e";
const CLIENT_SECRET = randomBytes(18).toString("base64url");
const here = dirname(fileURLToPath(import.meta.url));
const provider = spawn("python3", [join(here, "..", "sso", "standin_oidc.py"), "--port", String(OIDC_PORT),
  "--client-id", CLIENT_ID, "--client-secret", CLIENT_SECRET], { stdio: ["ignore", "pipe", "inherit"] });
const ISSUER = await new Promise((resolve, reject) => {
  provider.stdout.on("data", (d) => { const m = /ready (\S+)/.exec(String(d)); if (m) resolve(m[1]); });
  provider.on("exit", (code) => reject(new Error(`stand-in provider exited (${code})`)));
});

// ---- accounts (registered on the API directly, each from its own address: sign-ups are rate-limited) --
async function register(username, password) {
  const res = await fetch(`${API}/api/auth/register`, {
    method: "POST", headers: { ...H, "Content-Type": "application/json", "X-Forwarded-For": ip() },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) throw new Error(`register ${username}: ${res.status} ${await res.text()}`);
}

// ---- browser ------------------------------------------------------------------------------------
const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const pageErrors = [];
async function newPage() {
  const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1200, height: 900 } });
  ctx.setDefaultTimeout(45000);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(`${page.url()}: ${e.message}`));
  // Console errors on the pages this feature adds to (the admin pages are checked by their own tests).
  page.on("console", (msg) => {
    // (Refused requests show up as "Failed to load resource"; those are expected here.)
    if (msg.type() === "error" && !new URL(page.url()).pathname.includes("/admin/") && !msg.text().startsWith("Failed to load resource"))
      pageErrors.push(`${page.url()}: ${msg.text().slice(0, 3000)}`);
  });
  return page;
}
async function apiLogin(page, username, password) {
  const res = await page.request.post(`${WEB}/api/auth/login`, { headers: H, data: { username, password } });
  if (!res.ok() || (await res.json()).twoFactorRequired) throw new Error(`login ${username}: ${res.status()}`);
}
const me = async (page) => (await (await page.request.get(`${WEB}/api/auth/state`)).json()).user;
// caret "initial": hiding it injects a style that a page still hydrating would report as a mismatch.
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true, caret: "initial" });
async function confirmDialog(page) {
  await page.waitForSelector("dialog.confirm-dialog[open]");
  await page.click('dialog.confirm-dialog[open] button[type="submit"]');
  await page.waitForSelector("dialog.confirm-dialog[open]", { state: "detached" }).catch(() => {});
}
/** On the provider's page: signs in as `sub` and waits to be back on the site. */
async function atProvider(page, sub, { name = "", email = "", deny = false } = {}) {
  await page.waitForURL((u) => u.href.startsWith(ISSUER));
  await page.fill("#sub", sub);
  await page.fill("#name", name);
  await page.fill("#email", email);
  await page.click(deny ? "#deny" : "#allow");
  await page.waitForURL((u) => u.href.startsWith(WEB) && !u.pathname.startsWith("/api/"));
  await page.waitForLoadState("networkidle").catch(() => {});
}
/** From the login page: the SSO button → the provider → back. */
async function ssoSignIn(page, sub, next = "/me") {
  await page.goto(`${WEB}/login?next=${encodeURIComponent(next)}`);
  await page.click(".auth-secondary a.sns-button.oidc");
  await atProvider(page, sub);
}
/** From the security page: link the OIDC provider (password first when asked). */
async function link(page, sub, password, extra = {}) {
  await page.goto(`${WEB}/me/security`);
  await page.click(".identity-link.oidc");
  if (password) {
    await page.fill('dialog.password-prompt input[name="current-password"]', password);
    await page.click("dialog.password-prompt button[type=submit]");
  }
  await atProvider(page, sub, extra);
}

const SSO_NAME = `E2E SSO ${RUN}`;
const ap = await newPage();
await apiLogin(ap, ADMIN, ADMIN_PASSWORD);
const SETTINGS = `${WEB}/api/admin/settings/comments`;
const before = await (await ap.request.get(SETTINGS)).json();
if (before.oidc) throw new Error("an OpenID Connect provider is already set up here; not touching it");
const keys = (s, field) => s.providers.filter((p) => p[field]).map((p) => p.key);
const putSwitches = (comments, signIn) => ap.request.put(SETTINGS, {
  headers: H, data: { allowMembers: before.allowMembers, allowGuests: before.allowGuests, providers: comments, signIn },
});

const A = `sso_a_${RUN}`, B = `sso_b_${RUN}`, C = `sso_c_${RUN}`;
const PW = "sso-e2e-password-1";
const SUB_A = `a-${RUN}`, SUB_C = `c-${RUN}`;

try {
  // ---- admin: the OpenID Connect provider ---------------------------------------------------------
  await ap.goto(`${WEB}/admin/settings`);
  const row = ap.locator("li[data-provider=oidc]");
  await row.waitFor();
  check("admin: OIDC row, switches off while unconfigured",
    await row.locator("input[name=signIn]").isDisabled() && await row.locator("input[name=comments]").isDisabled());
  await row.locator("button[aria-expanded]").click();
  const ed = ap.locator(".oidc-editor");
  await ed.locator("input[name=displayName]").fill(SSO_NAME);
  await ed.locator("input[name=issuer]").fill("http://sso.example.com");
  await ed.locator("input[name=clientId]").fill(CLIENT_ID);
  await ed.locator("input[name=clientSecret]").fill(CLIENT_SECRET);
  check("admin: callback URL shown", (await ed.locator("input[name=callbackUrl]").inputValue()) === `${WEB}/api/auth/signin-oidc`);
  await ed.locator("button[type=submit]").click();
  await ed.locator(".error").waitFor();
  check("admin: a non-https issuer is refused", (await ed.locator(".error").innerText()).includes("https://"));
  await ed.locator("input[name=issuer]").fill(ISSUER);
  await shot(ap, "sso-admin-oidc-editor");
  await ed.locator("button[type=submit]").click();
  await ed.waitFor({ state: "detached" });
  check("admin: OIDC saved under its display name", (await row.locator(".provider-name").innerText()).includes(SSO_NAME));
  check("admin: the secret never comes back", !(await ap.content()).includes(CLIENT_SECRET)
    && !(await (await ap.request.get(SETTINGS)).text()).includes(CLIENT_SECRET));
  const saved = ap.waitForResponse((r) => r.url().endsWith("/api/admin/settings/comments") && r.request().method() === "PUT");
  await row.locator("input[name=signIn]").check();
  await saved;
  check("admin: allowed for sign-in", (await (await ap.request.get(SETTINGS)).json()).providers.find((p) => p.key === "oidc").signIn === true
    && await row.locator("input[name=signIn]").isChecked());
  await ap.mouse.move(0, 0);
  await ap.waitForTimeout(400);
  await shot(ap, "sso-admin-settings");

  // ---- the login card offers it -------------------------------------------------------------------
  const anon = await newPage();
  await anon.goto(`${WEB}/login`);
  const button = anon.locator(".auth-secondary a.sns-button.oidc");
  check("login: SSO button under 'or' with the display name", (await button.innerText()).trim() === SSO_NAME);
  await shot(anon, "sso-login");

  // ---- link to a throwaway password account ---------------------------------------------------------
  await register(A, PW);
  await register(B, PW);
  await register(C, PW);
  const pa = await newPage();
  await apiLogin(pa, A, PW);
  await pa.goto(`${WEB}/me/security`);
  await pa.locator(".identity-section").waitFor();
  check("security: linked accounts section, none yet", (await pa.locator(".identity-section h2").innerText()) === "연결된 계정"
    && await pa.locator(".identities-empty").count() === 1);
  check("security: a link button for the provider", (await pa.locator(".identity-link.oidc").innerText()).includes(SSO_NAME));
  await pa.click(".identity-link.oidc");
  const prompt = pa.locator("dialog.password-prompt[open]");
  await prompt.waitFor();
  check("link: the password dialog says where it goes", (await prompt.innerText()).includes(`${SSO_NAME} 로그인 화면으로 이동`)
    && (await prompt.locator("button[type=submit]").innerText()).includes(SSO_NAME));
  await shot(pa, "sso-link-password");
  await prompt.locator('input[name="current-password"]').fill("not-the-password");
  await prompt.locator("button[type=submit]").click();
  await prompt.locator(".password-prompt-error").waitFor();
  check("link: a wrong password stays in the dialog", pa.url().startsWith(WEB) && await prompt.count() === 1);
  await shot(pa, "sso-link-wrong-password");
  await prompt.locator('input[name="current-password"]').fill(PW);
  await prompt.locator("button[type=submit]").click();
  await atProvider(pa, SUB_A, { name: "Alice Example", email: `a-${RUN}@sso.example` });
  await pa.locator(".identities .success").waitFor();
  check("link: back on the security page, linked", new URL(pa.url()).pathname.endsWith("/me/security")
    && (await pa.locator(".identity-table tr[data-identity=oidc] .identity-account").innerText()).includes(`a-${RUN}@sso.example`));
  await pa.waitForFunction(() => !location.search.includes("sso"));
  check("link: the outcome isn't kept in the address", !pa.url().includes("sso"));
  check("link: no link button for a linked provider", await pa.locator(".identity-link.oidc").count() === 0);
  await shot(pa, "sso-security-linked");

  // ---- sign out, sign in with it → the same account -------------------------------------------------
  await pa.request.post(`${WEB}/api/auth/logout`, { headers: H });
  check("signed out", (await me(pa)) === null);
  await ssoSignIn(pa, SUB_A, "/me/security");
  check("SSO sign-in lands in the linked account", (await me(pa))?.username === A, JSON.stringify(await me(pa)));
  check("…and goes on to ?next", new URL(pa.url()).pathname.endsWith("/me/security"), pa.url());
  const lastUsed = await pa.locator(".identity-table tr[data-identity=oidc] td:nth-child(4)").innerText();
  check("last used shown", lastUsed !== "—", lastUsed);
  await pa.goto(`${WEB}/me/logins`);
  const newest = pa.locator(".login-history tbody tr:has(time)").first();
  await newest.waitFor();
  check("sign-in history: SNS with the provider icon",
    (await newest.innerText()).includes("SNS") && await newest.locator("svg[data-icon=building-lock]").count() === 1);

  // ---- the same identity from another account → sso.taken -------------------------------------------
  const pb = await newPage();
  await apiLogin(pb, B, PW);
  await link(pb, SUB_A, PW);
  await pb.locator(".identities .error").waitFor();
  check("linked elsewhere → sso.taken shown", (await pb.locator(".identities .error").innerText()).includes("이미 다른 계정에 연결된 계정입니다"));
  check("…and nothing linked", await pb.locator(".identity-table").count() === 0);
  await shot(pb, "sso-taken");
  await link(pb, `b-${RUN}`, PW, { deny: true });
  await pb.locator(".identities .error").waitFor();
  check("cancelled at the provider → shown on the security page", (await pb.locator(".identities .error").innerText()).includes("연결하지 못했습니다"));

  // ---- an identity nobody linked → not_linked --------------------------------------------------------
  const pn = await newPage();
  await ssoSignIn(pn, `nobody-${RUN}`);
  check("unknown identity → back on the login card with an alert", new URL(pn.url()).pathname.endsWith("/login")
    && (await pn.locator(".auth-alert").innerText()).includes("연결된 계정이 없습니다") && (await me(pn)) === null);
  await shot(pn, "sso-not-linked");

  // ---- unlink rules ------------------------------------------------------------------------------------
  // A commenter account made by the provider has no other way in.
  await putSwitches([...keys(before, "enabled"), "oidc"], [...keys(before, "signIn"), "oidc"]);
  const pe = await newPage();
  await ssoSignIn(pe, `e-${RUN}`, "/me/security");
  check("provider for comments: an unknown identity makes a commenter account", (await me(pe))?.username.startsWith("oidc_"));
  await pe.click(".identity-table tr[data-identity=oidc] .identity-unlink");
  await confirmDialog(pe);
  await pe.locator(".identities .error").waitFor();
  check("unlinking the only way in is refused", (await pe.locator(".identities .error").innerText()).includes("로그인할 다른 방법이 없어")
    && await pe.locator(".identity-table tr[data-identity=oidc]").count() === 1);
  await shot(pe, "sso-last-method");
  await putSwitches(keys(before, "enabled"), [...keys(before, "signIn"), "oidc"]);

  // ---- two-step verification after the provider ----------------------------------------------------------
  const pc = await newPage();
  await apiLogin(pc, C, PW);
  const { secret } = await (await pc.request.post(`${WEB}/api/me/2fa/setup`, { headers: H, data: { password: PW } })).json();
  const enabledAt = step();
  check("2fa on for the third account", (await pc.request.post(`${WEB}/api/me/2fa/enable`, { headers: H, data: { code: totp(secret) } })).ok());
  await link(pc, SUB_C, PW, { email: `c-${RUN}@sso.example` });
  await pc.locator(".identities .success").waitFor();
  await pc.request.post(`${WEB}/api/auth/logout`, { headers: H });
  await ssoSignIn(pc, SUB_C, "/me/security");
  await pc.locator(".auth-form input[name=code]").waitFor();
  check("2fa account: the code step after the provider, not signed in yet", new URL(pc.url()).pathname.endsWith("/login")
    && (await pc.locator(".auth-head h1").innerText()) === "2단계 인증" && (await me(pc)) === null);
  await shot(pc, "sso-2fa-step");
  while (step() <= enabledAt) await sleep(500);
  await pc.fill(".auth-form input[name=code]", totp(secret));
  await pc.click(".auth-form button[type=submit]");
  await pc.waitForURL((u) => u.pathname.endsWith("/me/security"));
  check("2fa account: the code signs in that account", (await me(pc))?.username === C);

  // ---- a password account unlinks its identity ------------------------------------------------------------
  await pa.goto(`${WEB}/me/security`);
  await pa.click(".identity-table tr[data-identity=oidc] .identity-unlink");
  await confirmDialog(pa);
  await pa.locator(".identity-table").waitFor({ state: "detached" });
  check("password account: unlinked, the link button is back", await pa.locator(".identity-link.oidc").count() === 1);

  // ---- admin: a user's linked accounts ---------------------------------------------------------------------
  await ap.goto(`${WEB}/admin/users/${C}`);
  const item = ap.locator(".user-identities li[data-identity=oidc]");
  await item.waitFor();
  check("admin: the user's identity listed", (await item.innerText()).includes(`c-${RUN}@sso.example`));
  await shot(ap, "sso-admin-user");
  await item.locator("button").click();
  await confirmDialog(ap);
  await ap.locator(".user-identities .saved-note").waitFor();
  check("admin: unlinked after confirming", await ap.locator(".user-identities li[data-identity=oidc]").count() === 0);
  await pc.request.post(`${WEB}/api/me/2fa/disable`, { headers: H, data: { password: PW } });

  check("no page or console errors", pageErrors.length === 0, pageErrors.join(" | "));
} finally {
  const del = await ap.request.delete(`${WEB}/api/admin/settings/oidc`, { headers: H });
  const restored = await putSwitches(keys(before, "enabled"), keys(before, "signIn"));
  check("cleanup: OIDC removed, switches restored", del.ok() && restored.ok()
    && (await (await ap.request.get(SETTINGS)).json()).oidc === null);
  await browser.close();
  provider.kill();
}

console.log(fails === 0 ? "\nALL PASSED" : `\n${fails} FAILED`);
process.exit(fails ? 1 : 0);
