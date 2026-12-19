// Language packs: the UI in English and Japanese, how the language is picked, and API errors in
// each language. Run after e2e.mjs (it needs posts to exist). Content (posts, names, tags) is
// shown as written, so those parts are left out of the "no Korean in the UI" checks.
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};

/** Korean text in the page's UI: text nodes, placeholders and labels, outside user content. */
const uiHangul = (page) => page.evaluate(() => {
  const content = [
    ".brand", ".sticky-post-bar", ".body-text", ".doc", ".excerpt", ".entry-title", ".author", ".nav-me", ".tag", ".tags", ".category-link", ".snippet", ".ancestor",
    "option[lang]", ".lang-switch [lang]", 'a[href^="/e/"]', 'a[href^="/category/"]', 'a[href^="/u/"]', 'a[href*="tag="]', ".side-section li",
    ".citation", ".profile-bio", ".admin-table td", ".cat-row", ".viz-table td", ".rank-list", "script", "style", "title",
  ].join(",");
  const found = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest(content) || el.closest("[hidden]") || !el.checkVisibility()) continue;
    if (/[가-힣]/.test(n.textContent)) found.push(n.textContent.trim());
  }
  for (const el of document.body.querySelectorAll("[placeholder], [aria-label], [title]")) {
    if (el.closest(content) || !el.checkVisibility()) continue;
    for (const a of ["placeholder", "aria-label", "title"]) {
      const v = el.getAttribute(a);
      if (v && /[가-힣]/.test(v)) found.push(`${a}=${v}`);
    }
  }
  return [...new Set(found)];
});

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const consoleErrors = [];
const watch = (p) => {
  // 400/401 come from the wrong password and the invalid post this test sends on purpose.
  p.on("console", (m) => m.type() === "error" && !/status of 40[01]/.test(m.text()) && consoleErrors.push(m.text()));
  p.on("pageerror", (e) => consoleErrors.push(String(e)));
};

const posts = await (await fetch(`${WEB}/api/entries?pageSize=50`)).json();
const plainPost = posts.items.find((p) => p.visibility === "public");
const lockedPost = posts.items.find((p) => p.visibility === "protected");

// ---- English from Accept-Language ------------------------------------------------------------
const en = await browser.newContext({ locale: "en-US", viewport: { width: 1200, height: 900 } });
const ep = await en.newPage();
watch(ep);
await ep.goto(`${WEB}/`);
check("en: browser language picks English", await ep.getAttribute("html", "lang") === "en");
await ep.waitForSelector("header .nav .nav-link");
check("en: header in English", (await ep.locator("header .nav").innerText()).includes("Log in"));
check("en: home has no Korean UI text", (await uiHangul(ep)).length === 0, (await uiHangul(ep)).join(" | "));

await ep.goto(`${WEB}/e/${plainPost.id}`);
await ep.waitForSelector(".replies h2");
check("en: post page in English", (await ep.locator(".replies h2").innerText()).startsWith("Comments"));
check("en: dates in English", /[A-Z][a-z]{2} \d{1,2}, \d{4}/.test(await ep.locator(".entry-page time").first().innerText()));
check("en: post page has no Korean UI text", (await uiHangul(ep)).length === 0, (await uiHangul(ep)).join(" | "));

if (lockedPost) {
  await ep.goto(`${WEB}/e/${lockedPost.id}`);
  await ep.waitForSelector(".unlock");
  check("en: unlock form in English", (await uiHangul(ep)).length === 0, (await uiHangul(ep)).join(" | "));
}

// API error codes come back in the page's language
await ep.goto(`${WEB}/login`);
await ep.fill('input[name="username"]', USER);
await ep.fill('input[type="password"]', "not the password");
await ep.click('.auth-form button[type="submit"]');
await ep.waitForSelector(".auth-error", { timeout: 20000 });
check("en: API error shown in English", (await ep.locator(".auth-error").first().innerText()).includes("Wrong username or password"));
await ep.fill('input[type="password"]', PASSWORD);
await ep.click('.auth-form button[type="submit"]');
await ep.waitForURL(`${WEB}/`, { timeout: 20000 });

await ep.goto(`${WEB}/write`);
await ep.waitForSelector(".title-input");
check("en: composer has no Korean UI text", (await uiHangul(ep)).length === 0, (await uiHangul(ep)).join(" | "));
await ep.fill(".title-input", "i18n check");
// An empty body can't be published: the button waits and says why, in English.
await ep.waitForSelector(".composer .publish-blocked", { timeout: 15000 });
const writeError = await ep.locator(".composer .publish-blocked").innerText();
check("en: an empty body is reported in English", writeError === "The body is empty."
  && await ep.locator(".composer button[type=submit]").isDisabled(), writeError);

