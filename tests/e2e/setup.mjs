// The setup wizard, end to end, on a server of its own (never the development one):
//   1. a new install through every step (wrong token, license, database check, admin), then /setup is a 404
//   2. the admin's storage page and two backups (the password dialog; encrypted and not)
//   3. a wizard left open while the site is installed elsewhere: its next step lands on the 404
//   4. a migration install: the encrypted backup uploaded, a wrong password, then the restored site
//
// It starts and resets the API itself (BYTELOG_API_DLL, port BYTELOG_SETUP_API_PORT, database
// bytelog_e2e_setup, storage in a temporary folder, Redis db 3) and needs a Next.js dev server on
// BYTELOG_WEB whose API_INTERNAL_URL points at that port, e.g. a copy of frontend/:
//   API_INTERNAL_URL=http://localhost:5094 npx next dev -p 3094
// Usage: node setup.mjs [screenshot dir]
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3094";
const PORT = Number(process.env.BYTELOG_SETUP_API_PORT ?? 5094);
const API = `http://localhost:${PORT}`;
const DLL = process.env.BYTELOG_API_DLL ?? join(REPO, "backend/Bytelog.Api/bin/Debug/net9.0/Bytelog.Api.dll");
const DB = "bytelog_e2e_setup";
const SHOTS = process.argv[2];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
if ([5080, 3000].includes(PORT) || WEB.endsWith(":3000")) throw new Error("not on the development server");

