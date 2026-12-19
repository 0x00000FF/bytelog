// My account: the tab bar (profile, security, signed-in devices, sign-in history, each its own page),
// /me/security, /me/sessions and /me/logins in Korean and English, password form errors, signed-in
// devices, sign-in history, and two-step verification end to end (set up → turn on → log in with a code
// and with a recovery code → regenerate codes → turn off). Leaves the account as it found it:
// two-step verification off and the password unchanged. It never changes the password or signs
// out other devices, so other sessions of the same account are left alone.
import { createHmac } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

/** Answers the current-password dialog (backdrop modal) that guards account changes. */
async function passwordDialog(page, password) {
  await page.waitForSelector("dialog.password-prompt[open]");
  await page.fill('dialog.password-prompt input[name="current-password"]', password);
  await page.click("dialog.password-prompt button[type=submit]");
}


const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2] ?? "screenshots";
// The setup key, kept while two-step verification is on so a crashed run can still turn it off.
const SECRET_FILE = join(tmpdir(), `bytelog-e2e-2fa-${USER}.txt`);
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};

// ---- TOTP (RFC 6238: HMAC-SHA1, 30 s, 6 digits) -------------------------------------------------
function base32(s) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of s.replace(/[\s=]/g, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
}
const step = (t = Date.now()) => Math.floor(t / 1000 / 30);
function totp(secret, counter = step()) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", base32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
/** Waits for a time step no code has been used in yet (servers may refuse a code twice). */
async function freshCode(secret, usedStep) {
  while (step() <= usedStep) await new Promise((r) => setTimeout(r, 500));
  return { code: totp(secret), at: step() };
}

/** Korean text in the page's UI outside user content (same idea as i18n.mjs). */
const uiHangul = (page) => page.evaluate(() => {
  const content = ["script", "style", "title", ".sticky-post-bar", ".nav-me", ".side-section", ".author", ".brand", ".site-footer"].join(",");
  const found = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest(content) || !el.checkVisibility()) continue;
    if (/[가-힣]/.test(n.textContent)) found.push(n.textContent.trim());
  }
  // Body only: <head> carries the site name (feed links' titles), which is the admin's text, not UI.
  for (const el of document.body.querySelectorAll("[placeholder], [aria-label], [title], img[alt]")) {
    if (el.closest(content)) continue;
    for (const a of ["placeholder", "aria-label", "title", "alt"]) {
      const v = el.getAttribute(a);
      if (v && /[가-힣]/.test(v)) found.push(`${a}=${v}`);
    }
  }
  return [...new Set(found)];
});

// ---- API helpers (share the browser context's cookies) -----------------------------------------
const H = { "X-Bytelog-Request": "1" };
async function apiLogin(ctx) {
  let res = await ctx.request.post(`${WEB}/api/auth/login`, { headers: H, data: { username: USER, password: PASSWORD } });
  if (!res.ok()) throw new Error(`login ${res.status()} ${await res.text()}`);
  if ((await res.json()).twoFactorRequired) {
    if (!existsSync(SECRET_FILE)) throw new Error("two-step verification is on and the setup key is unknown");
    res = await ctx.request.post(`${WEB}/api/auth/login/2fa`, { headers: H, data: { code: totp(readFileSync(SECRET_FILE, "utf8").trim()) } });
    if (!res.ok()) throw new Error(`login/2fa ${res.status()} ${await res.text()}`);
  }
}
async function security(ctx) {
  const res = await ctx.request.get(`${WEB}/api/me/security`);
  return res.ok() ? res.json() : null;
}
/** Two-step verification off, whatever state an earlier run left. */
async function restore(ctx) {
  if (!(await security(ctx))) await apiLogin(ctx);
  if ((await security(ctx))?.twoFactor.enabled) {
    const res = await ctx.request.post(`${WEB}/api/me/2fa/disable`, { headers: H, data: { password: PASSWORD } });
    if (!res.ok()) throw new Error(`2fa/disable ${res.status()} ${await res.text()}`);
  }
  rmSync(SECRET_FILE, { force: true });
}

