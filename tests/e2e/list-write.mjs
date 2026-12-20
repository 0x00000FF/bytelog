// The write button beside lists of posts: shown on the right to those who may write (the home
// list, a category's list), never to visitors; from a category it opens the editor with that
// category chosen, and the post is saved there. A visitor sent to log in comes back to the same.
// The category and the post are removed at the end.
// Usage: node list-write.mjs [screenshot dir]   (dev site on :3000, API on :5080)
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
const H = { "X-Bytelog-Request": "1" };
const S = Date.now().toString(36).slice(-5);

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 } });
await ctx.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
let cat = null, postId = null;

try {
  await page.goto(`${WEB}/login`);
  await page.fill('input[name="username"]', USER);
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('.auth-form button[type="submit"]');
  await page.waitForURL(`${WEB}/`, { timeout: 60000 });
  const r = await page.request.post(`${WEB}/api/categories`, { headers: H, data: { name: `글쓰기 분류 ${S}`, slug: `write-${S}` } });
  cat = await r.json();

  // ---- the home list ----------------------------------------------------------------------------
  const btn = page.locator(".list-head .list-write");
  await btn.waitFor({ timeout: 30000 }).catch(() => {});
  check("home: the write button is there", (await btn.count()) === 1 && (await btn.innerText()).trim() === "글쓰기");
  check("home: it writes a post with no category", (await btn.getAttribute("href")) === "/write");
  const main = await page.locator(".entry-list, .entry-card").first().boundingBox();
  const hb = await btn.boundingBox();
  check("home: it sits on the right of the list", hb && main && hb.x + hb.width > main.x + main.width - 40, { hb, main });

  // ---- a category's list ------------------------------------------------------------------------
  await page.goto(`${WEB}/category/${cat.slug}`);
  await btn.waitFor({ timeout: 30000 }).catch(() => {});
  const title = await page.locator(".list-head .page-title").boundingBox();
  const cb = await btn.boundingBox();
  check("category: the button is right of the heading, on its line", cb && title && cb.x > title.x + title.width && Math.abs((cb.y + cb.height / 2) - (title.y + title.height / 2)) < 8, { cb, title });
  check("category: it writes in this category", (await btn.getAttribute("href")) === `/write?category=${cat.slug}`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/list-write-category.png` });
  await btn.click();
  await page.waitForURL(/\/write\?category=/);
  await page.waitForSelector(".category-select .select-value", { timeout: 60000 });
  await page.waitForFunction((n) => document.querySelector(".category-select .select-value")?.textContent?.includes(n), cat.name, { timeout: 15000 }).catch(() => {});
  check("editor: the category is already chosen", (await page.locator(".category-select .select-value").innerText()).includes(cat.name),
    await page.locator(".category-select .select-value").innerText());
  await page.fill(".title-input", `분류에서 쓴 글 ${S}`);
  await page.locator(".ed-content").click();
  await page.keyboard.type("본문");
  await page.click('.composer button[type="submit"]');
  await page.waitForURL(/\/e\/[A-Za-z0-9]{12}$/, { timeout: 60000 });
  postId = page.url().split("/").pop();
  const entry = (await (await page.request.get(`${WEB}/api/entries/${postId}`)).json()).entry;
  check("saved: the post is in the category", entry.category?.slug === cat.slug || entry.category === cat.slug, entry.category);

  // An unknown category is no category.
  await page.goto(`${WEB}/write?category=no-such-${S}`);
  await page.waitForSelector(".category-select .select-value", { timeout: 60000 });
  check("editor: an unknown category is not chosen", (await page.locator(".category-select .select-value").innerText()).trim() === "카테고리 없음");

  // ---- visitors ---------------------------------------------------------------------------------
  const anon = await browser.newContext({ locale: "ko-KR" });
  await anon.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
  const ap = await anon.newPage();
  await ap.goto(`${WEB}/category/${cat.slug}`);
  await ap.waitForSelector(".page-title");
  await ap.waitForLoadState("networkidle");
  check("visitor: no write button on a category", (await ap.locator(".list-write").count()) === 0);
  await ap.goto(`${WEB}/`);
  await ap.waitForLoadState("networkidle");
  check("visitor: none on the home list either", (await ap.locator(".list-write").count()) === 0);
  await ap.goto(`${WEB}/write?category=${cat.slug}`);
  await ap.waitForURL(/\/login/, { timeout: 30000 });
  check("visitor: sent to log in, to come back to this category", new URL(ap.url()).searchParams.get("next") === `/write?category=${cat.slug}`, ap.url());
  await anon.close();
} finally {
  if (postId) await page.request.delete(`${WEB}/api/entries/${postId}`, { headers: H });
  if (cat) await page.request.delete(`${WEB}/api/categories/${encodeURIComponent(cat.slug)}`, { headers: H });
  check("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
}
console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
