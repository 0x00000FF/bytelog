// Language packs: a new pack (fr) made and filled in the admin, switched on, chosen from the
// language menu and by Accept-Language, its missing texts coming from its base pack; a built-in
// text changed and reverted; a wrong placeholder refused (editor and API); export and import; the
// pack switched off (/fr/… is then a missing page); a right-to-left pack (ar). Everything made here
// is removed at the end. The LLM fill is never pressed (it would call the admin's real provider).
// Usage: node langpacks.mjs [screenshot dir]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const shot = (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true, caret: "initial" });
/** Polls `fn` until it gives something truthy (the proxy keeps the pack list for a few seconds). */
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v || Date.now() > end) return v;
    await sleep(500);
  }
}

// ---- API -----------------------------------------------------------------------------------

const H = { "Content-Type": "application/json", "X-Bytelog-Request": "1" };
const authCookie = (res) => res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("bytelog.auth="));
async function login() {
  for (let i = 0; ; i++) {
    const res = await fetch(`${WEB}/api/auth/login`, { method: "POST", headers: H, body: JSON.stringify({ username: USER, password: PASSWORD }) });
    const body = await res.json().catch(() => ({}));
    if (res.ok && !body.twoFactorRequired) return authCookie(res);
    if (i >= 36) throw new Error(`login failed: ${res.status} ${JSON.stringify(body)}`);
    await sleep(5000);
  }
}
const cookie = await login();
const call = async (path, init = {}) => {
  const res = await fetch(`${WEB}${path}`, { ...init, headers: { ...H, cookie, ...init.headers } });
  const text = res.status === 204 ? "" : await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, body, text };
};
/** The header's text once its links (streamed after the frame) are in. */
async function headerText(page) {
  await page.waitForSelector("header .nav .nav-link", { timeout: 15000 }).catch(() => {});
  return page.locator("header").innerText();
}
const status = async (path, headers = {}) => (await fetch(`${WEB}${path}`, { redirect: "manual", headers })).status;

// Leftovers of an earlier run that stopped half way.
for (const code of ["fr", "ar"]) await call(`/api/admin/langpacks/${code}`, { method: "DELETE" });
const koBefore = (await call("/api/admin/langpacks/ko")).body;
check("api: built-in packs listed", (await call("/api/admin/langpacks")).body?.packs?.filter((p) => p.builtin).length === 3);

// ---- browser ---------------------------------------------------------------------------------

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const consoleErrors = [];
const watch = (p) => {
  // 400 and 404 are on purpose: the refused save, the switched-off pack's address.
  p.on("console", (m) => m.type() === "error" && !/status of 40[04]/.test(m.text()) && consoleErrors.push(m.text()));
  p.on("pageerror", (e) => consoleErrors.push(String(e)));
};
const [cookieName, cookieValue] = [cookie.slice(0, cookie.indexOf("=")), cookie.slice(cookie.indexOf("=") + 1)];
/** A browser context: `lang` as the language cookie (none: Accept-Language decides), signed in or not. */
async function context({ lang, signedIn = false, locale = "ko-KR", width = 1200 } = {}) {
  const ctx = await browser.newContext({ locale, viewport: { width, height: 900 }, acceptDownloads: true });
  const cookies = [];
  if (lang) cookies.push({ name: "bytelog-lang", value: lang, domain: "localhost", path: "/", sameSite: "Lax" });
  if (signedIn) cookies.push({ name: cookieName, value: cookieValue, domain: "localhost", path: "/", httpOnly: true, sameSite: "Strict" });
  if (cookies.length) await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  watch(page);
  return { ctx, page };
}

const admin = await context({ lang: "ko", signedIn: true });
const ap = admin.page;
const row = (key) => ap.locator(`li.langpack-row[data-key="${key}"]`);
async function openGroup(ns) {
  const head = ap.locator(`section[data-ns="${ns}"] .langpack-group-head`);
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
}
async function setText(key, value) {
  await openGroup(key.split(".")[0]);
  await row(key).locator("textarea").fill(value);
}
async function save() {
  await ap.click('.langpack-actions button[type="submit"]');
  await ap.waitForSelector(".langpack-editor .note, .langpack-editor > .error", { timeout: 15000 });
}

