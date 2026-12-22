// Passkeys, email verification and mail settings, in Chrome with a virtual authenticator and Mailpit
// catching the mail: admin SMTP settings and a test mail; registering with an email → the mailed
// link → /verify-email → verified; changing the address (pending, resend, cancel); adding a
// passkey → passwordless sign-in → passkey as the second step after a password → rename → delete;
// sign-ins carry the browser's fingerprint; "email verification required" blocks an unconfirmed
// member from commenting; the admin's "mark email as verified" and "delete all passkeys".
// Uses throwaway accounts. Restores the site settings it changes and leaves SMTP pointed at Mailpit
// (localhost:1025, no security, from blog@example.com).
//
//   node passkeys-email.mjs [screenshot dir]   (Mailpit's API at BYTELOG_MAILPIT, default http://localhost:8025)
import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

/** Answers the current-password dialog (backdrop modal) that guards account changes. */
async function passwordDialog(page, password) {
  await page.waitForSelector("dialog.password-prompt[open]");
  await page.fill('dialog.password-prompt input[name="current-password"]', password);
  await page.click("dialog.password-prompt button[type=submit]");
}


const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const MAILPIT = process.env.BYTELOG_MAILPIT ?? "http://localhost:8025";
const ADMIN = process.env.BYTELOG_USER ?? "owner";
const ADMIN_PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2] ?? "screenshots";
mkdirSync(SHOTS, { recursive: true });
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};
const H = { "X-Bytelog-Request": "1" };
const RUN = Date.now().toString(36).slice(-6);
// Registration is limited per IP: each run signs up from its own documentation-range address.
const ip = () => `198.51.100.${1 + Math.floor(Math.random() * 250)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- TOTP (RFC 6238), as in account.mjs ---------------------------------------------------------
function base32(s) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of s.replace(/[\s=]/g, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
}
function totp(secret, counter = Math.floor(Date.now() / 30000)) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", base32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

// ---- Mailpit ------------------------------------------------------------------------------------
async function mailsTo(addr) {
  const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${addr}`)}`);
  return res.ok ? (await res.json()).messages ?? [] : [];
}
async function waitForMail(addr, count = 1, timeout = 15000) {
  const end = Date.now() + timeout;
  for (;;) {
    const list = await mailsTo(addr);
    if (list.length >= count || Date.now() > end) return list;
    await sleep(500);
  }
}
async function verifyLink(addr) {
  const [latest] = await waitForMail(addr);
  if (!latest) return null;
  const msg = await (await fetch(`${MAILPIT}/api/v1/message/${latest.ID}`)).json();
  const url = /https?:\/\/\S+\/verify-email\?token=[\w-]+/.exec(msg.Text)?.[0];
  if (!url) return null;
  const u = new URL(url);
  return `${WEB}${u.pathname}${u.search}`; // the mail names the API's origin when sent from a direct call
}

// ---- browser ------------------------------------------------------------------------------------
const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const consoleErrors = [];
async function newUserPage(locale = "ko-KR") {
  const ctx = await browser.newContext({ locale, viewport: { width: 1200, height: 900 }, extraHTTPHeaders: { "X-Forwarded-For": ip() } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => consoleErrors.push(`${page.url()}: ${e.message}`));
  return { ctx, page };
}
async function withAuthenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return { cdp, authenticatorId };
}
const me = async (page) => (await (await page.request.get(`${WEB}/api/auth/state`)).json()).user;
const logout = (page) => page.request.post(`${WEB}/api/auth/logout`, { headers: H });
/** Answers the site's confirm dialog. */
async function confirmDialog(page) {
  await page.waitForSelector("dialog.confirm-dialog[open]");
  await page.click('dialog.confirm-dialog[open] button[type="submit"]');
  await page.waitForSelector("dialog.confirm-dialog[open]", { state: "detached" }).catch(() => {});
}
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });

const admin = await newUserPage();
const ap = admin.page;
{
  const res = await ap.request.post(`${WEB}/api/auth/login`, { headers: H, data: { username: ADMIN, password: ADMIN_PASSWORD } });
  if (!res.ok() || (await res.json()).twoFactorRequired) throw new Error(`admin login ${res.status()}`);
}
const siteBefore = await (await ap.request.get(`${WEB}/api/admin/settings/site`)).json();
const commentsBefore = await (await ap.request.get(`${WEB}/api/admin/settings/comments`)).json();

try {
  // ---- admin: SMTP settings ---------------------------------------------------------------------
  await ap.goto(`${WEB}/admin/mail`);
  check("mail page: title and heading", (await ap.title()).startsWith("메일") && (await ap.locator("h1.admin-title").innerText()) === "메일");
  await ap.waitForSelector(".mail-settings input[name=host]");
  await ap.fill(".mail-settings input[name=host]", "localhost");
  await ap.fill(".mail-settings input[name=port]", "1025");
  await ap.click(".mail-security .select-trigger");
  check("security choices", (await ap.locator(".mail-security [role=option]").allInnerTexts()).join("|") === "없음|STARTTLS|SSL/TLS");
  await ap.click('.mail-security [role=option]:has-text("없음")');
  await ap.fill(".mail-settings input[name=smtpUsername]", "");
  await ap.fill(".mail-settings input[name=fromAddress]", "blog@example.com");
  await ap.fill(".mail-settings input[name=fromName]", "bytelog");
  await ap.fill(".mail-settings input[name=smtpPassword]", "smtp-secret");
  await ap.click('.mail-settings button[type=submit]');
  await ap.waitForSelector(".mail-settings .saved-note");
  check("password: write-only, shown as set", (await ap.locator(".mail-settings .key-state").innerText()).includes("설정됨")
    && (await ap.inputValue(".mail-settings input[name=smtpPassword]")) === "");
  await ap.click('.mail-settings .key-field button:has-text("비밀번호 삭제")');
  await confirmDialog(ap);
  await ap.waitForFunction(() => document.querySelector(".mail-settings .key-state")?.textContent?.includes("설정 안 됨"));
  const mail = await (await ap.request.get(`${WEB}/api/admin/settings/mail`)).json();
  check("SMTP saved (localhost:1025, none, no password)", mail.configured && mail.host === "localhost" && mail.port === 1025
    && mail.security === "none" && !mail.passwordSet && mail.fromAddress === "blog@example.com", JSON.stringify(mail));

  check("test recipient starts empty", (await ap.inputValue(".mail-test input[name=to]")) === "");
  await ap.click(".mail-test button[type=submit]");
  await ap.waitForSelector(".mail-test .test-result");
  check("test without a recipient: translated error", (await ap.locator(".mail-test .test-result.fail").innerText()).includes("올바른 이메일 주소"));
  const testTo = `mailtest-${RUN}@example.com`;
  await ap.fill(".mail-test input[name=to]", testTo);
  await ap.click(".mail-test button[type=submit]");
  await ap.waitForSelector(".mail-test .test-result.ok", { timeout: 20000 });
  check("test mail arrives", (await waitForMail(testTo)).length === 1);
  await shot(ap, "admin-mail");

  // a server that refuses: the server's message is shown
  await ap.fill(".mail-settings input[name=port]", "1");
  await ap.click('.mail-settings button[type=submit]');
  await ap.waitForSelector(".mail-settings .saved-note");
  await ap.click(".mail-test button[type=submit]");
  await ap.waitForSelector(".mail-test .test-result", { timeout: 30000 });
  const failText = await ap.locator(".mail-test .test-result").innerText();
  check("send failure shows the server's message", failText.includes("메일을 보내지 못했습니다.") && failText.replace("메일을 보내지 못했습니다.", "").trim().length > 0, failText);
  await ap.fill(".mail-settings input[name=port]", "1025");
  await ap.click('.mail-settings button[type=submit]');
  await ap.waitForSelector(".mail-settings .saved-note");
  check("port restored", (await (await ap.request.get(`${WEB}/api/admin/settings/mail`)).json()).port === 1025);

  // ---- register with an email → the link → verified ----------------------------------------------
  const a = await newUserPage();
  const pa = a.page;
  const userA = `pk${RUN}a`;
  const passA = "throwaway pass A1";
  const emailA = `${userA}@example.com`;
  await pa.goto(`${WEB}/register`);
  await pa.waitForSelector(".auth-form input[name=email]");
  check("register: email optional when not required", await pa.locator(".auth-form .auth-field:has(input[name=email]) .auth-optional").count() === 1);
  await pa.fill(".auth-form input[name=username]", userA);
  await pa.fill(".auth-form input[name=password]", passA);
  await pa.fill(".auth-form input[name=email]", emailA);
  await pa.click(".auth-form button[type=submit]");
  await pa.waitForSelector(".auth-sent");
  check("register: 'sent' status before moving on", (await pa.locator(".auth-sent").innerText()).includes("확인 메일을 보냈습니다"));
  await shot(pa, "register-sent");
  await pa.waitForURL((u) => !u.pathname.endsWith("/register"), { timeout: 15000 });
  check("registered and signed in", (await me(pa))?.username === userA);

  const link = await verifyLink(emailA);
  check("verification mail with a link", !!link, link);
  await pa.goto(`${WEB}/me/security`);
  await pa.waitForSelector(".email-settings");
  check("security: pending address before the link", (await pa.locator(".email-pending").innerText()).includes(emailA));
  await shot(pa, "security-pending");

  await logout(pa);
  await pa.goto(link);
  await pa.waitForSelector(".verify-email");
  check("verify-email (signed out): confirmed", (await pa.locator(".verify-email .success").innerText()).includes("이메일 주소를 인증했습니다")
    && (await pa.locator(".verify-address").innerText()) === emailA);
  check("verify-email: title, noindex", (await pa.title()).startsWith("이메일 인증")
    && (await pa.locator('meta[name=robots]').getAttribute("content"))?.includes("noindex"));
  await shot(pa, "verify-confirmed");
  await pa.goto(link);
  await pa.waitForSelector(".verify-email .error");
  check("the same link again: invalid", (await pa.locator(".verify-email .error").innerText()).includes("올바르지 않거나 이미 사용한 링크"));
  // an expired link (the API's answer stubbed: a real one takes a day to expire)
  await pa.route("**/api/auth/verify-email", (route) => route.fulfill({
    status: 410, contentType: "application/problem+json", body: JSON.stringify({ status: 410, detail: "email.token_expired" }),
  }));
  await pa.goto(`${WEB}/verify-email?token=expired-${RUN}`);
  await pa.waitForSelector(".verify-email .error");
  check("expired link: message and a way to resend", (await pa.locator(".verify-email .error").innerText()).includes("만료")
    && (await pa.locator('.verify-links a[href$="/me/security"]').innerText()).includes("다시 보내기"));
  await shot(pa, "verify-expired");
  await pa.unroute("**/api/auth/verify-email");
  await pa.goto(`${WEB}/verify-email?token=nope`);
  await pa.waitForSelector(".verify-email .error");
  check("bad token: invalid", (await pa.locator(".verify-email .error").innerText()).includes("올바르지 않거나"));
  {
    const en = await newUserPage("en-US");
    await en.page.goto(`${WEB}/en/verify-email?token=nope`);
    await en.page.waitForSelector(".verify-email .error");
    check("en: verify-email in English", (await en.page.title()).startsWith("Email verification")
      && !/[가-힣]/.test(await en.page.locator("main").innerText()));
    await en.ctx.close();
  }

  // ---- passkey: add → passwordless sign-in --------------------------------------------------------
  const authA = await withAuthenticator(pa);
  await pa.goto(`${WEB}/login`);
  await pa.waitForSelector(".passkey-button");
  check("login: username field offers passkeys in autofill", (await pa.getAttribute(".auth-form input[name=username]", "autocomplete")) === "username webauthn");
  await pa.fill(".auth-form input[name=username]", userA);
  await pa.fill(".auth-form input[name=password]", passA);
  await pa.click(".auth-form button[type=submit]");
  await pa.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 15000 });
  check("password sign-in (conditional request aborted first)", (await me(pa))?.username === userA);

  await pa.goto(`${WEB}/me/security`);
  await pa.waitForSelector(".email-settings");
  check("security: verified badge", (await pa.locator(".email-settings .security-status").first().innerText()).includes("인증됨")
    && (await pa.locator(".email-settings").innerText()).includes(emailA) && (await pa.locator(".email-pending").count()) === 0);
  check("passkeys: empty list", (await pa.locator(".passkeys-empty").innerText()).includes("등록된 패스키가 없습니다"));
  await pa.click(".passkey-add");
  await passwordDialog(pa, "wrong password");
  await pa.waitForSelector(".password-prompt-error");
  check("add passkey: wrong password refused in the dialog", (await pa.locator(".password-prompt-error").innerText()).includes("비밀번호가 맞지 않습니다"));
  check("add passkey: the dialog says what happens", (await pa.locator("dialog.password-prompt").innerText()).includes("패스키 추가"));
  await passwordDialog(pa, passA);
  await pa.waitForSelector(".passkey-step input[name=passkeyName]");
  check("add passkey: name prefilled from the browser", (await pa.inputValue(".passkey-step input[name=passkeyName]")).includes("Chrome"));
  await pa.fill(".passkey-step input[name=passkeyName]", "노트북 크롬");
  await pa.click(".passkey-step button[type=submit]");
  await pa.waitForSelector(".passkey-table tbody tr", { timeout: 20000 });
  check("passkey added", (await pa.locator(".passkey-table .name").innerText()) === "노트북 크롬"
    && (await pa.locator(".passkeys .success").innerText()).includes("패스키를 추가했습니다"));
  const { credentials } = await authA.cdp.send("WebAuthn.getCredentials", { authenticatorId: authA.authenticatorId });
  check("a resident credential in the authenticator", credentials.length === 1 && credentials[0].isResidentCredential);
  await shot(pa, "security-passkey");

  // The virtual authenticator answers the autofill (conditional) request by itself while it simulates
  // presence, as if the person picked the passkey from the username field's suggestions.
  const presence = (enabled) => authA.cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: authA.authenticatorId, enabled });
  await logout(pa);
  await pa.goto(`${WEB}/login`);
  await pa.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 15000 });
  check("conditional UI: passkey picked from the username autofill signs in", (await me(pa))?.username === userA);

  await logout(pa);
  await presence(false);
  await pa.goto(`${WEB}/login`);
  await pa.waitForSelector(".passkey-button");
  await sleep(500);
  await presence(true);
  await pa.click(".passkey-button");
  await pa.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 15000 });
  check("passwordless sign-in with the passkey button", (await me(pa))?.username === userA);

  /** The newest sign-in's details: method and the fingerprint the form sent. */
  async function lastLogin(page) {
    const list = await (await page.request.get(`${WEB}/api/me/logins?pageSize=1`)).json();
    const id = list.items?.[0]?.id;
    return id === undefined ? null : (await page.request.get(`${WEB}/api/me/logins/${id}`)).json();
  }
  let detail = await lastLogin(pa);
  check("passkey sign-in recorded with a fingerprint", detail?.method === "passkey" && detail?.fingerprint?.userAgent?.includes("Chrome")
    && !!detail?.fingerprintHash, JSON.stringify(detail && { method: detail.method, fp: !!detail.fingerprint }));

  // ---- passkey as the second step -----------------------------------------------------------------
  const setup = await (await pa.request.post(`${WEB}/api/me/2fa/setup`, { headers: H, data: { password: passA } })).json();
  const enabledAt = Math.floor(Date.now() / 30000);
  const enabled = await pa.request.post(`${WEB}/api/me/2fa/enable`, { headers: H, data: { code: totp(setup.secret, enabledAt) } });
  check("two-step verification on (throwaway)", enabled.ok());
  await logout(pa);
  await presence(false); // nobody picks the autofill suggestion this time
  await pa.goto(`${WEB}/login`);
  await pa.waitForSelector(".auth-form input[name=username]");
  await pa.fill(".auth-form input[name=username]", userA);
  await pa.fill(".auth-form input[name=password]", passA);
  await pa.click(".auth-form button[type=submit]");
  await pa.waitForSelector(".auth-form input[name=code]");
  await presence(true);
  check("code step offers the passkey", (await pa.locator(".passkey-button").innerText()).includes("패스키로 확인"));
  await shot(pa, "login-2fa-passkey");
  await pa.click(".passkey-button");
  await pa.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 15000 });
  check("signed in with password + passkey", (await me(pa))?.username === userA);
  detail = await lastLogin(pa);
  check("second-step sign-in recorded with a fingerprint", !!detail?.fingerprint && detail.result === "success", JSON.stringify(detail && { method: detail.method }));

  // password + code also sends the fingerprint
  await logout(pa);
  await presence(false);
  await pa.goto(`${WEB}/login`);
  await pa.waitForSelector(".auth-form input[name=username]");
  await pa.fill(".auth-form input[name=username]", userA);
  await pa.fill(".auth-form input[name=password]", passA);
  await pa.click(".auth-form button[type=submit]");
  await pa.waitForSelector(".auth-form input[name=code]");
  while (Math.floor(Date.now() / 30000) <= enabledAt) await sleep(500); // a code is good once
  await pa.fill(".auth-form input[name=code]", totp(setup.secret));
  await pa.click(".auth-form button[type=submit]");
  await pa.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 15000 });
  await presence(true);
  detail = await lastLogin(pa);
  check("password + code sign-in recorded with a fingerprint", detail?.method === "2fa" && !!detail?.fingerprint, JSON.stringify(detail && { method: detail.method }));

  // ---- rename, delete -----------------------------------------------------------------------------
  await pa.goto(`${WEB}/me/security`);
  await pa.waitForSelector(".passkey-table tbody tr");
  check("last used is filled in", (await pa.locator(".passkey-table tbody tr td").nth(2).innerText()) !== "—");
  await pa.click('.passkey-table button:has-text("이름 바꾸기")');
  await pa.fill(".passkey-rename input", "  ");
  await pa.click(".passkey-rename button[type=submit]");
  await pa.waitForSelector(".passkeys > .error");
  check("rename: empty name refused", (await pa.locator(".passkeys > .error").innerText()).includes("1~60자"));
  await pa.fill(".passkey-rename input", "업무용 키");
  await pa.click(".passkey-rename button[type=submit]");
  await pa.waitForFunction(() => document.querySelector(".passkey-table .name")?.textContent === "업무용 키");
  await pa.reload();
  await pa.waitForSelector(".passkey-table .name");
  check("rename saved", (await pa.locator(".passkey-table .name").innerText()) === "업무용 키");
  await pa.click('.passkey-table button:has-text("삭제")');
  await confirmDialog(pa);
  await pa.waitForSelector(".passkeys-empty");
  check("passkey deleted", (await (await pa.request.get(`${WEB}/api/me/passkeys`)).json()).length === 0);

  // ---- email change: pending → resend → cancel ------------------------------------------------------
  const newEmail = `${userA}-new@example.com`;
  await pa.click('.email-settings button:has-text("변경")');
  await pa.fill(".email-settings input[name=email]", newEmail);
  await pa.click(".email-settings form button[type=submit]");
  await pa.waitForSelector("dialog.password-prompt[open]");
  const emailPrompt = await pa.locator("dialog.password-prompt").innerText();
  check("email change: the dialog names both addresses", emailPrompt.includes(newEmail) && emailPrompt.includes(emailA), emailPrompt);
  await passwordDialog(pa, "wrong password");
  await pa.waitForSelector(".password-prompt-error");
  check("email change: wrong password refused", (await pa.locator(".password-prompt-error").innerText()).includes("비밀번호가 맞지 않습니다"));
  await passwordDialog(pa, passA);
  await pa.waitForSelector(".email-settings .email-sent");
  check("email change: pending address shown", (await pa.locator(".email-pending").innerText()).includes(newEmail)
    && (await pa.locator(".email-settings .security-status").first().innerText()).includes(emailA));
  check("email change: mail to the new address", (await waitForMail(newEmail)).length === 1);
  await shot(pa, "security-email-change");
  await pa.click('.email-pending button:has-text("다시 보내기")');
  await pa.waitForSelector(".email-settings > .error");
  check("resend right away: 'too soon' in Korean", (await pa.locator(".email-settings > .error").innerText()).includes("잠시 후 다시 보내 주세요"));
  await pa.click('.email-pending button:has-text("취소")');
  await pa.waitForFunction(() => !document.querySelector(".email-pending"));
  check("pending address cancelled", (await (await pa.request.get(`${WEB}/api/me/email`)).json()).pending === null);

  // a passkey for the admin to remove later
  await pa.click(".passkey-add");
  await passwordDialog(pa, passA);
  await pa.waitForSelector(".passkey-step input[name=passkeyName]");
  await pa.click(".passkey-step button[type=submit]");
  await pa.waitForSelector(".passkey-table tbody tr", { timeout: 20000 });

  // ---- English security page --------------------------------------------------------------------
  {
    const en = await browser.newPage({ locale: "en-US", storageState: await a.ctx.storageState() });
    await en.goto(`${WEB}/en/me/security`);
    await en.waitForSelector(".passkey-table");
    const enText = await en.locator(".email-section, .passkey-section").allInnerTexts();
    check("en: email and passkey sections in English", enText.length === 2 && !/[가-힣]/.test(enText.join(" ")), enText.join(" | "));
    await en.screenshot({ path: `${SHOTS}/en-security.png`, fullPage: true });
    await en.close();
  }

  // ---- required verification blocks commenting ----------------------------------------------------
  await ap.goto(`${WEB}/admin/site`);
  await ap.waitForSelector("input[name=requireEmailVerification]");
  await ap.check("input[name=requireEmailVerification]");
  await ap.click('.site-settings button[type=submit]');
  await ap.waitForSelector(".site-settings .saved-note");
  check("site: email verification required", (await (await ap.request.get(`${WEB}/api/site`)).json()).requireEmailVerification === true);
  check("members may comment", commentsBefore.allowMembers === true);

  const b = await newUserPage();
  const pb = b.page;
  const userB = `pk${RUN}b`;
  const passB = "throwaway pass B1";
  await pb.goto(`${WEB}/register`);
  await pb.waitForSelector(".auth-form input[name=email]");
  check("register: email required now", await pb.locator(".auth-form input[name=email]").count() === 1
    && await pb.locator(".auth-form .auth-field:has(input[name=email]) .auth-optional").count() === 0);
  await pb.fill(".auth-form input[name=username]", userB);
  await pb.fill(".auth-form input[name=password]", passB);
  await pb.click(".auth-form button[type=submit]");
  await pb.waitForSelector(".auth-error");
  check("register without email: refused", (await pb.locator(".auth-error").innerText()).includes("이메일 주소를 입력해 주세요"));
  await pb.fill(".auth-form input[name=email]", `${userB}@example.com`);
  await pb.click(".auth-form button[type=submit]");
  await pb.waitForURL((u) => !u.pathname.endsWith("/register"), { timeout: 15000 });
  check("unverified member signed in, must verify", (await me(pb))?.mustVerifyEmail === true);
  await pb.goto(`${WEB}/me/security`);
  await pb.waitForSelector(".email-settings");
  check("security: 'verification required' shown", (await pb.locator(".email-required").innerText()) === "인증 필요");

  const posts = await (await ap.request.get(`${WEB}/api/entries?pageSize=20`)).json();
  const post = posts.items.find((p) => p.visibility === "public");
  await pb.goto(`${WEB}/e/${post.id}`);
  const box = pb.locator(".replies > .composer");
  await box.locator(".ProseMirror").fill("인증 전 댓글");
  await box.locator('button:has-text("댓글 달기")').click();
  await pb.waitForSelector(".replies > .composer .error", { timeout: 15000 });
  check("unverified member can't comment (translated)", (await pb.locator(".replies > .composer .error").innerText()).includes("이메일 주소를 인증해야"));
  await shot(pb, "comment-unverified");

  // ---- admin: mark verified, delete all passkeys --------------------------------------------------
  await ap.goto(`${WEB}/admin/users/${userB}`);
  await ap.waitForSelector(".user-facts .user-email");
  check("admin: pending address shown", (await ap.locator(".user-pending-email").innerText()).includes(`${userB}@example.com`));
  await shot(ap, "admin-user-unverified");
  await ap.click('.user-actions button:has-text("이메일 인증 처리")');
  await confirmDialog(ap);
  await ap.waitForSelector(".user-detail .saved-note");
  check("admin: email marked verified", (await ap.locator(".user-facts .user-email").innerText()).includes("인증됨")
    && (await ap.locator('.user-actions button:has-text("이메일 인증 처리")').count()) === 0);
  check("member can comment now", (await me(pb))?.mustVerifyEmail === false);

  await ap.goto(`${WEB}/admin/users/${userA}`);
  await ap.waitForSelector(".user-facts .user-passkeys");
  check("admin: passkey count", (await ap.locator(".user-passkeys dd").innerText()) === "1");
  await ap.click('.user-actions button:has-text("패스키 모두 삭제")');
  await confirmDialog(ap);
  await ap.waitForSelector(".user-detail .saved-note");
  check("admin: all passkeys deleted", (await ap.locator(".user-passkeys dd").innerText()) === "0"
    && (await ap.locator('.user-actions button:has-text("패스키 모두 삭제")').count()) === 0);
  await shot(ap, "admin-user-passkeys-removed");

  await a.ctx.close();
  await b.ctx.close();
} finally {
  // ---- restore ----------------------------------------------------------------------------------
  // through the form, so the site's cached settings are refreshed too
  await ap.goto(`${WEB}/admin/site`).then(() => ap.waitForSelector("input[name=requireEmailVerification]", { timeout: 15000 }))
    .then(async () => {
      if ((await ap.isChecked("input[name=requireEmailVerification]")) !== !!siteBefore.requireEmailVerification) {
        await ap.click("input[name=requireEmailVerification]");
        await ap.click('.site-settings button[type=submit]');
        await ap.waitForSelector(".site-settings .saved-note");
      }
    }).catch(() => {});
  await ap.request.put(`${WEB}/api/admin/settings/site`, { headers: H, data: siteBefore });
  await ap.request.put(`${WEB}/api/admin/settings/mail`, {
    headers: H, data: { host: "localhost", port: 1025, security: "none", username: null, password: "", fromAddress: "blog@example.com", fromName: "bytelog" },
  });
  const site = await (await ap.request.get(`${WEB}/api/admin/settings/site`)).json();
  check("restored: site settings", site.requireEmailVerification === siteBefore.requireEmailVerification);
  await browser.close();
}

check("no page errors", consoleErrors.length === 0, consoleErrors.join(" | "));
console.log(fails === 0 ? "ALL PASSED" : `${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