for (const path of ["/admin", "/admin/posts", "/admin/comments", "/admin/tags", "/admin/categories", "/admin/visits", "/admin/settings"]) {
  await ep.goto(`${WEB}${path}`);
  await ep.waitForSelector(".admin-title");
  await ep.waitForFunction(() => !document.querySelector(".loading"), null, { timeout: 15000 }).catch(() => {});
  const left = await uiHangul(ep);
  check(`en: ${path} has no Korean UI text`, left.length === 0, left.join(" | "));
}
check("en: admin page title", (await ep.title()).includes("Sign-in & comment settings"));

// ---- the language menu ---------------------------------------------------------------------
await ep.goto(`${WEB}/`);
await ep.click(".language-menu .select-trigger");
await ep.keyboard.press("End");
await ep.keyboard.press("Enter");
await ep.waitForFunction(() => document.documentElement?.lang === "ja", null, { timeout: 15000 });
await ep.waitForSelector("header .nav .nav-me");
const profileMenuText = async () => {
  await ep.click("header .nav-me");
  await ep.waitForSelector(".profile-menu-list");
  const text = await ep.locator(".profile-menu-list").innerText();
  await ep.keyboard.press("Escape");
  return text;
};
check("menu: switches to Japanese and remembers it", (await profileMenuText()).includes("管理")
  && (await en.cookies()).some((c) => c.name === "bytelog-lang" && c.value === "ja"));
await ep.goto(`${WEB}/e/${plainPost.id}`);
await ep.waitForSelector(".replies h2");
check("ja: cookie beats the browser language", (await ep.locator(".replies h2").innerText()).startsWith("コメント"));
check("ja: post page has no Korean UI text", (await uiHangul(ep)).length === 0, (await uiHangul(ep)).join(" | "));
await ep.goto(`${WEB}/write`);
await ep.waitForSelector(".title-input");
check("ja: composer has no Korean UI text", (await uiHangul(ep)).length === 0, (await uiHangul(ep)).join(" | "));
await ep.goto(`${WEB}/admin/settings`);
await ep.waitForSelector(".setting-rows");
check("ja: admin settings has no Korean UI text", (await uiHangul(ep)).length === 0, (await uiHangul(ep)).join(" | "));

// ---- a shared /en link ---------------------------------------------------------------------
await ep.goto(`${WEB}/en/search?q=test`);
check("/en link: drops the prefix and keeps the query", new URL(ep.url()).pathname === "/search" && new URL(ep.url()).search === "?q=test");
check("/en link: page in English", await ep.getAttribute("html", "lang") === "en");
await ep.click(".language-menu .select-trigger");
await ep.click('.language-menu [role=option][lang="ko"]');
await ep.waitForFunction(() => document.documentElement?.lang === "ko", null, { timeout: 15000 });
await ep.waitForSelector("header .nav .nav-me");
check("menu: back to Korean", (await profileMenuText()).includes("관리"));
await en.close();

// ---- Japanese from Accept-Language, unsupported languages fall back to Korean ----------------
const ja = await browser.newContext({ locale: "ja-JP" });
const jp = await ja.newPage();
watch(jp);
await jp.goto(`${WEB}/login`);
check("ja: browser language picks Japanese", await jp.getAttribute("html", "lang") === "ja"
  && (await jp.locator(".auth-form button[type=submit]").innerText()).includes("ログイン"));
check("ja: login page has no Korean UI text", (await uiHangul(jp)).length === 0, (await uiHangul(jp)).join(" | "));
await ja.close();
const fr = await browser.newContext({ locale: "fr-FR" });
const frp = await fr.newPage();
await frp.goto(`${WEB}/`);
check("fr: falls back to Korean", await frp.getAttribute("html", "lang") === "ko");
await fr.close();

const missing = await fetch(`${WEB}/no/such/page`, { headers: { "Accept-Language": "en" } });
check("unknown address: 404 in English", missing.status === 404 && (await missing.text()).includes("Not found"));

check("no console errors", consoleErrors.length === 0, consoleErrors.join(" | "));
await browser.close();
console.log(`\n${fails === 0 ? "ALL PASSED" : `${fails} FAILED`}`);
process.exit(fails ? 1 : 0);