// The list, and a new pack.
await ap.goto(`${WEB}/admin/langpacks`);
await ap.waitForSelector(".langpack-table tbody tr[data-code='ko']");
check("admin: list shows the built-in packs", await ap.locator(".langpack-table tbody tr").count() === 3);
check("admin: tab in the sidebar", await ap.locator('.admin-nav a[href="/admin/langpacks"]').count() === 1);
await shot(ap, "langpacks-list");

await ap.fill('.langpack-new input[name="code"]', "FR");
await ap.fill('.langpack-new input[name="name"]', "Français");
await ap.click(".langpack-new .select-trigger");
await ap.click('.langpack-new [role=option][lang="en"]');
await ap.click('.langpack-new button[type="submit"]');
await ap.waitForURL(/\/admin\/langpacks\/fr$/, { timeout: 15000 });
await ap.waitForSelector(".langpack-editor h1");
check("create: code normalized, editor opens", (await ap.locator(".langpack-editor h1").innerText()).includes("Français"));
check("create: starts empty", (await ap.locator(".langpack-percent").innerText()).trim().startsWith("0"));

// A few texts, switched on.
await setText("common.save", "Enregistrer");
await setText("common.cancel", "Annuler");
await setText("nav.login", "Connexion");
await setText("nav.write", "Écrire");
check("editor: status follows the text", await row("nav.login").getAttribute("data-status") === "overridden");
// A placeholder the reference doesn't have: marked at once, and the save is refused.
await setText("errors.entry.title_too_long", "Le titre est trop long.");
check("placeholders: row marked", await row("errors.entry.title_too_long").evaluate((el) => el.classList.contains("invalid")));
let puts = 0;
ap.on("request", (r) => { if (r.method() === "PUT" && r.url().includes("/api/admin/langpacks/")) puts++; });
await ap.click('.langpack-actions button[type="submit"]');
await ap.waitForSelector(".langpack-editor > .error");
check("placeholders: save refused in the editor", puts === 0);
await shot(ap, "langpacks-placeholder");
const refused = await call("/api/admin/langpacks/fr", { method: "PUT", body: JSON.stringify({ messages: { errors: { "entry.title_too_long": "Trop long" } } }) });
check("placeholders: API refuses too", refused.status === 400 && refused.body?.issues?.[0]?.code === "placeholders"
  && refused.body.issues[0].key.join("|") === "errors|entry.title_too_long", refused.text);
await setText("errors.entry.title_too_long", "Le titre doit faire au plus {0} caractères.");
await ap.check('.langpack-meta input[name="enabled"]');
await save();
check("editor: saved", await ap.locator(".langpack-editor .note").count() === 1, await ap.locator(".langpack-editor > .error").innerText().catch(() => ""));
const fr = (await call("/api/admin/langpacks/fr")).body;
check("api: texts stored", fr?.messages?.common?.save === "Enregistrer" && fr.messages.nav.login === "Connexion" && fr.pack.enabled, JSON.stringify(fr?.pack));
await shot(ap, "langpacks-editor");

// Chosen from the language menu.
const menu = await context({ lang: "ko" });
await menu.page.goto(`${WEB}/`);
await menu.page.click(".language-menu .select-trigger");
check("menu: the new pack is offered", await menu.page.locator('.language-menu [role=option][lang="fr"]').count() === 1);
await Promise.all([menu.page.waitForEvent("load"), menu.page.click('.language-menu [role=option][lang="fr"]')]);
await menu.page.waitForSelector('html[lang="fr"]', { timeout: 15000 }).catch(() => {});
check("menu: page in French", await menu.page.getAttribute("html", "lang") === "fr");
await menu.ctx.close();