let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};
const shot = (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = { "X-Bytelog-Request": "1" };
const ADMIN = { username: "owner", password: "correct horse battery" };
const DB_INPUT = { host: "localhost", port: 5432, database: DB, username: "bytelog", password: "bytelog", sslMode: "disable" };

// ---- the API under test --------------------------------------------------------------------------

const WORK = mkdtempSync(join(tmpdir(), "bytelog-setup-e2e-"));
let api = null;
let log = "";

const psql = (sql, db = "postgres") => execFileSync("docker", ["compose", "-f", join(REPO, "compose.yaml"), "exec", "-T", "postgres",
  "psql", "-U", "bytelog", "-d", db, "-qAt", "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8" }).trim();

async function stopApi() {
  if (!api) return;
  const p = api;
  api = null;
  p.kill("SIGTERM");
  await new Promise((r) => (p.exitCode !== null ? r() : p.once("exit", r)));
}

/** A server with an empty database and empty storage, not installed; resolves to the setup token it printed. */
async function freshApi() {
  await stopApi();
  psql(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  psql(`CREATE DATABASE ${DB} OWNER bytelog`);
  const root = join(WORK, "api");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  copyFileSync(join(REPO, "backend/Bytelog.Api/appsettings.json"), join(root, "appsettings.json"));
  log = "";
  api = spawn("dotnet", [DLL, "--contentRoot", root], {
    cwd: root,
    env: { ...process.env, ASPNETCORE_ENVIRONMENT: "Development", ASPNETCORE_URLS: API,
      ConnectionStrings__Bytelog: "", ConnectionStrings__Redis: "localhost:6379,defaultDatabase=3" },
  });
  api.stdout.on("data", (d) => { log += d; });
  api.stderr.on("data", (d) => { log += d; });
  for (let i = 0; i < 120; i++) {
    const m = log.match(/[0-9A-Z]{4}(-[0-9A-Z]{4}){5}/);
    if (m) return m[0];
    await sleep(250);
  }
  throw new Error(`no setup token in the API log:\n${log}`);
}

async function siteUp() {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${API}/api/auth/state`)).ok) return true;
    } catch { /* restarting */ }
    await sleep(250);
  }
  return false;
}

// ---- the wizard ----------------------------------------------------------------------------------

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const newPage = async () => (await browser.newContext({ viewport: { width: 1100, height: 1000 }, locale: "ko-KR", acceptDownloads: true })).newPage();
const submit = (page) => page.click(".auth-form button[type=submit]");
const alertText = async (page) => (await page.waitForSelector(".auth-alert")).innerText();

/** Steps 1–3: token, mode, license, database (checked). */
async function throughDatabase(page, token, mode, { shots = false } = {}) {
  await page.goto(`${WEB}/setup`);
  await page.waitForLoadState("networkidle");
  await page.fill('input[name="setup-token"]', token);
  if (mode === "migrate") await page.click('.setup-mode:has(input[value="migrate"])');
  await submit(page);
  await page.waitForSelector(".setup-license");
  if (shots) await shot(page, "setup-2-license");
  await page.check('input[name="agree"]');
  await submit(page);
  await page.waitForSelector('input[name="db-name"]');
  await page.fill('input[name="db-name"]', DB);
  await page.fill('input[name="db-user"]', "bytelog");
  await page.fill('input[name="db-password"]', "bytelog");
  await page.click(".auth-form .select-trigger");
  await page.click('[role="option"]:has-text("사용 안 함")');
  await page.click(".setup-check button");
  await page.waitForSelector(".setup-ok");
  if (shots) await shot(page, "setup-3-database");
  await submit(page);
}

let token = await freshApi();
check("a server with no database prints a setup token", /[0-9A-Z]{4}(-[0-9A-Z]{4}){5}/.test(token));
const page = await newPage();

// 1. new install ---------------------------------------------------------------------------------
let res = await page.goto(`${WEB}/`);
check("the first visit goes to /setup", new URL(page.url()).pathname === "/setup", page.url());
await page.waitForLoadState("networkidle");
await shot(page, "setup-1-start");
check("the wizard asks for the token and the kind of install", await page.isVisible('input[name="setup-token"]')
  && (await page.locator(".setup-mode").count()) === 2 && (await page.locator(".setup-steps li").count()) === 5);
await page.fill('input[name="setup-token"]', "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF");
await submit(page);
check("a wrong token is refused", (await alertText(page)).includes("설치 토큰"));
await page.fill('input[name="setup-token"]', token.toLowerCase());
await submit(page);
await page.waitForSelector(".setup-license");
const license = await page.locator(".setup-license pre").innerText();
check("the license step shows the MIT License in full", license.startsWith("MIT License") && license.includes("WITHOUT WARRANTY OF ANY KIND")
  && license.trim() === readFileSync(join(REPO, "LICENSE"), "utf8").trim());
await shot(page, "setup-2-license");
await submit(page);
check("going on needs agreeing", (await alertText(page)).includes("라이선스"));
await page.check('input[name="agree"]');
await submit(page);
await page.waitForSelector('input[name="db-name"]');
await page.fill('input[name="db-name"]', DB);
await page.fill('input[name="db-user"]', "bytelog");
await page.fill('input[name="db-password"]', "not the password");
await page.click(".setup-check button");
check("a wrong database password is named", (await alertText(page)).includes("비밀번호가 맞지 않습니다"));
await page.fill('input[name="db-name"]', "bytelog_no_such_db");
await page.fill('input[name="db-password"]', "bytelog");
await page.click(".setup-check button");
check("a missing database is named", (await alertText(page)).includes("데이터베이스가 없습니다"));
psql(`DROP DATABASE IF EXISTS ${DB}_other WITH (FORCE)`);
psql(`CREATE DATABASE ${DB}_other OWNER bytelog`);
psql("CREATE TABLE someone_elses (id int)", `${DB}_other`);
await page.fill('input[name="db-name"]', `${DB}_other`);
await page.click(".auth-form .select-trigger");
await page.click('[role="option"]:has-text("사용 안 함")');
await page.click(".setup-check button");
check("a database that is not empty is refused", (await alertText(page)).includes("비어 있는 데이터베이스가 아닙니다"));
psql(`DROP DATABASE IF EXISTS ${DB}_other WITH (FORCE)`);
await page.fill('input[name="db-name"]', DB);
await page.click(".setup-check button");
await page.waitForSelector(".setup-ok");
check("an empty database checks out", (await page.locator(".setup-ok").innerText()).includes("PostgreSQL"));
await shot(page, "setup-3-database");
await submit(page);
await page.waitForSelector('input[name="site-name"]');
await page.fill('input[name="site-name"]', "설치한 블로그");
await page.fill('input[name="username"]', ADMIN.username);
await page.fill('input[name="display-name"]', "주인장");
await page.fill('input[name="email"]', "owner@example.com");
await page.fill('input[name="password"]', ADMIN.password);
await page.fill('input[name="password-again"]', ADMIN.password + "!");
await submit(page);
check("the admin password is typed twice", (await alertText(page)).includes("서로 다릅니다"));
await page.fill('input[name="password-again"]', ADMIN.password);
await shot(page, "setup-4-admin");
await submit(page);
await page.waitForSelector(".setup-done-links", { timeout: 60000 });
await shot(page, "setup-5-done");
check("done: installed, the site's name shown", (await page.locator(".setup-done").innerText()).includes("설치한 블로그"));
check("the setup token is spent: the site runs in its place", (await fetch(`${API}/api/setup/status`)).status === 404
  && (await fetch(`${API}/api/setup/check`, { method: "POST", headers: { ...H, "X-Bytelog-Setup-Token": token } })).status === 404);
// "To the site" loads the page anew: the header drawn around the wizard (no site yet, nobody signed
// in) is gone, and the new name shows at once (the stand-in cached before installing is dropped).
await page.click(".setup-done-links a:has-text('사이트')");
await page.waitForURL((u) => u.pathname === "/");
await page.waitForLoadState("networkidle");
check("done → the site: the new site's name in the header, at once", (await page.locator("header .brand").innerText()).includes("설치한 블로그"));
check("done → the site: signed in as the new admin", (await page.locator("header .profile-menu").count()) > 0);
await page.click("header a.brand");
await page.waitForLoadState("networkidle");
check("and still signed in on the next page", (await page.locator("header .profile-menu").count()) > 0);

res = await page.goto(`${WEB}/setup`);
const missing = await (await newPage()).goto(`${WEB}/no-such-page-${Date.now()}`);
check("installed: /setup is a 404 like any missing page", res.status() === 404 && res.status() === missing.status()
  && (await page.locator("h1").first().innerText()) === "찾을 수 없습니다", res.status());
await shot(page, "setup-6-after-404");
res = await page.goto(`${WEB}/setup/anything`);
check("installed: everything under /setup is a 404", res.status() === 404);

// 2. storage and backups ---------------------------------------------------------------------------
await page.goto(`${WEB}/admin/storage`);
await page.waitForSelector(".storage-bar");
check("signed in by the wizard, the admin sees the storage page with the site's name",
  (await page.locator(".brand").innerText()).includes("설치한 블로그") && (await page.locator(".storage-legend").innerText()).includes("남은 공간"));
const post = await page.evaluate(async () => {
  const H = { "X-Bytelog-Request": "1", "Content-Type": "application/json" };
  const r = await fetch("/api/entries", { method: "POST", headers: H, body: JSON.stringify({ title: "옮겨 갈 글", body: "이 글은 백업으로 옮겨진다" }) });
  return (await r.json()).id;
});
await page.reload();
await page.waitForSelector(".backup-form");
await shot(page, "storage-1");

async function makeBackup(encrypt, password) {
  const box = page.locator('input[name="encrypt"]');
  if ((await box.isChecked()) !== encrypt) await box.click();
  const label = await page.locator(".backup-passwords .setting-field span").first().innerText();
  await page.fill('input[name="backup-password"]', password);
  await page.fill('input[name="backup-password-again"]', password);
  await page.click(".backup-form button[type=submit]");
  await page.waitForSelector("dialog.password-prompt[open]");
  const what = await page.locator(".password-prompt-what").innerText();
  if (encrypt) await shot(page, "storage-2-backup-dialog");
  await page.fill("dialog.password-prompt input", "wrong password");
  await page.click("dialog.password-prompt button[type=submit]");
  const wrong = await (await page.waitForSelector(".password-prompt-error")).innerText();
  await page.fill("dialog.password-prompt input", ADMIN.password);
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("dialog.password-prompt button[type=submit]")]);
  const path = join(WORK, `backup-${encrypt ? "encrypted" : "plain"}.bytelog-backup`);
  await download.saveAs(path);
  await page.waitForFunction(() => document.querySelector(".backup-progress-bar")?.getAttribute("aria-valuenow") === "100", null, { timeout: 30000 });
  return { label, what, wrong, path, name: download.suggestedFilename(), bytes: readFileSync(path) };
}

const enc = await makeBackup(true, "backup-password-1");
check("backup: the dialog says what it does and asks the admin's password again", enc.what.includes("비밀 키") && enc.wrong.includes("비밀번호"));
check("backup: encrypted by default, under the backup password", enc.label === "백업 비밀번호" && enc.bytes[9] === 1
  && enc.bytes.subarray(0, 8).toString() === "BYTELOGB" && enc.name.endsWith(".bytelog-backup"));
await shot(page, "storage-3-backup-done");
const plain = await makeBackup(false, "verify-password-1");
check("backup: without encryption the password only verifies it", plain.label === "검증 비밀번호" && plain.bytes[9] === 0
  && plain.bytes.includes(Buffer.from("이 글은 백업으로 옮겨진다")) && !enc.bytes.includes(Buffer.from("이 글은 백업으로 옮겨진다")));
await page.reload();
await page.waitForSelector(".admin-events li");
check("backup: both are in the record", (await page.locator(".admin-events li").allInnerTexts()).filter((t) => t.startsWith("백업")).length === 2);
await shot(page, "storage-4-history");

// 3. installed elsewhere while the wizard is open --------------------------------------------------
token = await freshApi();
const other = await newPage();
await throughDatabase(other, token, "fresh");
await other.waitForSelector('input[name="site-name"]');
const elsewhere = await fetch(`${API}/api/setup/install`, {
  method: "POST", headers: { ...H, "Content-Type": "application/json", "X-Bytelog-Setup-Token": token },
  body: JSON.stringify({ licenseAccepted: true, database: DB_INPUT, siteName: "다른 곳", admin: { username: "elsewhere", email: "e@example.com", password: "elsewhere-pass" } }),
});
check("meanwhile the site is installed elsewhere", elsewhere.ok);
await siteUp();
await other.fill('input[name="site-name"]', "늦은 설치");
await other.fill('input[name="username"]', "late");
await other.fill('input[name="email"]', "late@example.com");
await other.fill('input[name="password"]', "late-password");
await other.fill('input[name="password-again"]', "late-password");
await Promise.all([other.waitForEvent("load"), submit(other)]);
await other.waitForLoadState("networkidle");
check("the open wizard's next submit lands on the 404", (await other.locator("h1").first().innerText()) === "찾을 수 없습니다"
  && new URL(other.url()).pathname === "/setup", other.url());
await shot(other, "setup-7-installed-elsewhere");
check("and nothing it sent changed the site", (await (await fetch(`${API}/api/site`)).json()).name === "다른 곳");

// 4. migration install -----------------------------------------------------------------------------
token = await freshApi();
const mig = await newPage();
await throughDatabase(mig, token, "migrate");
await mig.waitForSelector('input[name="backup"]', { state: "attached" });
await mig.setInputFiles('input[name="backup"]', plain.path);
check("migration: a backup in the clear asks for the verification password",
  (await mig.locator(".auth-label", { hasText: "검증 비밀번호" }).count()) === 1);
await mig.setInputFiles('input[name="backup"]', enc.path);
await mig.waitForSelector('input[name="backup-password"]');
check("migration: an encrypted backup asks for the backup password", (await mig.locator(".auth-label", { hasText: /^백업 비밀번호$/ }).count()) === 1);
await mig.fill('input[name="backup-password"]', "not it");
await submit(mig);
check("migration: a wrong password is refused like a changed file", (await alertText(mig)).includes("비밀번호가 틀렸거나 파일이 바뀌었습니다"));
check("migration: until then the database is untouched", psql("SELECT count(*) FROM pg_tables WHERE schemaname = 'public'", DB) === "0");
await mig.fill('input[name="backup-password"]', "backup-password-1");
await shot(mig, "migrate-1-backup");
await submit(mig);
await mig.waitForSelector(".setup-done-links", { timeout: 120000 });
await shot(mig, "migrate-2-done");
check("migration: restored, with its admins named", (await mig.locator(".setup-done").innerText()).includes("설치한 블로그")
  && (await mig.locator(".setup-done").innerText()).includes("owner"));
await mig.click(".setup-done-links a:has-text('로그인')");
await mig.waitForURL((u) => u.pathname === "/login");
await mig.waitForLoadState("networkidle"); // a whole page load: let it hydrate before typing
await mig.waitForSelector('input[name="username"]');
await mig.fill('input[name="username"]', ADMIN.username);
await mig.fill('input[name="password"]', ADMIN.password);
await Promise.all([mig.waitForURL(/\/admin/), mig.click(".auth-form button[type=submit]")]);
check("migration: the restored admin signs in", new URL(mig.url()).pathname.startsWith("/admin"));
await mig.goto(`${WEB}/e/${post}`);
const found = await mig.waitForSelector("text=이 글은 백업으로 옮겨진다", { timeout: 20000 }).then(() => true, () => false);
await shot(mig, "migrate-3-post");
check("migration: the post came along", found, mig.url());
await mig.goto(`${WEB}/admin/storage`);
await mig.waitForSelector(".admin-events li");
check("migration: the restore is in the record", (await mig.locator(".admin-events li").first().innerText()).startsWith("복원"));
res = await mig.goto(`${WEB}/setup`);
check("migration: afterwards /setup is a 404", res.status() === 404);

await browser.close();
await stopApi();
psql(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
rmSync(WORK, { recursive: true, force: true });
console.log(`\n${fails === 0 ? "ALL PASSED" : `${fails} FAILED`}`);
process.exit(fails ? 1 : 0);
