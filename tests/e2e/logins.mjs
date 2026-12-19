// Sign-in details: the history rows open a page with the GeoIP lookup and the browser fingerprint,
// in the account pages and the admin's user pages. Sign-ins are made straight against the API
// (BYTELOG_API, default :5080) so X-Forwarded-For sets the address, with a `client` object built
// by running the frontend's own collectFingerprint() in the browser. Registers a throwaway account.
// Usage: node logins.mjs [screenshot dir]
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const API = process.env.BYTELOG_API ?? "http://localhost:5080";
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

// The collector the login form uses, compiled for the browser.
const FRONTEND = new URL("../../frontend/", import.meta.url);
const ts = createRequire(new URL("package.json", FRONTEND))("typescript");
const collector = ts.transpileModule(readFileSync(new URL("src/lib/fingerprint.ts", FRONTEND), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const consoleErrors = [];
const watch = (p) => {
  p.on("console", (m) => m.type() === "error" && !/status of 404/.test(m.text()) && consoleErrors.push(m.text()));
  p.on("pageerror", (e) => consoleErrors.push(String(e)));
};

/** Signs in through the API from `ip` with `client`; the session cookie lands in the page's context. */
async function signIn(page, username, password, ip, client) {
  for (let i = 0; ; i++) {
    const res = await page.request.post(`${API}/api/auth/login`, {
      headers: { "X-Bytelog-Request": "1", "X-Forwarded-For": ip, "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8" },
      data: { username, password, ...(client ? { client } : {}) },
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok() && !body.twoFactorRequired) return true;
    if (!body.twoFactorRequired || i >= 36) return false;
    await sleep(5000); // another test has two-step verification on for a moment
  }
}

/** Korean text in the visible UI of the page's main column (user names, the user head and raw values aside). */
const hangul = (page) => page.evaluate(() => {
  const found = [];
  const root = document.querySelector("main") ?? document.body;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest("script, style, pre, code, .side-section, .user-head") || !el.checkVisibility()) continue;
    if (/[가-힣]/.test(n.textContent)) found.push(n.textContent.trim());
  }
  for (const el of root.querySelectorAll("[aria-label], [title]")) {
    for (const a of ["aria-label", "title"]) {
      const v = el.getAttribute(a);
      if (v && /[가-힣]/.test(v) && !el.closest(".user-head") && el.checkVisibility()) found.push(`${a}=${v}`);
    }
  }
  return [...new Set(found)];
});

const loaded = (page) => page.waitForFunction(() => !document.querySelector(".login-detail .loading, .user-detail .loading, .login-history .loading"));
const kv = (page, section, key) => page.locator(`${section} tr[data-key="${key}"] td:visible`).first();

try {
  const ko = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 } });
  const p = await ko.newPage();
  watch(p);
  await p.goto(`${WEB}/`);
  const client = await p.evaluate(async (code) => {
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    return (await import(url)).collectFingerprint();
  }, collector);
  check("collector ran", typeof client.userAgent === "string" && client.screen?.width > 0, JSON.stringify(client).slice(0, 200));

  // An old-style sign-in (nothing collected), a private address, then two public ones; the last is this page's session.
  check("sign in without a fingerprint", await signIn(p, USER, PASSWORD, "192.0.2.10", null));
  check("sign in from a private address", await signIn(p, USER, PASSWORD, "10.20.30.40", client));
  check("sign in from 1.1.1.1", await signIn(p, USER, PASSWORD, "1.1.1.1", client));
  check("sign in from 8.8.8.8", await signIn(p, USER, PASSWORD, "8.8.8.8", client));
  const mine = (await (await p.request.get(`${WEB}/api/me/logins?pageSize=4`)).json()).items;
  const [google, cloudflare, privateNet, bare] = mine;
  check("history has the four sign-ins", google?.ip === "8.8.8.8" && cloudflare?.ip === "1.1.1.1" && privateNet?.ip === "10.20.30.40" && bare?.ip === "192.0.2.10",
    JSON.stringify(mine.map((x) => x.ip)));

  // ---- the list --------------------------------------------------------------------------------
  await p.goto(`${WEB}/me/logins`);
  await loaded(p);
  const first = p.locator(".login-history tbody tr").first();
  check("ko: row links to its details", (await first.locator("td a").first().getAttribute("href")) === `/me/logins/${google.id}`);
  check("ko: row shows flag and city", (await first.innerText()).includes("🇺🇸 Mountain View"), await first.innerText());
  check("ko: place column", (await p.locator(".login-history thead").innerText()).includes("위치"));
  await shot(p, "me-logins-ko");
  await first.locator("td").nth(2).click(); // the method cell: the whole row navigates
  await p.waitForURL(`**/me/logins/${google.id}`);
  await loaded(p);

  // ---- details: public address ---------------------------------------------------------------
  check("ko: title", (await p.title()).startsWith("로그인 상세"), await p.title());
  check("ko: noindex", ((await p.locator('meta[name="robots"]').getAttribute("content")) ?? "").includes("noindex"));
  check("ko: logins tab active", (await p.locator(".page-tabs a.active:visible").innerText()) === "로그인 기록");
  check("ko: back link", (await p.locator(".login-back a").getAttribute("href")) === "/me/logins");
  check("ko: result badge", (await kv(p, ".login-summary", "result").innerText()) === "성공");
  check("ko: this device", (await kv(p, ".login-summary", "session").innerText()).includes("현재 기기"), await kv(p, ".login-summary", "session").innerText());
  check("ko: ip", (await kv(p, ".login-geo", "ip").innerText()) === "8.8.8.8");
  check("ko: country in Korean with flag", (await kv(p, ".login-geo", "country").innerText()).includes("🇺🇸미국") ||
    (await kv(p, ".login-geo", "country").innerText()).includes("미국"), await kv(p, ".login-geo", "country").innerText());
  check("ko: city", (await kv(p, ".login-geo", "city").innerText()) === "Mountain View");
  const map = p.locator('.login-geo tr[data-key="coordinates"] a');
  check("ko: map link", /^https:\/\/www\.openstreetmap\.org\/\?mlat=37\.\d+&mlon=-122\.\d+#map=10\//.test(await map.getAttribute("href") ?? "") &&
    (await map.getAttribute("target")) === "_blank" && (await map.getAttribute("rel")) === "noopener noreferrer", await map.getAttribute("href"));
  check("ko: network", /AS15169 · Google/.test(await kv(p, ".login-geo", "network").innerText()), await kv(p, ".login-geo", "network").innerText());
  const attribution = p.locator(".geo-attribution a");
  check("ko: DB-IP attribution", (await attribution.getAttribute("href")) === "https://db-ip.com" && (await attribution.innerText()) === "IP Geolocation by DB-IP");
  check("ko: device parsed", (await kv(p, ".login-device", "device").innerText()).includes("Chrome"), await kv(p, ".login-device", "device").innerText());
  check("ko: accept-language", (await kv(p, ".login-device", "acceptLanguage").innerText()).startsWith("ko-KR"));
  check("ko: browser client hints", (await p.locator(".login-device h3").allInnerTexts()).includes("클라이언트 힌트 (브라우저)") &&
    (await kv(p, ".login-device", "brands").innerText()).length > 3);
  const hash = await kv(p, ".login-fingerprint", "hash").locator("code").innerText();
  check("ko: fingerprint hash", /^[0-9a-f]{64}$/.test(hash), hash);
  check("ko: hash copy button", (await kv(p, ".login-fingerprint", "hash").locator("button").count()) === 1);
  const again = await kv(p, ".login-fingerprint", "sameFingerprint").innerText();
  const count = Number(/로그인 ([\d,]+)회/.exec(again)?.[1].replace(/,/g, ""));
  check("ko: seen with this browser before", count >= 3 && again.includes("처음 본 날") && !again.includes("처음 보는 브라우저"), again);
  check("ko: same ip count", /로그인 [\d,]+회/.test(await kv(p, ".login-fingerprint", "sameIp").innerText()));
  for (const [group, title] of [["screen", "화면"], ["hardware", "하드웨어"], ["language", "언어/시간대"], ["webgl", "WebGL"], ["hashes", "캔버스/오디오 해시"], ["fonts", "글꼴"], ["features", "기능"]])
    check(`ko: signal group ${group}`, (await p.locator(`.fp-group[data-group="${group}"] h3`).innerText()).startsWith(title));
  check("ko: resolution", (await kv(p, ".fp-group", "resolution").innerText()) === `${client.screen.width.toLocaleString()} × ${client.screen.height.toLocaleString()}`,
    await kv(p, ".fp-group", "resolution").innerText());
  check("ko: time zone signal", (await kv(p, '.fp-group[data-group="language"]', "timeZone").innerText()) === client.timeZone);
  check("ko: canvas hash", (await kv(p, ".fp-group", "canvas").innerText()) === (client.canvas ?? "—"));
  check("ko: webdriver flag", ["예", "아니요"].includes(await kv(p, ".fp-group", "webdriver").innerText()));
  check("ko: raw JSON folded", (await p.locator(".raw-json").count()) === 1 && !(await p.locator(".raw-json pre").isVisible()));
  check("ko: no other-accounts section on my page", (await p.locator(".login-others").count()) === 0);
  await shot(p, "me-login-detail-ko");

  // ---- details: private address, nothing collected, not found ---------------------------------
  await p.goto(`${WEB}/me/logins/${privateNet.id}`);
  await loaded(p);
  check("ko: private network", (await kv(p, ".login-geo", "place").innerText()) === "사설 네트워크");
  check("ko: no attribution for a private address", (await p.locator(".geo-attribution").count()) === 0);
  check("ko: private sign-in has signals", (await p.locator(".fp-group").count()) >= 7);
  await p.goto(`${WEB}/me/logins/${bare.id}`);
  await loaded(p);
  check("ko: nothing collected", (await kv(p, ".login-fingerprint", "hash").innerText()) === "기록 없음" && (await p.locator(".fp-group").count()) === 0);
  await p.goto(`${WEB}/me/logins/999999999`);
  await loaded(p);
  check("ko: not found", (await p.locator(".login-missing").innerText()) === "로그인 기록을 찾을 수 없습니다.");
  check("ko: tabs on the not-found page", (await p.locator(".page-tabs a.active:visible").innerText()) === "로그인 기록");

  // ---- a browser seen for the first time -------------------------------------------------------
  const fresh = { ...client, e2eNonce: Date.now().toString(36) };
  check("sign in with a new fingerprint", await signIn(p, USER, PASSWORD, "8.8.4.4", fresh));
  const newest = (await (await p.request.get(`${WEB}/api/me/logins?pageSize=1`)).json()).items[0];
  await p.goto(`${WEB}/me/logins/${newest.id}`);
  await loaded(p);
  const firstSeen = await kv(p, ".login-fingerprint", "sameFingerprint").innerText();
  check("ko: new browser badge", firstSeen.includes("처음 보는 브라우저") && firstSeen.includes("로그인 1회"), firstSeen);
  check("ko: unknown signal listed", (await p.locator('.fp-group[data-group="other"] tr[data-key="e2eNonce"] td').innerText()) === fresh.e2eNonce);

  // ---- admin: another account on the same browser --------------------------------------------
  const tmpName = `e2elog${Date.now().toString(36)}`;
  const tmpPassword = "throwaway pass 1";
  const reg = await fetch(`${API}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bytelog-Request": "1", "X-Forwarded-For": "198.51.100.23" },
    body: JSON.stringify({ username: tmpName, password: tmpPassword, email: `${tmpName}@example.com` }),
  });
  check("throwaway user registered", reg.ok, String(reg.status));
  const tmpCtx = await browser.newContext();
  const tp = await tmpCtx.newPage();
  check("throwaway signs in with the same browser", await signIn(tp, tmpName, tmpPassword, "198.51.100.23", client));
  await tmpCtx.close();
  check("owner signs in again", await signIn(p, USER, PASSWORD, "8.8.8.8", client));
  const latest = (await (await p.request.get(`${WEB}/api/me/logins?pageSize=1`)).json()).items[0];

  await p.goto(`${WEB}/admin/users/${USER}/logins`);
  await loaded(p);
  const adminRow = p.locator(".user-logins tbody tr").first();
  check("admin: row links to its details", (await adminRow.locator("td a").first().getAttribute("href")) === `/admin/users/${USER}/logins/${latest.id}`);
  check("admin: row shows flag and city", (await adminRow.innerText()).includes("🇺🇸 Mountain View"), await adminRow.innerText());
  await adminRow.locator("td").nth(1).click();
  await p.waitForURL(`**/admin/users/${USER}/logins/${latest.id}`);
  await loaded(p);
  check("admin: title", (await p.title()).startsWith(`${USER} · 로그인 상세`), await p.title());
  check("admin: logins tab active", (await p.locator(".user-detail .page-tabs a.active:visible").innerText()) === "로그인 기록");
  check("admin: back link", (await p.locator(".login-back a").getAttribute("href")) === `/admin/users/${USER}/logins`);
  check("admin: geo", (await kv(p, ".login-geo", "city").innerText()) === "Mountain View" && (await p.locator(".geo-attribution a").count()) === 1);
  check("admin: no this-device mark", !(await kv(p, ".login-summary", "session").innerText()).includes("현재 기기"));
  const other = p.locator(`.login-others a[href="/admin/users/${tmpName}"]`);
  check("admin: other account on the same browser", (await other.count()) === 1 && (await other.innerText()) === `@${tmpName}`);
  await shot(p, "admin-login-detail-ko");
  await other.click();
  await p.waitForURL(`**/admin/users/${tmpName}`);
  await p.goto(`${WEB}/admin/users/${tmpName}/logins`);
  await loaded(p);
  await p.locator(".user-logins tbody tr td a").first().click();
  await p.waitForURL(`**/admin/users/${tmpName}/logins/*`);
  await loaded(p);
  check("admin: the other way round lists the owner", (await p.locator(`.login-others a[href="/admin/users/${USER}"]`).count()) === 1);
  check("admin: reserved address has no place", (await kv(p, ".login-geo", "ip").innerText()) === "198.51.100.23");

  // ---- English ---------------------------------------------------------------------------------
  const en = await browser.newContext({ locale: "en-US", viewport: { width: 1280, height: 900 } });
  await en.addCookies((await ko.cookies()).filter((c) => c.name !== "bytelog-lang"));
  const e = await en.newPage();
  watch(e);
  await e.goto(`${WEB}/me/logins`);
  await loaded(e);
  check("en: page in English", (await e.getAttribute("html", "lang")) === "en");
  check("en: place column", (await e.locator(".login-history thead").innerText()).includes("Location"));
  check("en: list has no Korean UI", (await hangul(e)).length === 0, (await hangul(e)).join(" | "));
  await e.goto(`${WEB}/me/logins/${latest.id}`);
  await loaded(e);
  check("en: title", (await e.title()).startsWith("Sign-in details"), await e.title());
  check("en: country name in English", (await kv(e, ".login-geo", "country").innerText()).includes("United States"));
  check("en: seen line", /\d+ sign-ins · first seen/.test(await kv(e, ".login-fingerprint", "sameFingerprint").innerText()));
  check("en: details have no Korean UI", (await hangul(e)).length === 0, (await hangul(e)).join(" | "));
  await shot(e, "me-login-detail-en");
  await e.goto(`${WEB}/me/logins/${privateNet.id}`);
  await loaded(e);
  check("en: private network", (await kv(e, ".login-geo", "place").innerText()) === "Private network");
  await e.goto(`${WEB}/admin/users/${USER}/logins/${latest.id}`);
  await loaded(e);
  check("en: admin other accounts", (await e.locator(".login-others h2").innerText()) === "Other accounts on this browser");
  check("en: admin details have no Korean UI", (await hangul(e)).length === 0, (await hangul(e)).join(" | "));
  await shot(e, "admin-login-detail-en");
  await e.goto(`${WEB}/me/logins/999999999`);
  await loaded(e);
  check("en: not found", (await e.locator(".login-missing").innerText()) === "Sign-in not found.");

  check("no console errors", consoleErrors.length === 0, consoleErrors.join(" | "));
} catch (err) {
  console.log(`FAIL unexpected error: ${err?.stack ?? err}`);
  fails++;
} finally {
  await browser.close();
}

console.log(fails === 0 ? "ALL PASSED" : `${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