// Chosen by Accept-Language, with the base pack (English) for what it lacks.
const fresh = await context({ locale: "fr-FR" });
const fp = fresh.page;
const french = await until(async () => {
  await fp.goto(`${WEB}/`);
  return (await fp.getAttribute("html", "lang")) === "fr";
});
check("accept-language: French chosen", !!french);
const header = await headerText(fp);
check("accept-language: French texts", header.includes("Connexion"), header);
check("fallback: missing texts from the base pack", await fp.getAttribute('header input[type="search"]', "placeholder") === "Search");
const dates = await fp.locator(".entry-list .meta").allInnerTexts();
if (dates.length) check("Intl: dates in French", dates.some((d) => /(janv|févr|mars|avr|mai|juin|juil|août|sept|oct|nov|déc)/.test(d)), dates[0]);
await shot(fp, "langpacks-fr-home");
// An explicit /fr/… link sets the language and drops the prefix.
check("prefix: /fr/ link goes to the page without it", await status("/fr/search") === 307);
await fresh.ctx.close();

// A built-in text changed, then reverted.
await ap.goto(`${WEB}/admin/langpacks/ko`);
await ap.waitForSelector(".langpack-editor h1");
await setText("nav.login", "들어가기");
check("built-in: changed text marked", await row("nav.login").getAttribute("data-status") === "overridden");
await save();
const koSite = await context({ lang: "ko" });
await koSite.page.goto(`${WEB}/`);
check("built-in: the site shows the change", (await headerText(koSite.page)).includes("들어가기"));
await openGroup("nav");
await row("nav.login").locator('button[aria-label]').click();
check("built-in: revert shows the shipped text", await row("nav.login").locator("textarea").inputValue() === "로그인");
await save();
check("built-in: nothing stored after revert", Object.keys((await call("/api/admin/langpacks/ko")).body?.messages ?? { x: 1 }).length === Object.keys(koBefore?.messages ?? {}).length);
await koSite.page.goto(`${WEB}/`);
check("built-in: the site shows the shipped text again", (await headerText(koSite.page)).includes("로그인"));
await koSite.ctx.close();

// Export, change the file, import it back.
await ap.goto(`${WEB}/admin/langpacks/fr`);
await ap.waitForSelector(".langpack-editor h1");
const [download] = await Promise.all([ap.waitForEvent("download"), ap.click(".langpack-actions button:has(svg[data-icon='download'])")]);
const file = JSON.parse(readFileSync(await download.path(), "utf8"));
check("export: file with the pack's texts", file.format === "bytelog-langpack" && file.code === "fr" && file.messages.common.save === "Enregistrer"
  && download.suggestedFilename() === "bytelog-langpack-fr.json", JSON.stringify(file).slice(0, 200));
file.messages.common.close = "Fermer";
file.messages.common.bogus = "?";
file.messages.nav.login = "Connexion {x}";
const path = join(tmpdir(), `bytelog-langpack-e2e-${process.pid}.json`);
writeFileSync(path, JSON.stringify(file));
await ap.setInputFiles('.langpack-actions input[type="file"]', path);
await ap.waitForSelector(".confirm-dialog[open] .langpack-import");
const report = await ap.locator(".confirm-dialog .langpack-import").innerText();
check("import: summary and problems shown before applying", /1/.test(report) && report.includes("common.bogus") && report.includes("nav.login"), report);
await shot(ap, "langpacks-import");
await ap.click('.confirm-dialog button[type="submit"]');
await ap.waitForSelector(".langpack-editor .note", { timeout: 15000 });
const afterImport = (await call("/api/admin/langpacks/fr")).body?.messages;
check("import: valid texts applied, wrong ones keep the pack's", afterImport?.common?.close === "Fermer" && afterImport.nav.login === "Connexion"
  && !("bogus" in afterImport.common), JSON.stringify(afterImport));
