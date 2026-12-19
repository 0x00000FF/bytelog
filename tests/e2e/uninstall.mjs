// Removing the install, in the browser, on the install-test server (scripts/install-test.sh: web :3100,
// API :5100, database bytelog_install), never the development one. It resets that server, installs
// it, turns on two-step verification, goes through the removal dialog (what goes, the site name, the
// password, a code) and checks the setup wizard comes back. The server is left not installed.
// Usage: node uninstall.mjs [screenshot dir]
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const WEB = process.env.BYTELOG_INSTALL_TEST_WEB ?? "http://localhost:3100";
const SHOTS = process.argv[2];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
if (WEB.endsWith(":3000")) throw new Error("not on the development server");

let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};
const shot = (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = { "X-Bytelog-Request": "1", "Content-Type": "application/json" };
const SITE = "지울 블로그";
const ADMIN = { username: "owner", password: "correct horse battery" };

/** RFC 6238 code for a base32 secret, `offset` steps from now. */
function totp(secret, offset = 0) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secret.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, "0");
}

const script = (cmd) => execFileSync(join(REPO, "scripts/install-test.sh"), [cmd], { encoding: "utf8" });
const tokenNow = () => script("token").match(/[0-9A-Z]{4}(-[0-9A-Z]{4}){5}/)?.[0];

// ---- a fresh install ---------------------------------------------------------------------------------
script("reset");
for (let i = 0; i < 120 && (await fetch(`${WEB}/api/setup/status`).catch(() => null))?.status !== 200; i++) await sleep(500);
const firstToken = tokenNow();
check("the install-test server starts not installed", !!firstToken);
let r = await fetch(`${WEB}/api/setup/install`, {
  method: "POST", headers: { ...H, "X-Bytelog-Setup-Token": firstToken },
  body: JSON.stringify({
    licenseAccepted: true, siteName: SITE,
    database: { host: "localhost", port: 5432, database: "bytelog_install", username: "bytelog", password: "bytelog", sslMode: "disable" },
    admin: { username: ADMIN.username, email: "owner@example.com", password: ADMIN.password },
  }),
});
check("installed", r.ok, await r.text());
for (let i = 0; i < 60 && (await fetch(`${WEB}/api/auth/state`).catch(() => null))?.status !== 200; i++) await sleep(500);

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const page = await (await browser.newContext({ viewport: { width: 1100, height: 1100 }, locale: "ko-KR" })).newPage();
await page.goto(`${WEB}/login`);
await page.fill('.auth-form input[name="username"]', ADMIN.username);
await page.fill('.auth-form input[type="password"]', ADMIN.password);
await Promise.all([page.waitForURL((u) => !u.pathname.startsWith("/login")), page.click(".auth-form button[type=submit]")]);
await page.evaluate(async () => {
  const h = { "X-Bytelog-Request": "1", "Content-Type": "application/json" };
  await fetch("/api/entries", { method: "POST", headers: h, body: JSON.stringify({ title: "곧 사라질 글", body: "본문" }) });
});

// ---- without two-step verification: not available -------------------------------------------------------
await page.goto(`${WEB}/admin/storage`);
await page.waitForSelector(".uninstall");
check("without two-step verification there is no button, only the state", await page.isVisible(".uninstall-locked")
  && (await page.locator(".uninstall button.danger").count()) === 0 && (await page.locator(".uninstall-locked").innerText()).includes("2단계 인증"));
await page.locator(".uninstall").scrollIntoViewIfNeeded();
await shot(page, "uninstall-1-locked");

const secret = await page.evaluate(async (pw) => {
  const h = { "X-Bytelog-Request": "1", "Content-Type": "application/json" };
  const s = await (await fetch("/api/me/2fa/setup", { method: "POST", headers: h, body: JSON.stringify({ password: pw }) })).json();
  return s.secret;
}, ADMIN.password);
const enabled = await page.evaluate(async (code) => {
  const h = { "X-Bytelog-Request": "1", "Content-Type": "application/json" };
  return (await fetch("/api/me/2fa/enable", { method: "POST", headers: h, body: JSON.stringify({ code }) })).ok;
}, totp(secret));
check("two-step verification turned on", enabled);

