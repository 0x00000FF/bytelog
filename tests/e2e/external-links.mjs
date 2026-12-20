// Links that leave the site: they open in a new tab, and only after an overlay that names where
// they go. The site's own links, anchors and the editor's links are left alone. Uses example.com,
// answered by the test itself (no real request leaves the machine). The post is removed at the end.
// Usage: node external-links.mjs   (dev site on :3000, API on :5080)
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${JSON.stringify(extra)}]` : ""}`);
  if (!cond) fails++;
};
const H = { "X-Bytelog-Request": "1" };
const S = Date.now().toString(36).slice(-5);
const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 } });
await ctx.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
await ctx.route(/^https:\/\/example\.com\//, (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>example</title>" }));
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
let id;

try {
  await page.goto(`${WEB}/login`);
  await page.fill('input[name="username"]', process.env.BYTELOG_USER ?? "owner");
  await page.fill('input[type="password"]', process.env.BYTELOG_PASSWORD ?? "correct horse battery");
  await page.click('.auth-form button[type="submit"]');
  await page.waitForURL(`${WEB}/`, { timeout: 60000 });

  const doc = { v: 1, rows: [
    { id: "r1", blocks: [{ id: "h1", type: "heading", level: 2, text: [{ t: "제목" }] }] },
    { id: "r2", blocks: [{ id: "p1", type: "paragraph", text: [
      { t: "바깥", href: "https://example.com/out?a=1" }, { t: " · " }, { t: "안쪽", href: `${WEB}/search` }] }] },
  ] };
  const r = await page.request.post(`${WEB}/api/entries`, { headers: H, data: { title: `외부 링크 ${S}`, format: "doc", body: doc, visibility: "public" } });
  id = (await r.json()).id;
  check("post created", r.status() === 201, await r.text());
  await page.goto(`${WEB}/e/${id}`);
  const out = page.locator('.doc a[href="https://example.com/out?a=1"]');
  await out.waitFor();
  check("an outside link is marked for a new tab", (await out.getAttribute("target")) === "_blank" && (await out.getAttribute("rel")) === "noopener noreferrer");

  const dialog = page.locator("dialog.external-dialog");
  const pagesBefore = ctx.pages().length;
  await out.click();
  await dialog.waitFor({ state: "visible" });
  check("clicking it opens the overlay first", await dialog.isVisible());
  check("the overlay names the address", (await dialog.locator(".external-url").textContent()) === "https://example.com/out?a=1");
  check("the overlay's text", (await dialog.locator("#external-dialog-message").textContent()) === "외부 사이트로 이동합니다.");
  await page.waitForTimeout(300);
  check("nothing opened yet", ctx.pages().length === pagesBefore && page.url() === `${WEB}/e/${id}`);
  await page.screenshot({ path: process.env.SHOT ?? "/dev/null" }).catch(() => {});

  await dialog.locator("button.secondary").click();
  await dialog.waitFor({ state: "hidden" });
  check("cancel closes it and stays", page.url() === `${WEB}/e/${id}` && ctx.pages().length === pagesBefore);

  await page.keyboard.press("Escape");
  await out.click();
  await dialog.waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  check("Escape closes it", !(await dialog.isVisible()));

  await out.click({ modifiers: ["Meta"] });
  await dialog.waitFor({ state: "visible" });
  check("a modifier click asks too", await dialog.isVisible() && ctx.pages().length === pagesBefore);
  await dialog.locator("button.secondary").click();

  await out.click({ button: "middle" });
  await page.waitForTimeout(300);
  check("a middle click asks too", await dialog.isVisible() && ctx.pages().length === pagesBefore);
  await dialog.locator("button.secondary").click();

  await out.click();
  const [popup] = await Promise.all([ctx.waitForEvent("page"), dialog.locator("a[data-external-go]").click()]);
  await popup.waitForLoadState();
  check("going on opens a new tab at the address", popup.url() === "https://example.com/out?a=1", popup.url());
  check("the post's tab stays where it was", page.url() === `${WEB}/e/${id}`);
  check("the overlay closes", !(await dialog.isVisible()));
  check("the new tab has no opener", (await popup.evaluate(() => window.opener)) === null);
  await popup.close();

  await page.locator(".doc .doc-h-anchor").first().click();
  await page.waitForTimeout(200);
  check("an anchor link does not ask", !(await dialog.isVisible()) && page.url().endsWith("#h-h1"), page.url());
  const [own] = await Promise.all([ctx.waitForEvent("page"), page.locator(`.doc a[href="${WEB}/search"]`).click()]);
  check("a link to this site does not ask", !(await dialog.isVisible()));
  await own.close();
  await page.locator("a.brand").click();
  await page.waitForURL(`${WEB}/`);
  check("the header's own links do not ask", !(await dialog.isVisible()));

  // The editor's links never navigate on a plain click, and must not ask either.
  await page.goto(`${WEB}/e/${id}/edit`);
  const edLink = page.locator('.ProseMirror a[href="https://example.com/out?a=1"]').first();
  if (await edLink.count()) {
    await edLink.click();
    await page.waitForTimeout(300);
    check("a link inside the editor does not ask", !(await dialog.isVisible()));
  }
  check("no page errors", errors.length === 0, errors);
} catch (e) {
  console.log("FAIL thrown", e);
  fails++;
} finally {
  if (id) await page.request.delete(`${WEB}/api/entries/${id}`, { headers: H });
  await browser.close();
}
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
