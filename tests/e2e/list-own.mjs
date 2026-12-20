// A writer's own private and unlisted posts are in the lists they read (home, category, tag,
// their page), marked; nobody else's lists show them, and neither do the feeds.
// The posts and the category are removed at the end.
// Usage: node list-own.mjs   (dev site on :3000, API on :5080)
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${JSON.stringify(extra)}]` : ""}`);
  if (!cond) fails++;
};
const H = { "X-Bytelog-Request": "1" };
const S = Date.now().toString(36).slice(-5);
const TAG = `own${S}`;
const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctxOf = async () => {
  const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 } });
  await ctx.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
  return ctx;
};
const owner = await (await ctxOf()).newPage();
const anon = await (await ctxOf()).newPage();
const errors = [];
for (const p of [owner, anon]) p.on("pageerror", (e) => errors.push(String(e)));
const created = [];
let cat = null;
const titles = (p) => p.locator(".entry-list .entry-title, .entry-card .entry-title").allInnerTexts();
const has = async (p, t) => (await p.locator(".entry-list, main").first().innerText()).includes(t);

try {
  await owner.goto(`${WEB}/login`);
  await owner.fill('input[name="username"]', process.env.BYTELOG_USER ?? "owner");
  await owner.fill('input[type="password"]', process.env.BYTELOG_PASSWORD ?? "correct horse battery");
  await owner.click('.auth-form button[type="submit"]');
  await owner.waitForURL(`${WEB}/`, { timeout: 60000 });
  cat = await (await owner.request.post(`${WEB}/api/categories`, { headers: H, data: { name: `내 글 분류 ${S}`, slug: `own-${S}` } })).json();
  const post = async (visibility) => {
    const r = await (await owner.request.post(`${WEB}/api/entries`, { headers: H,
      data: { title: `${visibility} 글 ${S}`, body: "본문", visibility, category: cat.slug, tags: [TAG] } })).json();
    created.push(r.id);
  };
  for (const v of ["public", "private", "unlisted"]) await post(v);
  const mine = [`public 글 ${S}`, `private 글 ${S}`, `unlisted 글 ${S}`];

  for (const [name, path] of [["home", "/"], ["category", `/category/${cat.slug}`], ["tag", `/?tag=${TAG}`], ["author page", "/u/owner"]]) {
    await owner.goto(`${WEB}${path}`);
    await owner.locator(".entry-list").first().waitFor({ timeout: 60000 });
    const seen = await Promise.all(mine.map((t) => has(owner, t)));
    check(`${name}: the writer sees their private and unlisted posts`, seen.every(Boolean), seen);
    await anon.goto(`${WEB}${path}`);
    await anon.waitForLoadState("networkidle").catch(() => {});
    const anonSeen = await Promise.all(mine.map((t) => has(anon, t)));
    check(`${name}: a visitor sees only the public one`, anonSeen[0] && !anonSeen[1] && !anonSeen[2], anonSeen);
  }
  await owner.goto(`${WEB}/category/${cat.slug}`);
  await owner.locator(".entry-list").first().waitFor();
  const badges = await owner.locator(".entry-list .visibility-badge, .entry-list [class*='badge']").allInnerTexts();
  check("they are marked private and unlisted", badges.some((b) => b.includes("비공개")) && badges.some((b) => b.includes("링크공개")), badges);

  const feed = await (await owner.request.get(`${WEB}/rss.xml`)).text();
  check("the feed leaves them out, even fetched by the writer", !feed.includes(`private 글 ${S}`) && !feed.includes(`unlisted 글 ${S}`));
} finally {
  for (const id of created) await owner.request.delete(`${WEB}/api/entries/${id}`, { headers: H }).catch(() => {});
  if (cat) await owner.request.delete(`${WEB}/api/categories/${cat.slug}`, { headers: H }).catch(() => {});
  check("no page errors", errors.length === 0, errors.slice(0, 3));
  await browser.close();
}
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
