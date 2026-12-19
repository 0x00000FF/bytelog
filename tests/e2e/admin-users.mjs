// Admin: user management and site settings. Registers a throwaway account (registration must be
// open), drives every user action on it through the UI, checks the site name follows the settings
// in the header and <title>, and puts the site settings back as they were.
// Usage: node admin-users.mjs [screenshot dir]
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });

// ---- API helpers -----------------------------------------------------------------------------

const H = { "Content-Type": "application/json", "X-Bytelog-Request": "1" };
const authCookie = (res) => res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("bytelog.auth="));

/** Signs in through the API. `wait`: if the account asks for a second step, try again later. */
async function login(username, password, { wait = false } = {}) {
  for (let i = 0; ; i++) {
    const res = await fetch(`${WEB}/api/auth/login`, { method: "POST", headers: H, body: JSON.stringify({ username, password }) });
    const body = await res.json().catch(() => ({}));
    if (res.ok && !body.twoFactorRequired) return { status: res.status, body, cookie: authCookie(res) };
    if (!wait || !body.twoFactorRequired || i >= 36) return { status: res.status, body, cookie: null };
    await sleep(5000);
  }
}

const call = async (cookie, path, init = {}) => {
  const res = await fetch(`${WEB}${path}`, { ...init, headers: { ...H, cookie, ...init.headers } });
  return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => null) };
};
const stateOf = async (cookie) => (await call(cookie, "/api/auth/state")).body;

// ---- setup -------------------------------------------------------------------------------------

/** Answers the current-password dialog. */
async function reauth(p, password) {
  await p.waitForSelector("dialog.password-prompt[open]");
  await p.fill('dialog.password-prompt[open] input[name="current-password"]', password);
  await p.click('dialog.password-prompt[open] button[type="submit"]');
}

const owner = await login(USER, PASSWORD, { wait: true });
if (!owner.cookie) {
  console.log(`FAIL could not sign in as ${USER} (${owner.status} ${JSON.stringify(owner.body)})`);
  process.exit(1);
}
const original = (await call(owner.cookie, "/api/admin/settings/site")).body;
check("site settings load", original && typeof original.name === "string", JSON.stringify(original));

const tmpName = `e2eadm${Date.now().toString(36)}`;
const tmpPassword = "throwaway pass 1";
const tmpPassword2 = "throwaway pass 2";
const reg = await fetch(`${WEB}/api/auth/register`, { method: "POST", headers: H, body: JSON.stringify({ username: tmpName, password: tmpPassword }) });
let tmpCookie = authCookie(reg);
check("throwaway user registered", reg.ok && !!tmpCookie, String(reg.status));

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const consoleErrors = [];
const watch = (p) => {
  // 4xx are the refusals this test asks for on purpose (short password, suspended sign-in).
  p.on("console", (m) => m.type() === "error" && !/status of 4\d\d/.test(m.text()) && consoleErrors.push(m.text()));
  p.on("pageerror", (e) => consoleErrors.push(String(e)));
};
const [cookieName, cookieValue] = owner.cookie.split(/=(.*)/s);
const contextFor = async (locale) => {
  const ctx = await browser.newContext({ locale, viewport: { width: 1280, height: 900 } });
  await ctx.addCookies([{ name: cookieName, value: cookieValue, domain: "localhost", path: "/", httpOnly: true, sameSite: "Strict" }]);
  return ctx;
};
/** Clicks the dialog's go-ahead button. */
const accept = async (page) => {
  await page.waitForSelector("dialog.confirm-dialog[open]");
  await page.click('dialog.confirm-dialog[open] button[type="submit"]');
  await page.waitForSelector("dialog.confirm-dialog[open]", { state: "detached" }).catch(() => {});
};
// Client navigation keeps the page it left mounted but hidden, so only visible parts count.
const actionButton = (page, label) => page.locator(".user-actions button >> visible=true", { hasText: label });
const waitIdle = (page) => page.waitForFunction(() => !document.querySelector(".user-actions .fa-spinner, .user-detail .loading"));
const userTabs = (page) => page.locator(".page-tabs a >> visible=true").allInnerTexts();
const activeUserTab = (page) => page.locator('.page-tabs a[aria-current="page"] >> visible=true').allInnerTexts();
const userTab = (page, label) => page.locator(".page-tabs a >> visible=true", { hasText: label });
const table = (page) => page.locator(".user-detail .admin-table >> visible=true");
/** Clicks a tab in the visible tab bar; returns the tab that bar marks a frame later (before the next page arrives). */
const clickTab = (page, label) => page.evaluate(async (label) => {
  const bar = [...document.querySelectorAll(".page-tabs")].find((n) => n.checkVisibility());
  [...bar.querySelectorAll("a")].find((a) => a.textContent === label).click();
  await new Promise(requestAnimationFrame);
  return bar.querySelector('a[aria-current="page"]')?.textContent;
}, label);
/** The active user tab as the server sends it, before any script runs. */
const htmlActiveTab = async (path) => {
  const html = await (await fetch(`${WEB}${path}`, { headers: { cookie: owner.cookie } })).text();
  const bar = /<nav class="page-tabs"[^>]*>(.*?)<\/nav>/s.exec(html)?.[1] ?? "";
  return [...bar.matchAll(/<a [^>]*aria-current="page"[^>]*href="([^"]+)"[^>]*>([^<]*)</g)].map((x) => `${x[1]} ${x[2]}`).join();
};