async function uiLogin(page, { expectCode } = {}) {
  await page.goto(`${WEB}/login?next=/me/security`);
  await page.fill('.auth-form input[name="username"]', USER);
  await page.fill('.auth-form input[type="password"]', PASSWORD);
  await page.click('.auth-form button[type="submit"]');
  if (expectCode) await page.waitForSelector('.auth-form input[name="code"]', { timeout: 20000 });
  else await page.waitForURL((u) => u.pathname.endsWith("/me/security"), { timeout: 20000 });
}

const ready = (page) => page.waitForFunction(() => !document.querySelector(".security-page .loading"), null, { timeout: 20000 });
/** Opens one of the account pages and waits for its data. */
const open = async (page, path) => {
  await page.goto(`${WEB}${path}`);
  await ready(page);
};
// Client navigation keeps the page it left mounted but hidden, so only visible parts count.
const tabs = (page) => page.locator(".page-tabs a >> visible=true").allInnerTexts();
const activeTab = (page) => page.locator('.page-tabs a[aria-current="page"] >> visible=true').allInnerTexts();
const tab = (page, label) => page.locator(".page-tabs a >> visible=true", { hasText: label });
/** Clicks a tab in the visible tab bar; returns the tab that bar marks a frame later (before the next page arrives). */
const clickTab = (page, label) => page.evaluate(async (label) => {
  const bar = [...document.querySelectorAll(".page-tabs")].find((n) => n.checkVisibility());
  [...bar.querySelectorAll("a")].find((a) => a.textContent === label).click();
  await new Promise(requestAnimationFrame);
  return bar.querySelector('a[aria-current="page"]')?.textContent;
}, label);

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const consoleErrors = [];
const watch = (p) => {
  // 400/401 come from the wrong passwords and codes this test sends on purpose.
  p.on("console", (msg) => msg.type() === "error" && !/status of 40[01]/.test(msg.text()) && consoleErrors.push(msg.text()));
  p.on("pageerror", (e) => consoleErrors.push(String(e)));
};

const ko = await browser.newContext({ locale: "ko-KR", viewport: { width: 1200, height: 900 }, acceptDownloads: true });
const page = await ko.newPage();
watch(page);

