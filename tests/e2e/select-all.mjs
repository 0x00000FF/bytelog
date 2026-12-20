// Ctrl/⌘+A in the post editor selects the paragraph the caret is in, never the whole document;
// pressed again it stays there. Typing then replaces only that paragraph. Nothing is saved.
// Usage: node select-all.mjs   (dev site on :3000, API on :5080)
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${JSON.stringify(extra)}]` : ""}`);
  if (!cond) fails++;
};
const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 } });
await ctx.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const selected = () => page.evaluate(() => window.getSelection().toString());
const paras = async () => (await page.locator(".ed-content .ed-paragraph").allInnerTexts()).map((t) => t.trim());
try {
  await page.goto(`${WEB}/login`);
  await page.fill('input[name="username"]', process.env.BYTELOG_USER ?? "owner");
  await page.fill('input[type="password"]', process.env.BYTELOG_PASSWORD ?? "correct horse battery");
  await page.click('.auth-form button[type="submit"]');
  await page.waitForURL(`${WEB}/`, { timeout: 60000 });
  await page.goto(`${WEB}/write`);
  await page.waitForSelector(".ed-content", { timeout: 60000 });
  await page.locator(".ed-content").click();
  for (const [i, t] of ["첫 문단입니다", "둘째 문단입니다", "셋째 문단입니다"].entries()) {
    if (i) await page.keyboard.press("Control+Enter");
    await page.keyboard.type(t);
  }
  await page.locator(".ed-content .ed-paragraph").nth(1).click();
  await page.keyboard.press("ControlOrMeta+a");
  check("Ctrl+A: the paragraph only", (await selected()) === "둘째 문단입니다", await selected());
  await page.keyboard.press("ControlOrMeta+a");
  check("again: still the paragraph", (await selected()) === "둘째 문단입니다", await selected());
  await page.keyboard.type("바뀐 문단");
  check("typing replaces that paragraph alone", (await paras()).join("|") === "첫 문단입니다|바뀐 문단|셋째 문단입니다", await paras());
  await page.locator(".ed-content .ed-paragraph").first().click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  check("deleting empties that paragraph alone", (await paras()).join("|") === "|바뀐 문단|셋째 문단입니다", await paras());
} finally {
  check("no page errors", errors.length === 0, errors.slice(0, 3));
  await browser.close();
}
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
