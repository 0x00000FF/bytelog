// Side notes on spans of text: put on in the editor (selected text → the note button → its text),
// shown as a dotted underline, their text in a tooltip on hover or focus with a mouse and in a
// sheet on a tap on phones, and as a titled span in the RSS feed. The post is removed at the end.
// Usage: node notes.mjs [screenshot dir]   (dev site on :3000, API on :5080)
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${typeof extra === "string" ? extra : JSON.stringify(extra)}]` : ""}`);
  if (!cond) fails++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOTE = "곁말 설명: 잡스러운 소리";

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const consoleErrors = [];
const watch = (page) => {
  page.on("console", (m) => m.type() === "error" && !/Download the React DevTools|Failed to load resource/.test(m.text()) && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
};
const desk = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 } });
await desk.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
const page = await desk.newPage();
watch(page);
let id = null;

try {
  // ---- the editor ------------------------------------------------------------------------------
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState("networkidle"); // hydrated: typing before that is lost
  await page.fill('input[name="username"]', USER);
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('.auth-form button[type="submit"]');
  await page.waitForURL(`${WEB}/`, { timeout: 60000 });

  await page.goto(`${WEB}/write`);
  await page.waitForSelector(".ed-content", { timeout: 60000 });
  await page.fill(".title-input", `주석 ${Date.now()}`);
  await page.locator(".ed-content").click();
  await page.keyboard.type("앞말 곁말 뒷말");
  const button = page.locator('.ed-tool[aria-label="주석 달기"]');
  check("editor: the note button needs selected text", await button.isDisabled());
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  for (let i = 0; i < 2; i++) await page.keyboard.press("Shift+ArrowLeft");
  check("editor: with text selected it can be used", await button.isEnabled());
  await button.click();
  const area = page.locator(".ed-note-popover textarea");
  await area.waitFor();
  check("editor: its text is asked for at once", await area.evaluate((el) => el === document.activeElement));
  await area.fill(`  ${NOTE}\n`);
  await page.keyboard.press("Enter");
  const mark = page.locator(".ed-content .ed-note");
  await mark.waitFor();
  check("editor: the selected text carries the note", (await mark.innerText()) === "곁말" && (await mark.getAttribute("data-note")) === NOTE, await mark.getAttribute("data-note"));
  check("editor: the button shows the note is there", (await button.getAttribute("aria-pressed")) === "true");
  await page.keyboard.press("End");
  check("editor: outside the note, with nothing selected, it can't be used", await button.isDisabled());
  // In the note, the button edits it: the popover has its text and a way to take it off.
  await mark.click();
  await button.click();
  check("editor: in a note the popover has its text", (await area.inputValue()) === NOTE);
  check("editor: and a remove button", (await page.locator(".ed-note-popover button", { hasText: "주석 제거" }).count()) === 1);
  await page.keyboard.press("Escape");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/notes-editor.png` });

  await page.click('.composer button[type="submit"]');
  await page.waitForURL(/\/e\/[A-Za-z0-9]{12}$/, { timeout: 60000 });
  id = page.url().split("/").pop();
  const entry = (await (await page.request.get(`${WEB}/api/entries/${id}`)).json()).entry;
  const runs = JSON.parse(entry.body).rows[0].blocks[0].text;
  check("saved: the note is on its run", JSON.stringify(runs) === JSON.stringify([{ t: "앞말 " }, { t: "곁말", note: NOTE }, { t: " 뒷말" }]), runs);

  // ---- reading with a mouse ----------------------------------------------------------------------
  await page.goto(`${WEB}/e/${id}`);
  const span = page.locator(".doc-note");
  await span.waitFor();
  const style = await span.evaluate((el) => { const s = getComputedStyle(el); return { line: s.textDecorationLine, style: s.textDecorationStyle, cursor: s.cursor }; });
  check("page: the span has a dotted underline", style.line.includes("underline") && style.style === "dotted", style);
  check("page: the note's text is not in the reading text", !(await page.locator(".doc-p").first().innerText()).includes(NOTE));
  const tip = page.locator("#noteprev");
  check("page: no tooltip before hovering", (await tip.count()) === 0);
  await span.hover();
  await tip.waitFor({ timeout: 5000 }).catch(() => {});
  check("page: hovering shows the note", (await tip.count()) === 1 && (await tip.innerText()) === NOTE);
  const [sb, tb] = [await span.boundingBox(), await tip.boundingBox()];
  check("page: the tooltip sits above the span", tb && sb && tb.y + tb.height <= sb.y + 1, { sb, tb });
  check("page: the span names it as its description", (await span.getAttribute("aria-describedby")) === "noteprev");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/notes-hover.png` });
  await page.mouse.move(5, 5);
  await sleep(400);
  check("page: leaving hides it", (await tip.count()) === 0);
  await span.focus();
  await tip.waitFor({ timeout: 5000 }).catch(() => {});
  check("page: keyboard focus shows it too", (await tip.count()) === 1);
  await page.keyboard.press("Escape");
  check("page: Escape hides it", (await tip.count()) === 0);

  // ---- reading on a phone ------------------------------------------------------------------------
  const phone = await browser.newContext({ locale: "ko-KR", viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  await phone.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
  const mp = await phone.newPage();
  watch(mp);
  await mp.goto(`${WEB}/e/${id}`);
  await mp.locator(".doc-note").waitFor();
  await mp.locator(".doc-note").tap();
  const sheet = mp.locator("dialog.doc-citeprev-sheet[open]");
  await sheet.waitFor({ timeout: 5000 }).catch(() => {});
  check("phone: a tap opens the note in a sheet", (await sheet.count()) === 1 && (await sheet.locator(".doc-noteprev-text").innerText()) === NOTE);
  check("phone: the sheet is titled", (await sheet.locator(".doc-citeprev-head").innerText()).trim() === "주석");
  check("phone: no tooltip there", (await mp.locator("#noteprev").count()) === 0);
  if (SHOTS) await mp.screenshot({ path: `${SHOTS}/notes-sheet.png` });
  await sheet.locator(".icon-button").tap();
  await sleep(200);
  check("phone: the sheet closes", (await mp.locator("dialog.doc-citeprev-sheet[open]").count()) === 0);
  await phone.close();

  // ---- the feed ----------------------------------------------------------------------------------
  // The feed is cached for a minute and refreshed behind the first request after that: wait for this post.
  let rss = "";
  for (let i = 0; i < 40 && !rss.includes(`/e/${id}<`); i++) {
    rss = await (await page.request.get(`${WEB}/rss.xml`)).text();
    if (!rss.includes(`/e/${id}<`)) await sleep(2000);
  }
  check("feed: the span keeps its note as a title", rss.includes(`<span title="${NOTE}" style="text-decoration:underline dotted">곁말</span>`)
    || rss.includes(`&lt;span title="${NOTE}" style="text-decoration:underline dotted"&gt;곁말&lt;/span&gt;`),
    (rss.match(/.{0,160}곁말.{0,160}/s) ?? [rss.slice(0, 300)])[0]);
} finally {
  if (id) await page.request.delete(`${WEB}/api/entries/${id}`, { headers: { "X-Bytelog-Request": "1" } });
  check("no console errors", consoleErrors.length === 0, consoleErrors.join(" | "));
  await browser.close();
}
console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