try {
  await restore(ko);
  await ko.request.post(`${WEB}/api/auth/logout`, { headers: H });
  await ko.clearCookies();

  // ---- signed out → login, then the pages in Korean ---------------------------------------------
  for (const path of ["/me/sessions", "/me/logins", "/me/security"]) {
    await page.goto(`${WEB}${path}`);
    await page.waitForURL((u) => u.pathname.endsWith("/login"), { timeout: 20000 });
    check(`signed out: ${path} sends to the login page`, new URL(page.url()).searchParams.get("next") === path, page.url());
  }
  await uiLogin(page);
  await ready(page);
  check("ko: account tabs", (await tabs(page)).join("|") === "프로필|보안|로그인된 기기|로그인 기록", (await tabs(page)).join("|"));
  check("ko: security tab active", (await activeTab(page)).join("|") === "보안", (await activeTab(page)).join("|"));
  const headings = await page.locator(".security-page h2").allInnerTexts();
  check("ko: security page sections", ["비밀번호 변경", "2단계 인증", "패스키"].every((h) => headings.includes(h)) && !headings.includes("로그인된 기기"), headings.join(" | "));
  check("ko: no devices or history on the security page", await page.locator(".security-table").count() === 0);
  check("ko: 2FA off", (await page.locator(".two-factor .security-status .badge").innerText()) === "꺼짐");
  await page.screenshot({ path: `${SHOTS}/account-security-ko.png`, fullPage: true });

  // the active tab is in the server's HTML, not set after hydration
  for (const [path, label] of [["/me/profile", "프로필"], ["/me/security", "보안"], ["/me/sessions", "로그인된 기기"], ["/me/logins", "로그인 기록"]]) {
    const html = await (await ko.request.get(`${WEB}${path}`)).text();
    const bar = /<nav class="page-tabs"[^>]*>(.*?)<\/nav>/s.exec(html)?.[1] ?? "";
    const active = [...bar.matchAll(/<a [^>]*aria-current="page"[^>]*href="([^"]+)"[^>]*>([^<]*)</g)].map((x) => `${x[1]} ${x[2]}`);
    check(`html: ${path} has its tab active`, active.join() === `${path} ${label}`, active.join() || bar.slice(0, 200));
  }

  // tab bar → devices
  check("ko: a clicked tab is marked at once", (await clickTab(page, "로그인된 기기")) === "로그인된 기기");
  await page.waitForURL((u) => u.pathname.endsWith("/me/sessions"), { timeout: 15000 });
  await ready(page);
  check("ko: devices tab active", (await activeTab(page)).join("|") === "로그인된 기기");
  check("ko: devices page has no password form or history", await page.locator(".password-form, .two-factor, .login-history").filter({ visible: true }).count() === 0);
  const current = page.locator(".security-table tr.current").filter({ visible: true });
  check("ko: this device is marked", await current.count() === 1 && (await current.innerText()).includes("현재 기기"));
  check("ko: device parsed from the user agent", /Chrome · macOS|Chrome · (Windows|Linux)/.test(await current.locator(".device").innerText()), await current.locator(".device").innerText());
  await page.screenshot({ path: `${SHOTS}/account-sessions-ko.png`, fullPage: true });

  // tab bar → history
  await tab(page, "로그인 기록").click();
  await page.waitForURL((u) => u.pathname.endsWith("/me/logins"), { timeout: 15000 });
  await page.waitForSelector(".login-history >> visible=true");
  await ready(page);
  check("ko: history tab active", (await activeTab(page)).join("|") === "로그인 기록");
  check("ko: history page has no devices", await page.locator(".security-table:not(.login-history), .password-form").filter({ visible: true }).count() === 0);
  const history = page.locator(".login-history tbody tr").filter({ visible: true });
  check("ko: sign-in history has rows", await history.count() > 0 && (await history.first().innerText()).includes("성공"), await history.first().innerText());
  await page.screenshot({ path: `${SHOTS}/account-logins-ko.png`, fullPage: true });
  const total = (await (await ko.request.get(`${WEB}/api/me/logins?page=1&pageSize=20`)).json()).total;
  if (total > 20) {
    await page.locator(".security-page .pager button").last().click();
    await page.waitForFunction(() => document.querySelector(".security-page .pager .muted")?.textContent?.startsWith("2 /"));
    await ready(page);
    // Rows from the same minute can read the same, so compare how many the second page holds.
    check("history: second page", await history.count() === Math.min(20, total - 20), `${await history.count()} rows, ${total} total`);
    await page.locator(".security-page .pager button").first().click();
    await ready(page);
  }

  // ---- link from /me, profile tab --------------------------------------------------------------
  await page.goto(`${WEB}/me`);
  check("/me links to the security page", await page.locator('.page-head a[href$="/me/security"]').count() === 1);
  await page.locator('.page-head a[href$="/me/security"]').click();
  await page.waitForURL((u) => u.pathname.endsWith("/me/security"), { timeout: 15000 });
  await ready(page);
  check("/me → security page", (await activeTab(page)).join("|") === "보안");
  await tab(page, "프로필").click();
  await page.waitForURL((u) => u.pathname.endsWith("/me/profile"), { timeout: 15000 });
  await page.waitForSelector(".profile-form >> visible=true");
  check("ko: profile tab active", (await activeTab(page)).join("|") === "프로필");

  // ---- password form errors (nothing is changed) ------------------------------------------------
  await open(page, "/me/security");
  const pw = page.locator(".password-form");
  await pw.locator('input[autocomplete="current-password"]').fill(PASSWORD);
  await pw.locator('input[autocomplete="new-password"]').nth(0).fill("new password one");
  await pw.locator('input[autocomplete="new-password"]').nth(1).fill("new password two");
  await pw.locator('button[type="submit"]').click();
  check("password: mismatch caught", (await pw.locator(".error").innerText()).includes("서로 다릅니다"));
  await pw.locator('input[autocomplete="current-password"]').fill("not the password");
  await pw.locator('input[autocomplete="new-password"]').nth(1).fill("new password one");
  await pw.locator('button[type="submit"]').click();
  await page.waitForFunction(() => !document.querySelector(".password-form .error")?.textContent?.includes("서로 다릅니다"), null, { timeout: 15000 });
  const pwError = await pw.locator(".error").innerText();
  check("password: wrong current password from the API", pwError.length > 0 && !pwError.includes("auth."), pwError);

  // ---- another device, logged out from here -----------------------------------------------------
  const other = await browser.newContext({ locale: "ko-KR", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" });
  await apiLogin(other);
  const otherId = (await (await other.request.get(`${WEB}/api/me/sessions`)).json()).find((s) => s.current)?.id;
  await open(page, "/me/sessions");
  const otherRow = page.locator(`tr[data-session="${otherId}"]`);
  check("devices: the other device is listed", await otherRow.count() === 1 && (await otherRow.locator(".device").innerText()) === "Safari · iOS", otherId);
  await otherRow.locator("button").click();
  await otherRow.waitFor({ state: "detached", timeout: 15000 });
  const otherState = await (await other.request.get(`${WEB}/api/auth/state`)).json();
  check("devices: the other device is signed out", otherState.user === null, JSON.stringify(otherState.user));
  await other.close();

  // ---- English ----------------------------------------------------------------------------------
  const en = await browser.newContext({ locale: "en-US", viewport: { width: 1200, height: 900 } });
  const ep = await en.newPage();
  watch(ep);
  await uiLogin(ep);
  await ready(ep);
  check("en: tabs in English", (await tabs(ep)).join("|") === "Profile|Security|Signed-in devices|Sign-in history", (await tabs(ep)).join("|"));
  check("en: security tab active", (await activeTab(ep)).join("|") === "Security");
  const enHeadings = await ep.locator(".security-page h2").allInnerTexts();
  check("en: sections in English", ["Change password", "Two-step verification", "Passkeys"].every((h) => enHeadings.includes(h)), enHeadings.join(" | "));
  check("en: no Korean UI text on security", (await uiHangul(ep)).length === 0, (await uiHangul(ep)).join(" | "));
  await ep.screenshot({ path: `${SHOTS}/account-en.png`, fullPage: true });
  await open(ep, "/me/logins");
  check("en: history in English", (await ep.locator(".login-history thead").innerText()).includes("Result"));
  check("en: no Korean UI text on history", (await uiHangul(ep)).length === 0, (await uiHangul(ep)).join(" | "));
  await open(ep, "/me/sessions");
  check("en: devices tab active", (await activeTab(ep)).join("|") === "Signed-in devices");
  check("en: no Korean UI text on devices", (await uiHangul(ep)).length === 0, (await uiHangul(ep)).join(" | "));
  await ep.locator(".security-table tr.current button").click(); // logs this context out
  await ep.waitForURL((u) => !u.pathname.endsWith("/me/sessions"), { timeout: 15000 });
  check("en: logging out the current device signs out", (await (await en.request.get(`${WEB}/api/auth/state`)).json()).user === null);
  await en.close();

  // ---- two-step verification: set up and turn on ------------------------------------------------
  await open(page, "/me/security");
  const tf = page.locator(".two-factor");
  await tf.locator(".security-status button").click();
  await page.waitForSelector("dialog.password-prompt[open]");
  const prompt = await page.locator("dialog.password-prompt").innerText();
  check("2fa: password asked in a dialog that says what happens", prompt.includes("2단계 인증 켜기") && prompt.includes("QR") && prompt.includes(`@${USER}`), prompt);
  await passwordDialog(page, "not the password");
  await page.locator(".password-prompt-error").waitFor({ timeout: 15000 });
  check("2fa: wrong password refused inside the dialog", (await page.locator(".password-prompt-error").innerText()).includes("비밀번호가 맞지 않습니다")
    && await page.locator("dialog.password-prompt[open]").count() === 1);
  await passwordDialog(page, PASSWORD);
  await tf.locator("img.totp-qr").waitFor({ timeout: 15000 });
  check("2fa: QR shown", (await tf.locator("img.totp-qr").getAttribute("src")).startsWith("data:image/png"));
  const secret = (await tf.locator(".totp-secret").inputValue()).replace(/\s/g, "");
  writeFileSync(SECRET_FILE, secret);
  check("2fa: setup key shown", /^[A-Z2-7]{16,}$/.test(secret), secret);
  await page.screenshot({ path: `${SHOTS}/account-2fa-setup.png`, fullPage: true });
  await tf.locator('input[name="code"]').fill("000000");
  await tf.locator('button[type="submit"]').click();
  await tf.locator(".error").waitFor({ timeout: 15000 });
  check("2fa: wrong code refused", (await tf.locator(".error").innerText()).length > 0);
  let used = step();
  await tf.locator('input[name="code"]').fill(totp(secret, used));
  await tf.locator('button[type="submit"]').click();
  await tf.locator(".recovery-code-list").waitFor({ timeout: 15000 });
  const codes = await tf.locator(".recovery-code-list code").allInnerTexts();
  check("2fa: ten recovery codes shown", codes.length === 10, codes.join(","));
  const [download] = await Promise.all([page.waitForEvent("download"), tf.locator(".recovery-codes button", { hasText: "다운로드" }).click()]);
  const downloaded = readFileSync(await download.path(), "utf8").trim().split("\n");
  check("2fa: codes download as .txt", download.suggestedFilename().endsWith(".txt") && downloaded.join() === codes.join(), download.suggestedFilename());
  await page.screenshot({ path: `${SHOTS}/account-2fa-codes.png`, fullPage: true });
  await tf.locator(".recovery-codes button", { hasText: "다 저장했습니다" }).click();
  check("2fa: codes gone after closing", await tf.locator(".recovery-code-list").count() === 0);
  check("2fa: on, 10 codes left", (await tf.locator(".security-status").innerText()).includes("켜짐") && (await tf.locator(".security-status").innerText()).includes("10개"));
  await page.reload();
  await ready(page);
  check("2fa: still on after reload", (await tf.locator(".security-status .badge").innerText()) === "켜짐");

  // ---- log out, log in with a code ---------------------------------------------------------------
  await page.click("header .nav-me");
  await page.click(".profile-menu-logout");
  await page.waitForURL((u) => !u.pathname.includes("/me"), { timeout: 15000 });
  await uiLogin(page, { expectCode: true });
  check("login: asks for the code", await page.locator('.auth-form input[type="password"]').count() === 0);
  await page.screenshot({ path: `${SHOTS}/account-login-2fa.png`, fullPage: true });
  await page.fill('.auth-form input[name="code"]', "000000");
  await page.click('.auth-form button[type="submit"]');
  await page.waitForSelector(".auth-error", { timeout: 15000 });
  const codeError = await page.locator(".auth-error").first().innerText();
  check("login: wrong code refused, still on the code step", !codeError.includes("auth.") && await page.locator('.auth-form input[name="code"]').count() === 1, codeError);
  ({ at: used } = await freshCode(secret, used).then(async ({ code, at }) => {
    await page.fill('.auth-form input[name="code"]', code);
    return { at };
  }));
  await page.click('.auth-form button[type="submit"]');
  await page.waitForURL((u) => u.pathname.endsWith("/me/security"), { timeout: 20000 });
  check("login: signed in with the code", true);
  await open(page, "/me/logins");
  const firstLogin = await page.locator(".login-history tbody tr").first().innerText();
  check("history: the 2FA sign-in is listed", firstLogin.includes("성공") && firstLogin.includes("2단계 인증"), firstLogin);
  check("history: the wrong code is listed", (await page.locator(".login-history tbody").innerText()).includes("인증 실패"));

  // ---- log in with a recovery code ---------------------------------------------------------------
  await page.click("header .nav-me");
  await page.click(".profile-menu-logout");
  await page.waitForURL((u) => !u.pathname.includes("/me"), { timeout: 15000 });
  await uiLogin(page, { expectCode: true });
  await page.fill('.auth-form input[name="code"]', codes[0]);
  await page.click('.auth-form button[type="submit"]');
  await page.waitForURL((u) => u.pathname.endsWith("/me/security"), { timeout: 20000 });
  await ready(page);
  check("login: signed in with a recovery code, 9 left", (await tf.locator(".security-status").innerText()).includes("9개"));

  // ---- regenerate, then turn off -----------------------------------------------------------------
  await tf.locator(".security-status button", { hasText: "복구 코드 다시 만들기" }).click();
  await passwordDialog(page, PASSWORD);
  await tf.locator(".recovery-code-list").waitFor({ timeout: 15000 });
  const fresh = await tf.locator(".recovery-code-list code").allInnerTexts();
  check("2fa: new recovery codes", fresh.length === 10 && !fresh.includes(codes[1]));
  await tf.locator(".recovery-codes button", { hasText: "다 저장했습니다" }).click();
  check("2fa: 10 codes left again", (await tf.locator(".security-status").innerText()).includes("10개"));

  await tf.locator(".security-status button", { hasText: "끄기" }).click();
  await page.waitForSelector("dialog.password-prompt[open]");
  check("2fa: turning off is a red action in the dialog", (await page.locator("dialog.password-prompt").innerText()).includes("2단계 인증 끄기")
    && await page.locator("dialog.password-prompt button[type=submit].danger").count() === 1);
  await passwordDialog(page, PASSWORD);
  await tf.locator(".security-status .badge", { hasText: "꺼짐" }).waitFor({ timeout: 15000 });
  check("2fa: turned off", (await security(ko))?.twoFactor.enabled === false);
  rmSync(SECRET_FILE, { force: true });

  // A throwaway account for what would disturb owner: other devices signed out, a real password change.
  const tmpUser = `e2esec${Date.now().toString(36).slice(-6)}`;
  const tmpPw = "throwaway-password-1";
  const devA = await browser.newContext({ locale: "ko-KR", viewport: { width: 1200, height: 900 } });
  const devB = await browser.newContext({ locale: "ko-KR" });
  const reg = await devA.request.post(`${WEB}/api/auth/register`, { headers: H, data: { username: tmpUser, password: tmpPw } });
  check("throwaway: registered", reg.ok(), String(reg.status()));
  await devB.request.post(`${WEB}/api/auth/login`, { headers: H, data: { username: tmpUser, password: tmpPw } });
  check("throwaway: second device signed in", (await devB.request.get(`${WEB}/api/me/profile`)).status() === 200);
  const pa = await devA.newPage();
  watch(pa);
  await open(pa, "/me/sessions");
  await pa.locator(".security-actions button").click();
  await pa.waitForSelector(".confirm-dialog[open]");
  await pa.click(".confirm-dialog button.danger");
  await pa.waitForFunction(() => document.querySelectorAll(".security-table tbody tr[data-session]").length === 1, null, { timeout: 15000 });
  check("throwaway: other devices signed out from the UI", (await devB.request.get(`${WEB}/api/me/profile`)).status() === 401
    && (await devA.request.get(`${WEB}/api/me/profile`)).status() === 200);
  await open(pa, "/me/security");
  const pwInputs = pa.locator('.security-form input[type="password"]');
  await pwInputs.nth(0).fill(tmpPw);
  await pwInputs.nth(1).fill("throwaway-password-2");
  await pwInputs.nth(2).fill("throwaway-password-2");
  await pa.locator('.security-form button[type="submit"]').first().click();
  await pa.waitForSelector(".security-form .success", { timeout: 15000 });
  check("throwaway: password changed from the UI", (await pa.locator(".security-form .success").innerText()).includes("바꿨습니다")
    && (await devA.request.get(`${WEB}/api/me/profile`)).status() === 200);
  const oldPw = await devB.request.post(`${WEB}/api/auth/login`, { headers: H, data: { username: tmpUser, password: tmpPw } });
  const newPw = await devB.request.post(`${WEB}/api/auth/login`, { headers: H, data: { username: tmpUser, password: "throwaway-password-2" } });
  check("throwaway: old password refused, new one accepted", oldPw.status() === 401 && newPw.status() === 200);
  await devA.close();
  await devB.close();

  check("no console errors", consoleErrors.length === 0, consoleErrors.join(" | "));
} catch (e) {
  check("test ran to the end", false, String(e?.stack ?? e));
} finally {
  try {
    await restore(ko);
    const s = await security(ko);
    check("restored: two-step verification off", s?.twoFactor.enabled === false);
    await ko.request.post(`${WEB}/api/auth/logout`, { headers: H }); // don't leave this run's session behind
  } catch (e) {
    check("restored: two-step verification off", false, String(e));
  }
  await browser.close();
}

console.log(`\n${fails === 0 ? "ALL PASSED" : `${fails} FAILED`}`);
process.exit(fails ? 1 : 0);
