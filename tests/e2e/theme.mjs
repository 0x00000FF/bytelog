// Light and dark: the visitor's system by default (and live, when it changes), or what they pick in
// the header's theme menu, which applies at once, is rendered by the server on the next page (no
// flash) and can go back to following the system. Code blocks follow the theme too.
// Usage: node theme.mjs [screenshot dir]   (dev site on :3000)
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const SHOTS = process.argv[2];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${typeof extra === "string" ? extra : JSON.stringify(extra)}]` : ""}`);
  if (!cond) fails++;
};
const near = (a, b, tol = 4) => Math.abs(a - b) <= tol;
const LIGHT_BG = "rgb(251, 250, 247)";
const DARK_BG = "rgb(23, 22, 20)";

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });

async function run(name, options, body) {
  const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 }, colorScheme: "light", ...options });
  await ctx.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && /hydrat/i.test(m.text())) errors.push(m.text()); });
  try { await body(page, ctx); } finally {
    check(`${name}: no page errors`, errors.length === 0, errors.slice(0, 3));
    await ctx.close();
  }
}

const bg = (page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const attr = (page) => page.evaluate(() => document.documentElement.getAttribute("data-theme"));
const cookie = async (ctx) => (await ctx.cookies()).find((c) => c.name === "bytelog-theme")?.value;
const menu = (page) => page.locator(".header-start .theme-menu");
async function pick(page, label) {
  await menu(page).locator(".select-trigger").click();
  await page.locator(".theme-menu .select-list li", { hasText: label }).click();
}

try {
  await run("desktop", {}, async (page, ctx) => {
    // ---- the system decides by default -------------------------------------------------------------
    await page.goto(`${WEB}/`);
    await menu(page).waitFor({ timeout: 60000 });
    check("system light: no data-theme, light page", (await attr(page)) === null && (await bg(page)) === LIGHT_BG, { attr: await attr(page), bg: await bg(page) });
    await page.emulateMedia({ colorScheme: "dark" });
    check("system turns dark: the page follows at once", (await bg(page)) === DARK_BG, await bg(page));
    await page.emulateMedia({ colorScheme: "light" });
    check("and back to light", (await bg(page)) === LIGHT_BG, await bg(page));

    // ---- the menu ----------------------------------------------------------------------------------
    const trigger = menu(page).locator(".select-trigger");
    check("the menu sits next to the language menu", (await page.locator(".header-prefs > .language-menu + .theme-menu").count()) === 1);
    check("its button is named", (await trigger.getAttribute("aria-label")) === "화면 테마");
    check("icon only: the value is hidden", !(await menu(page).locator(".select-value").isVisible()) && (await trigger.locator(":scope > svg").count()) === 1);
    await trigger.click();
    const items = page.locator(".theme-menu .select-list li");
    check("three choices: system, light, dark", (await items.allInnerTexts()).map((t) => t.trim()).join("|") === "시스템 설정|라이트|다크", await items.allInnerTexts());
    check("system is chosen", (await page.locator('.theme-menu .select-list li[aria-selected="true"]').innerText()).trim() === "시스템 설정");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/theme-menu.png` });
    await page.keyboard.press("Escape");

    // ---- dark, picked ------------------------------------------------------------------------------
    await pick(page, "다크");
    check("dark: applied at once", (await attr(page)) === "dark" && (await bg(page)) === DARK_BG, { attr: await attr(page), bg: await bg(page) });
    check("dark: kept in a cookie", (await cookie(ctx)) === "dark", await cookie(ctx));
    check("dark: the button shows the moon", (await menu(page).locator(".select-trigger > svg").getAttribute("data-icon")) === "moon");
    const html = await (await page.request.get(`${WEB}/`)).text();
    check("dark: the server renders it on <html> (no flash)", /<html[^>]*data-theme="dark"/.test(html));
    await page.reload();
    await menu(page).waitFor();
    check("dark: still dark after a reload", (await bg(page)) === DARK_BG, await bg(page));
    await page.locator(".entry-card a, .entry-list a").first().click();
    await page.waitForURL(/\/e\//, { timeout: 60000 }).catch(() => {});
    check("dark: still dark on the next page", (await bg(page)) === DARK_BG && (await attr(page)) === "dark");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/theme-dark-post.png` });

    // ---- code follows the theme --------------------------------------------------------------------
    const tokens = await page.evaluate(() => {
      const box = document.createElement("pre");
      box.className = "hljs";
      box.innerHTML = '<span class="hljs-keyword">if</span><span class="hljs-string">"s"</span>';
      document.body.append(box);
      const out = [getComputedStyle(box).backgroundColor, ...[...box.children].map((e) => getComputedStyle(e).color)];
      box.remove();
      return out;
    });
    check("dark: code takes the dark colours", tokens.join() === "rgb(30, 30, 30),rgb(86, 156, 214),rgb(214, 157, 133)", tokens);

    // ---- light, picked under a dark system ---------------------------------------------------------
    await page.emulateMedia({ colorScheme: "dark" });
    await pick(page, "라이트");
    check("light over a dark system: light page", (await attr(page)) === "light" && (await bg(page)) === LIGHT_BG, { attr: await attr(page), bg: await bg(page) });
    const light = await page.evaluate(() => {
      const box = document.createElement("pre");
      box.className = "hljs";
      box.innerHTML = '<span class="hljs-keyword">if</span>';
      document.body.append(box);
      const out = [getComputedStyle(box).backgroundColor, getComputedStyle(box.firstChild).color];
      box.remove();
      return out;
    });
    check("light: code takes the light colours", light.join() === "rgb(255, 255, 255),rgb(0, 0, 255)", light);

    // ---- back to the system ------------------------------------------------------------------------
    await pick(page, "시스템 설정");
    check("system again: the cookie is gone", (await cookie(ctx)) === undefined);
    check("system again: follows the (dark) system", (await attr(page)) === null && (await bg(page)) === DARK_BG, { attr: await attr(page), bg: await bg(page) });
    await page.reload();
    await menu(page).waitFor();
    check("system again: after a reload too", (await attr(page)) === null && (await bg(page)) === DARK_BG);
  });

  for (const width of [360, 390]) await run(`phone ${width}`, { viewport: { width, height: 844 }, hasTouch: true, isMobile: true }, async (page) => {
    await page.goto(`${WEB}/`);
    await menu(page).waitFor({ timeout: 60000 });
    const box = await menu(page).locator(".select-trigger").boundingBox();
    check("phone: the button is a 40px target", box && box.width >= 40 && box.height >= 40, box);
    await page.locator(".nav .nav-link, .nav .profile-menu").first().waitFor();
    const at = (sel) => page.locator(sel).first().boundingBox();
    const [brand, nav, search, prefs] = await Promise.all([at(".brand"), at(".nav"), at(".search-box"), at(".header-prefs")]);
    const mid = (b) => b.y + b.height / 2;
    check("phone: the brand and the menu share the first row", near(mid(brand), mid(nav)) && nav.x + nav.width <= width - 10, { brand, nav });
    check("phone: the search box, language and theme share the second row", near(mid(search), mid(prefs)) && mid(search) > mid(brand) + 20
      && prefs.x >= search.x + search.width && prefs.x + prefs.width <= width - 10, { search, prefs });
    await menu(page).locator(".select-trigger").click();
    const list = await page.locator(".theme-menu .select-list").boundingBox();
    check("phone: the list stays on screen", list && list.x >= 0 && list.x + list.width <= width, list);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/theme-phone-${width}.png` });
  });
} finally {
  await browser.close();
}

console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