const bad = await call("/api/admin/langpacks/fr/import", { method: "POST", body: JSON.stringify({ content: "{not json", apply: false }) });
check("import: not a pack file", bad.status === 400 && bad.text.includes("langpack.import_format"), bad.text);

// A right-to-left pack.
await ap.goto(`${WEB}/admin/langpacks`);
await ap.waitForSelector(".langpack-table tbody tr[data-code='fr']");
await ap.fill('.langpack-new input[name="code"]', "ar");
await ap.fill('.langpack-new input[name="name"]', "العربية");
await ap.check('.langpack-new input[name="newEnabled"]');
await ap.click('.langpack-new button[type="submit"]');
await ap.waitForURL(/\/admin\/langpacks\/ar$/, { timeout: 15000 });
await ap.waitForSelector(".langpack-editor h1");
await setText("nav.login", "تسجيل الدخول");
await save();
for (const width of [1200, 360]) {
  const rtl = await context({ lang: "ar", width });
  const ok = await until(async () => {
    await rtl.page.goto(`${WEB}/`);
    return (await rtl.page.getAttribute("html", "dir")) === "rtl";
  });
  check(`rtl (${width}px): dir="rtl" on the page`, !!ok && await rtl.page.getAttribute("html", "lang") === "ar");
  // On a phone the links may sit in a menu: their text, shown or not.
  check(`rtl (${width}px): text in Arabic`, (await rtl.page.locator('header a[href="/login"]').first().textContent())?.trim() === "تسجيل الدخول");
  const overflow = await rtl.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`rtl (${width}px): nothing sticks out sideways`, overflow <= 1, String(overflow));
  await shot(rtl.page, `langpacks-ar-${width}`);
  await rtl.ctx.close();
}

// Switched off: gone from the menu, and /fr/… is an address like any other no page claims.
await ap.goto(`${WEB}/admin/langpacks`);
await ap.waitForSelector(".langpack-table tbody tr[data-code='fr']");
await ap.click(".langpack-table tbody tr[data-code='fr'] input[type=checkbox]");
await ap.waitForSelector(".langpack-table tbody tr[data-code='fr'] input[type=checkbox]:not(:checked):not(:disabled)");
await until(async () => (await call("/api/langpacks")).body?.packs?.every((p) => p.code !== "fr"));
const gone = await until(async () => (await status("/fr/search")) === 404 && (await status("/fr")) === 404);
check("off: /fr/… is 404", !!gone, String(await status("/fr/search")));
const off = await context({ lang: "fr" });
await off.page.goto(`${WEB}/`);
check("off: a cookie naming it falls back to the default", await off.page.getAttribute("html", "lang") === "ko");
await off.page.click(".language-menu .select-trigger");
check("off: not in the menu", await off.page.locator('.language-menu [role=option][lang="fr"]').count() === 0);
await off.ctx.close();

check("api: built-in packs can't be deleted", (await call("/api/admin/langpacks/ko", { method: "DELETE" })).status === 409);
check("api: admins only", (await fetch(`${WEB}/api/admin/langpacks`)).status === 401);

// ---- cleanup: in the admin, so the site's cached pack list goes with them -------------------
for (const code of ["fr", "ar"]) {
  await ap.click(`.langpack-table tbody tr[data-code='${code}'] button.danger`);
  await ap.click('.confirm-dialog[open] button[type="submit"]');
  await ap.waitForSelector(`.langpack-table tbody tr[data-code='${code}']`, { state: "detached", timeout: 15000 });
}
const packs = (await call("/api/admin/langpacks")).body?.packs ?? [];
check("cleanup: back to the built-in packs", packs.length === 3 && packs.every((p) => p.builtin && p.enabled), JSON.stringify(packs.map((p) => p.code)));
check("no console errors", consoleErrors.length === 0, consoleErrors.join(" | "));
await browser.close();
console.log(fails === 0 ? "\nALL PASSED" : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