let restored = false;
try {
  // ---- user list (ko) ------------------------------------------------------------------------
  const ko = await contextFor("ko-KR");
  const p = await ko.newPage();
  watch(p);
  await p.goto(`${WEB}/admin/users`);
  check("ko: users heading", (await p.locator("h1.admin-title").innerText()) === "사용자");
  check("ko: sidebar has users and site tabs",
    (await p.locator(".admin-nav:visible").innerText()).includes("사용자") && (await p.locator(".admin-nav:visible").innerText()).includes("사이트"));
  await p.waitForSelector(".user-table tbody tr .user-cell");
  check("ko: count shown", /\d+명/.test(await p.locator(".admin-toolbar .muted").innerText()));
  check("ko: owner listed as admin and you",
    (await p.locator(".user-table tbody tr", { hasText: `@${USER}` }).locator(".badge-admin, .badge-you").count()) === 2);
  check("ko: no native select", (await p.locator("select").count()) === 0);
  await shot(p, "admin-users-ko");

  await p.fill('.admin-toolbar input[type="search"]', tmpName);
  await p.press('.admin-toolbar input[type="search"]', "Enter");
  await p.waitForFunction((n) => {
    const rows = document.querySelectorAll(".user-table tbody tr");
    return rows.length === 1 && rows[0].textContent.includes(n);
  }, tmpName);
  check("ko: search finds the new user", true);
  check("ko: new user is a member", (await p.locator(".user-table tbody tr .badge-kind").innerText()) === "회원");

  // status filter: suspended → the new user is not there
  await p.locator(".admin-toolbar .select-trigger").nth(1).click();
  await p.locator(".select-list li", { hasText: "정지됨" }).click();
  const hidden = await p.waitForFunction((n) => !document.querySelector(".user-table .loading")
    && ![...document.querySelectorAll(".user-table tbody tr")].some((r) => r.textContent.includes(n)), tmpName, { timeout: 10000 }).then(() => true, () => false);
  check("ko: suspended filter hides active user", hidden);
  await p.locator(".admin-toolbar .select-trigger").nth(1).click();
  await p.locator(".select-list li", { hasText: "모든 상태" }).click();
  await p.waitForSelector(`.user-table tbody tr:has-text("${tmpName}")`);

  // row → detail
  await p.locator(".user-table tbody tr", { hasText: tmpName }).locator("td").nth(4).click();
  await p.waitForURL(`**/admin/users/${tmpName}`);
  await p.waitForSelector(".user-head");
  await waitIdle(p);
  check("ko: detail header shows the user", (await p.locator(".user-head").innerText()).includes(`@${tmpName}`));
  check("ko: title is the username", (await p.title()).startsWith(tmpName));
  check("ko: user tabs", (await userTabs(p)).join("|") === "개요|세션|로그인 기록", (await userTabs(p)).join("|"));
  check("ko: overview tab active", (await activeUserTab(p)).join("|") === "개요");
  check("ko: overview has the facts and no tables", (await p.locator(".user-facts").count()) === 1 && (await p.locator(".user-detail .admin-table").count()) === 0);
  const labels = async () => (await p.locator(".user-actions button >> visible=true").allInnerTexts()).map((s) => s.trim());
  let l = await labels();
  check("ko: member actions shown", ["관리자 지정", "정지", "모든 세션 로그아웃", "비밀번호 재설정"].every((x) => l.includes(x)), l.join(", "));
  check("ko: 2FA off → no turn-off action", !l.includes("2단계 인증 해제"));
  await shot(p, "admin-user-detail-ko");
  for (const [path, label] of [["", "개요"], ["/sessions", "세션"], ["/logins", "로그인 기록"]]) {
    const href = `/admin/users/${tmpName}${path}`;
    const active = await htmlActiveTab(href);
    check(`html: ${path || "overview"} has its tab active`, active === `${href} ${label}`, active);
  }

  // tab bar → sessions → sign-ins → overview
  check("ko: a clicked user tab is marked at once", (await clickTab(p, "세션")) === "세션");
  await p.waitForURL(`**/admin/users/${tmpName}/sessions`);
  await waitIdle(p);
  check("ko: sessions tab active", (await activeUserTab(p)).join("|") === "세션");
  check("ko: sessions page shows the same head", (await p.locator(".user-head >> visible=true").innerText()).includes(`@${tmpName}`));
  check("ko: register session listed", (await table(p).locator("tbody tr td.ua").count()) >= 1);
  check("ko: sessions page has no facts", (await p.locator(".user-facts").filter({ visible: true }).count()) === 0);
  check("ko: sessions title", (await p.title()).startsWith(`${tmpName} · 세션`), await p.title());
  await shot(p, "admin-user-sessions-ko");
  await userTab(p, "로그인 기록").click();
  await p.waitForURL(`**/admin/users/${tmpName}/logins`);
  await waitIdle(p);
  check("ko: sign-ins tab active", (await activeUserTab(p)).join("|") === "로그인 기록");
  check("ko: sign-ins page has the history table", (await table(p).locator("thead").innerText()).includes("결과"));
  check("ko: sign-ins title", (await p.title()).startsWith(`${tmpName} · 로그인 기록`), await p.title());
  await userTab(p, "개요").click();
  await p.waitForURL(`**/admin/users/${tmpName}`);
  await waitIdle(p);
  check("ko: back on the overview", (await activeUserTab(p)).join("|") === "개요" && (await labels()).includes("비밀번호 재설정"));
  check("ko: sidebar keeps users highlighted", (await p.locator(".admin-nav:visible a.active").innerText()).includes("사용자"));

  // role
  // making an admin asks for the acting admin's own password: a wrong one stays in the dialog
  await actionButton(p, "관리자 지정").click();
  await reauth(p, "not the password");
  await p.waitForSelector("dialog.password-prompt[open] .password-prompt-error");
  check("api: wrong password makes no admin", (await stateOf(tmpCookie))?.user?.isAdmin === false);
  await reauth(p, PASSWORD);
  await p.waitForSelector(".user-head .badge-admin");
  await waitIdle(p);
  l = await labels();
  check("ko: made admin", l.includes("관리자 해제") && !l.includes("정지"), l.join(", "));
  check("api: user is admin", (await stateOf(tmpCookie))?.user?.isAdmin === true);
  await actionButton(p, "관리자 해제").click();
  await p.waitForSelector("dialog.confirm-dialog[open] button.danger");
  await accept(p);
  await p.waitForSelector(".user-head .badge-admin", { state: "detached" });
  await waitIdle(p);
  check("ko: admin removed", (await labels()).includes("관리자 지정"));

  // suspend
  await actionButton(p, "정지").click();
  await accept(p);
  await p.waitForSelector(".user-head .badge-suspended");
  await waitIdle(p);
  check("ko: suspended", (await labels()).includes("정지 해제"));
  check("api: suspension signs the user out", (await stateOf(tmpCookie))?.user === null);
  const blocked = await login(tmpName, tmpPassword);
  check("api: suspended user cannot sign in", blocked.status === 403 && /auth\.suspended/.test(blocked.body?.detail ?? ""), JSON.stringify(blocked.body));
  await actionButton(p, "정지 해제").click();
  await p.waitForSelector(".user-head .badge-suspended", { state: "detached" });
  await waitIdle(p);
  check("ko: unsuspended", (await labels()).includes("정지"));
  tmpCookie = (await login(tmpName, tmpPassword)).cookie;
  check("api: unsuspended user signs in", !!tmpCookie);

  // password reset: mismatch, API error code in Korean, then a real change
  await actionButton(p, "비밀번호 재설정").click();
  await p.fill('.password-reset input[name="newPassword"]', "short");
  await p.fill('.password-reset input[name="confirmPassword"]', "shorter");
  check("ko: mismatch shown", (await p.locator(".password-reset .error").innerText()).includes("일치하지"));
  await p.fill('.password-reset input[name="confirmPassword"]', "short");
  await p.click('.password-reset button[type="submit"]');
  await reauth(p, PASSWORD);
  await p.waitForSelector(".user-detail > .error");
  const shortError = await p.locator(".user-detail > .error").innerText();
  check("ko: API error translated", /[가-힣]/.test(shortError) && !shortError.includes("auth."), shortError);
  await p.fill('.password-reset input[name="newPassword"]', tmpPassword2);
  await p.fill('.password-reset input[name="confirmPassword"]', tmpPassword2);
  await p.click('.password-reset button[type="submit"]');
  await reauth(p, PASSWORD);
  await p.waitForSelector(".user-detail > .saved-note");
  check("ko: password changed", (await p.locator(".user-detail > .saved-note").innerText()).includes("비밀번호를 바꿨습니다"));
  check("ko: form closed", (await p.locator(".password-reset").count()) === 0);
  check("api: password change signs the user out", (await stateOf(tmpCookie))?.user === null);
  check("api: old password refused", (await login(tmpName, tmpPassword)).cookie == null);
  tmpCookie = (await login(tmpName, tmpPassword2)).cookie;
  check("api: new password works", !!tmpCookie);

  // revoke sessions, from the sessions page
  await p.goto(`${WEB}/admin/users/${tmpName}/sessions`);
  await p.waitForSelector(".user-head");
  await waitIdle(p);
  check("ko: new session listed", (await table(p).locator("tbody td.ua").count()) >= 1);
  await actionButton(p, "모든 세션 로그아웃").click();
  await accept(p);
  await p.waitForSelector(".user-detail > .saved-note");
  await waitIdle(p);
  check("ko: sessions table empty", (await table(p).locator("tbody").innerText()).includes("세션 없음"));
  check("ko: revoke action hidden without sessions", !(await labels()).includes("모든 세션 로그아웃"));
  check("api: revoked session signed out", (await stateOf(tmpCookie))?.user === null);
  await shot(p, "admin-user-actions-ko");
  await p.goto(`${WEB}/admin/users/${tmpName}/logins`);
  await waitIdle(p);
  check("ko: sign-ins listed", (await table(p).locator("tbody .badge").count()) >= 2);
  await shot(p, "admin-user-logins-ko");
  await p.goto(`${WEB}/admin/users/${tmpName}`);
  await waitIdle(p);
  check("ko: overview hides revoke without sessions", !(await labels()).includes("모든 세션 로그아웃"));

  // yourself: no role/suspend
  await p.goto(`${WEB}/admin/users/${USER}`);
  await p.waitForSelector(".user-head");
  await waitIdle(p);
  l = await labels();
  check("ko: own page has no role or suspend action", !l.some((x) => ["관리자 해제", "관리자 지정", "정지"].includes(x)), l.join(", "));

  // ---- site settings (ko) ------------------------------------------------------------------
  await p.goto(`${WEB}/admin/site`);
  check("ko: site heading", (await p.locator("h1.admin-title").innerText()) === "사이트 설정");
  await p.waitForSelector('.site-settings input[name="name"]');
  check("ko: form shows the saved name", (await p.inputValue('.site-settings input[name="name"]')) === original.name);
  check("ko: no native select on site page", (await p.locator("select").count()) === 0);
  await shot(p, "admin-site-ko");
  const temp = `${original.name} e2e`;
  await p.fill('.site-settings input[name="name"]', temp);
  await p.click('.site-settings > .actions button[type="submit"]');
  await p.waitForSelector(".site-settings .saved-note");
  check("ko: saved state shown", (await p.locator(".site-settings .saved-note").innerText()).includes("저장됨"));
  await p.waitForFunction((n) => document.querySelector(".site-header .brand")?.textContent?.trim() === n, temp, { timeout: 10000 })
    .then(() => check("ko: header follows without reload", true), () => check("ko: header follows without reload", false));
  await p.click(".site-header .brand");
  await p.waitForURL(`${WEB}/`);
  await p.waitForFunction((n) => document.title === n, temp, { timeout: 10000 }).catch(() => {});
  check("ko: home <title> follows", (await p.title()) === temp, await p.title());
  const fresh = await (await fetch(`${WEB}/`, { headers: { "Accept-Language": "ko" } })).text();
  check("fresh request: brand follows", fresh.includes(`<!-- -->${temp}</a>`) || fresh.includes(`> ${temp}</a>`));
  check("fresh request: og:site_name follows", fresh.includes(`property="og:site_name" content="${temp}"`));
  check("fresh request: <title> follows", fresh.includes(`<title>${temp}</title>`));

  // post policy via the custom Select, then restore everything through the form
  await p.goto(`${WEB}/admin/site`);
  await p.waitForSelector('.site-settings input[name="name"]');
  await p.locator(".post-policy .select-trigger").click();
  check("ko: policy options", (await p.locator(".select-list li").allInnerTexts()).join("|").includes("모든 회원"));
  await p.keyboard.press("Escape");
  await p.fill('.site-settings input[name="name"]', original.name);
  await p.click('.site-settings > .actions button[type="submit"]');
  await p.waitForSelector(".site-settings .saved-note");
  await p.waitForFunction((n) => document.querySelector(".site-header .brand")?.textContent?.trim() === n, original.name, { timeout: 10000 }).catch(() => {});
  restored = true;
  check("ko: header back to the original name", (await p.locator(".site-header .brand").innerText()).trim() === original.name);

  // ---- English -----------------------------------------------------------------------------
  const en = await contextFor("en-US");
  const e = await en.newPage();
  watch(e);
  const hangul = () => e.evaluate(() => {
    const skip = ".admin-table td, .user-head h1, .user-meta, script, style, title";
    // The site's name is the owner's text, whatever the language (shown in the header's brand).
    const site = document.querySelector(".brand")?.textContent?.trim();
    const found = [];
    const w = document.createTreeWalker(document.querySelector("main") ?? document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const el = n.parentElement;
      if (el && !el.closest(skip) && el.checkVisibility() && /[가-힣]/.test(n.textContent) && n.textContent.trim() !== site) found.push(n.textContent.trim());
    }
    for (const el of document.querySelectorAll("main [placeholder], main [aria-label], main [title]"))
      for (const a of ["placeholder", "aria-label", "title"]) { const v = el.getAttribute(a); if (v && /[가-힣]/.test(v) && v.trim() !== site) found.push(v); }
    return found;
  });
  await e.goto(`${WEB}/admin/users`);
  await e.waitForSelector(".user-table tbody tr .user-cell");
  check("en: users heading", (await e.locator("h1.admin-title").innerText()) === "Users");
  check("en: no Korean UI on users", (await hangul()).length === 0, (await hangul()).join(" | "));
  await shot(e, "admin-users-en");
  await e.goto(`${WEB}/admin/users/${tmpName}`);
  await e.waitForSelector(".user-head");
  await e.waitForFunction(() => !document.querySelector(".user-detail .loading"));
  check("en: actions in English", (await e.locator(".user-actions").innerText()).includes("Make admin"));
  check("en: tabs in English", (await userTabs(e)).join("|") === "Overview|Sessions|Sign-in history", (await userTabs(e)).join("|"));
  check("en: no Korean UI on detail", (await hangul()).length === 0, (await hangul()).join(" | "));
  await shot(e, "admin-user-detail-en");
  for (const path of ["sessions", "logins"]) {
    await e.goto(`${WEB}/admin/users/${tmpName}/${path}`);
    await e.waitForSelector(".user-head");
    await e.waitForFunction(() => !document.querySelector(".user-detail .loading"));
    check(`en: no Korean UI on ${path}`, (await hangul()).length === 0, (await hangul()).join(" | "));
  }
  await e.goto(`${WEB}/admin/site`);
  await e.waitForSelector('.site-settings input[name="name"]');
  check("en: site heading", (await e.locator("h1.admin-title").innerText()) === "Site settings");
  check("en: no Korean UI on site", (await hangul()).length === 0, (await hangul()).join(" | "));
  check("en: admin title template uses the site name", (await e.title()) === `Site settings · Admin · ${original.name}`, await e.title());
  await shot(e, "admin-site-en");

  check("no console errors", consoleErrors.length === 0, consoleErrors.join(" | "));
} catch (err) {
  console.log(`FAIL unexpected error: ${err?.stack ?? err}`);
  fails++;
} finally {
  await browser.close();
  // Back to the settings found at the start. (Through the API this skips the page cache refresh,
  // so the form above restores the name first; this covers a run that stopped half way.)
  const now = (await call(owner.cookie, "/api/admin/settings/site")).body;
  if (JSON.stringify(now) !== JSON.stringify(original)) {
    const put = await call(owner.cookie, "/api/admin/settings/site", { method: "PUT", body: JSON.stringify(original) });
    console.log(`${put.status === 200 ? "INFO" : "FAIL"} site settings restored through the API (${put.status})${restored ? "" : "; the cached site name may stay until it expires"}`);
    if (put.status !== 200) fails++;
  }
}

console.log(fails === 0 ? "ALL PASSED" : `${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