// ---- the dialog ----------------------------------------------------------------------------------------
await page.reload();
await page.waitForSelector(".uninstall button.danger");
await page.click(".uninstall button.danger");
await page.waitForSelector("dialog.uninstall-dialog[open]");
const what = await page.locator(".uninstall-list").innerText();
check("1. what goes: posts, users, files, the database, the secret key", what.includes("글 1개") && what.includes("사용자 1명")
  && what.includes("업로드 파일 0개") && what.includes("데이터베이스") && what.includes("비밀 키"), what);
check("1. a backup first is offered right there", await page.isVisible("dialog.uninstall-dialog .uninstall-backup"));
check("1. it says it can't be undone", (await page.locator("dialog.uninstall-dialog .password-prompt-what").innerText()).includes("되돌릴 수 없습니다"));
await shot(page, "uninstall-2-what");
await page.click("dialog.uninstall-dialog button[type=submit]");
await page.fill('dialog input[name="site-name"]', "다른 블로그");
await page.click("dialog.uninstall-dialog button[type=submit]");
check("2. the site name must be typed exactly", (await page.locator("dialog .password-prompt-error").innerText()).includes("사이트 이름"));
await page.fill('dialog input[name="site-name"]', SITE);
await shot(page, "uninstall-3-name");
await page.click("dialog.uninstall-dialog button[type=submit]");
await page.fill('dialog input[name="current-password"]', "wrong password");
await page.click("dialog.uninstall-dialog button[type=submit]");
await page.fill('dialog input[name="code"]', totp(secret, 1));
await page.click("dialog.uninstall-dialog button[type=submit]");
await page.waitForSelector('dialog input[name="current-password"]');
check("3. a wrong password brings the password step back", (await page.locator("dialog .password-prompt-error").innerText()).includes("비밀번호"));
await page.fill('dialog input[name="current-password"]', ADMIN.password);
await page.click("dialog.uninstall-dialog button[type=submit]");
await page.fill('dialog input[name="code"]', "000000");
await page.click("dialog.uninstall-dialog button[type=submit]");
await page.waitForFunction(() => document.querySelector("dialog .password-prompt-error")?.textContent?.includes("인증 코드"));
check("4. a wrong code is refused", true);
await page.fill('dialog input[name="code"]', totp(secret, 1));
await shot(page, "uninstall-4-code");
await page.click("dialog.uninstall-dialog button[type=submit]");
await page.waitForSelector("dialog .uninstall-final");
await shot(page, "uninstall-5-confirm");
check("5. the last step is the red button", await page.isVisible("dialog.uninstall-dialog button.danger[type=submit]"));
await Promise.all([page.waitForURL((u) => u.pathname === "/setup", { timeout: 120000 }), page.click("dialog.uninstall-dialog button.danger[type=submit]")]);
await page.waitForSelector('input[name="setup-token"]');
// The old site's name is dropped from the page cache as the wizard opens.
const renamed = await page.waitForFunction(() => document.querySelector(".brand")?.textContent?.trim() === "bytelog", null, { timeout: 15000 })
  .then(() => true, () => false);
await shot(page, "uninstall-6-setup");
check("the setup wizard is back, nothing of the old site shown", await page.isVisible(".setup-steps") && renamed);

const newToken = tokenNow();
check("a new setup token is in the server log", newToken && newToken !== firstToken, `${firstToken} → ${newToken}`);
check("every page leads to the wizard again", (await page.goto(`${WEB}/admin/storage`)) && new URL(page.url()).pathname === "/setup");
check("the old sign-in is gone", (await page.evaluate(async () => (await fetch("/api/auth/state")).status)) === 404);

await browser.close();
console.log(`\n${fails === 0 ? "ALL PASSED" : `${fails} FAILED`}`);
process.exit(fails ? 1 : 0);
