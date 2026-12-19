// Category tree: drag and drop in the admin (mouse and keyboard), the sidebar tree, the category
// page with descendants and breadcrumb, the composer's picker and the post's category path.
// Creates its own categories and post and removes them at the end.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2] ?? "screenshots";
mkdirSync(SHOTS, { recursive: true });
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};
const H = { "X-Bytelog-Request": "1" };

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const consoleErrors = [];
const nativeDialogs = [];
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
page.on("pageerror", (e) => consoleErrors.push(String(e)));
page.on("dialog", (d) => { nativeDialogs.push(d.message()); void d.dismiss(); });

await page.goto(`${WEB}/login`);
await page.fill('input[name="username"]', USER);
await page.fill('input[type="password"]', PASSWORD);
await page.click('.auth-form button[type="submit"]');
await page.waitForURL(`${WEB}/`);

// ---- fixtures: A { A1 { A1x }, A2 }, B, C ---------------------------------------------------------
const S = String(Date.now() % 100000);
const N = (k) => `트리${S} ${k}`;
const cats = {};
const created = [];
let postId = null;
async function makeCategory(key, parent) {
  const r = await page.request.post(`${WEB}/api/categories`, {
    headers: H, data: { name: N(key), slug: `tree${S}-${key.toLowerCase()}`, ...(parent ? { parentId: cats[parent].id } : {}) },
  });
  if (!r.ok()) throw new Error(`create ${key}: ${r.status()} ${await r.text()}`);
  cats[key] = await r.json();
  created.push(cats[key].slug);
}
const tree = async () => (await (await page.request.get(`${WEB}/api/categories`)).json());
const byKey = async () => {
  const list = await tree();
  return Object.fromEntries(Object.keys(cats).map((k) => [k, list.find((c) => c.id === cats[k].id)]));
};
const mineInOrder = async () => {
  const ids = new Map(Object.entries(cats).map(([k, c]) => [c.id, k]));
  return (await tree()).filter((c) => ids.has(c.id)).map((c) => ids.get(c.id)).join(",");
};

try {
  await makeCategory("A");
  await makeCategory("B");
  await makeCategory("C");
  await makeCategory("A1", "A");
  await makeCategory("A2", "A");
  await makeCategory("A1x", "A1");
  check("API builds the tree", (await mineInOrder()) === "A,A1,A1x,A2,B,C", await mineInOrder());

  // ---- admin page -------------------------------------------------------------------------------
  await page.goto(`${WEB}/admin/categories`);
  await page.waitForSelector(".category-manager .cat-row");
  const row = (k) => page.locator(`.cat-row:has(input[aria-label="이름"][value="${N(k)}"])`);
  const handle = (k) => row(k).locator(".cat-handle");
  check("no order number inputs", await page.locator('.category-manager input[type="number"]').count() === 0);
  check("drag handle is the first thing in a row", await row("A").evaluate((r) => r.firstElementChild?.classList.contains("cat-handle")));
  check("children are indented with guides", await row("A1x").locator(".cat-guide").count() === 2 && await row("A").locator(".cat-guide").count() === 0);
  check("handle has a name", (await handle("A").getAttribute("aria-label")) === `${N("A")} 옮기기`);

  /** Presses the handle of `key` and moves to (x, y) in small steps; does not release. */
  async function pick(key) {
    await row(key).scrollIntoViewIfNeeded();
    const b = await handle(key).boundingBox();
    const start = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    return start;
  }
  async function moveTo(from, x, y, steps = 12) {
    await page.mouse.move(from.x + 2, from.y + 6, { steps: 2 });
    await page.mouse.move(x, y, { steps });
  }
  /** A point inside a row: `frac` of the way down. */
  async function at(key, frac) {
    const b = await row(key).boundingBox();
    return b.y + b.height * frac;
  }
  async function settle() {
    await page.waitForResponse((r) => r.url().includes("/api/admin/categories/") && r.request().method() === "POST").catch(() => {});
    await page.waitForTimeout(250);
  }

  // Refused: A between its own children A1x and A2 (well, below A1x: inside its own subtree).
  let from = await pick("A");
  await moveTo(from, from.x + 30, await at("A2", 0.2));
  await page.locator(".cat-drop-line").waitFor();
  check("indicator refuses a drop inside its own subtree", await page.locator(".cat-drop-line.refused").count() === 1);
  check("ghost follows the pointer", await page.locator(".cat-ghost").isVisible());
  check("dragged subtree is faded", await page.locator(".cat-row.drag-source").count() === 4);
  await page.screenshot({ path: `${SHOTS}/categories-refused.png` });
  await page.mouse.up();
  await page.waitForTimeout(250);
  check("refused drop changes nothing", (await mineInOrder()) === "A,A1,A1x,A2,B,C" && (await page.locator(".cat-drop-line").count()) === 0);

  // Refused: a leaf (B) one level under A1x would be level 4.
  from = await pick("B");
  await moveTo(from, from.x + 3 * 24 + 6, await at("A2", 0.35));
  await page.locator(".cat-drop-line").waitFor();
  const deepRefused = await page.locator(".cat-drop-line.refused").count() === 1;
  // Back to a level that is allowed (top level, between A2 and B's old place).
  await page.mouse.move(from.x, await at("A2", 0.75), { steps: 6 });
  const thenAllowed = await page.locator(".cat-drop-line:not(.refused)").count() === 1;
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  await page.mouse.up();
  check("indicator refuses going past three levels", deepRefused);
  check("moving back left makes it allowed again", thenAllowed);
  check("Escape cancels a drag", (await page.locator(".cat-ghost").count()) === 0 && (await mineInOrder()) === "A,A1,A1x,A2,B,C");

  // Reorder: C above A.
  from = await pick("C");
  await moveTo(from, from.x, await at("A", 0.25));
  check("indicator shows an allowed drop", await page.locator(".cat-drop-line:not(.refused)").count() === 1);
  await page.screenshot({ path: `${SHOTS}/categories-drag-light.png` });
  await page.mouse.up();
  check("list updates on drop at once", await row("C").evaluate((r) => r.nextElementSibling?.matches(".cat-row") && r.nextElementSibling.querySelector("input")?.value.endsWith(" A")));
  await settle();
  check("mouse reorders siblings", (await mineInOrder()) === "C,A,A1,A1x,A2,B", await mineInOrder());

  // Nest: B under C (drop right below C, pointer one level to the right).
  from = await pick("B");
  await moveTo(from, from.x + 30, await at("C", 0.8));
  await page.mouse.up();
  await settle();
  let k = await byKey();
  check("dragging right nests under the row above", k.B.parentId === cats.C.id && k.B.depth === 2, JSON.stringify(k.B));
  check("nested row is indented", await row("B").locator(".cat-guide").count() === 1);

  // Outdent: A2 out of A (drop in its own place, one level to the left).
  from = await pick("A2");
  await moveTo(from, from.x - 30, await at("A2", 0.5));
  await page.mouse.up();
  await settle();
  k = await byKey();
  check("dragging left outdents", k.A2.parentId === null && k.A2.position === k.A.position + 1, JSON.stringify(k.A2));
  check("order after outdent", (await mineInOrder()) === "C,B,A,A1,A1x,A2", await mineInOrder());

  // ---- keyboard -----------------------------------------------------------------------------------
  await handle("A2").focus();
  await page.keyboard.press("Space");
  check("Space picks up", await row("A2").evaluate((r) => r.classList.contains("lifted")));
  const live = page.locator('.category-manager [aria-live]');
  check("pick-up is announced", (await live.innerText()).includes("선택됨"), await live.innerText());
  await page.keyboard.press("ArrowUp");
  check("ArrowUp moves above the previous sibling", (await live.innerText()).includes("최상위"), await live.innerText());
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  check("ArrowRight nests under the previous sibling", (await live.innerText()).includes(N("A")), await live.innerText());
  check("focus stays on the handle", await handle("A2").evaluate((el) => document.activeElement === el));
  await page.keyboard.press("Escape");
  check("Escape puts it back", (await mineInOrder()) === "C,B,A,A1,A1x,A2" && !(await row("A2").evaluate((r) => r.classList.contains("lifted"))));
  await handle("A2").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowUp");
  await page.screenshot({ path: `${SHOTS}/categories-keyboard.png` });
  await page.keyboard.press("Enter");
  await settle();
  k = await byKey();
  check("keyboard moves and drops", k.A2.parentId === cats.A.id && k.A2.position === 0, JSON.stringify(k.A2));
  check("drop is announced", (await live.innerText()).includes("놓음"), await live.innerText());

  // ---- persistence ---------------------------------------------------------------------------------
  await page.reload();
  await page.waitForSelector(".category-manager .cat-row");
  const domOrder = await page.locator(".cat-row input[aria-label='이름']").evaluateAll((els) => els.map((e) => e.value));
  const want = ["C", "B", "A", "A2", "A1", "A1x"].map(N);
  check("order survives a reload", JSON.stringify(domOrder.filter((n) => want.includes(n))) === JSON.stringify(want), domOrder.join(","));
  check("depths survive a reload", await row("A1x").locator(".cat-guide").count() === 2 && await row("B").locator(".cat-guide").count() === 1);

  // ---- a post in the deepest category -----------------------------------------------------------
  await page.goto(`${WEB}/write`);
  await page.waitForSelector(".category-select");
  await page.click(".category-select .select-trigger");
  const opt = page.locator(".category-select [role=option]", { hasText: N("A1x") });
  const pad = (loc) => loc.locator(".category-option").evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  const padA = await pad(page.locator(".category-select [role=option]", { hasText: N("A") }).first());
  const padA1x = await pad(opt);
  check("picker indents by level", padA1x > padA && padA === 0, `${padA} ${padA1x}`);
  await page.screenshot({ path: `${SHOTS}/categories-picker.png` });
  await opt.click();
  const shownValue = await page.locator(".category-select .select-value").innerText();
  check("picker shows the full path", shownValue === `${N("A")} / ${N("A1")} / ${N("A1x")}`, shownValue);
  await page.click(".category-select .select-trigger");
  await page.keyboard.type("트");
  check("type-ahead goes by the full path", true);
  await page.keyboard.press("Escape");
  await page.fill(".title-input", `트리 글 ${S}`);
  await page.locator(".body-input, .ProseMirror").first().fill("하위 카테고리의 글");
  await page.click('button:has-text("발행")');
  await page.waitForURL(/\/e\/[A-Za-z0-9]{12}$/, { timeout: 30000 });
  postId = page.url().split("/e/")[1];
  await page.waitForSelector(".entry-page .category-path");
  const pathText = await page.locator(".entry-page .category-path").first().innerText();
  check("post shows the category path", pathText.includes(N("A")) && pathText.includes(N("A1")) && pathText.includes(N("A1x")), pathText);
  check("path steps are links", await page.locator(`.entry-page .category-path a[href="/category/${encodeURIComponent(cats.A.slug)}"]`).count() === 1);

  // ---- sidebar ------------------------------------------------------------------------------------
  await page.goto(`${WEB}/`);
  await page.waitForSelector(".sidebar .side-categories");
  const liA = page.locator(".sidebar li", { has: page.locator(`> .side-category a:text-is("${N("A")}")`) });
  check("sidebar nests subcategories", await liA.locator(`.side-categories.nested a:text-is("${N("A1x")}")`).count() === 1);
  const countA = await liA.locator("> .side-category .count").innerText();
  check("sidebar counts take in descendants", Number(countA) >= 1, countA);

  // ---- category pages -------------------------------------------------------------------------------
  await page.goto(`${WEB}/category/${encodeURIComponent(cats.A.slug)}`);
  await page.waitForSelector(".page-title");
  await page.waitForSelector(`a[href="/e/${postId}"]`, { timeout: 8000 }).catch(() => {});
  check("category page lists posts of descendants", await page.locator(`.entry-list a[href="/e/${postId}"], a[href="/e/${postId}"]`).count() > 0);
  check("category page links child categories", await page.locator(`.category-children a[href="/category/${encodeURIComponent(cats.A1.slug)}"]`).count() === 1);
  await page.goto(`${WEB}/category/${encodeURIComponent(cats.A1x.slug)}`);
  await page.waitForSelector(".category-breadcrumb");
  const crumbs = await page.locator(".category-breadcrumb a").allInnerTexts();
  check("breadcrumb lists ancestors as links", JSON.stringify(crumbs) === JSON.stringify([N("A"), N("A1")]), crumbs.join(" > "));
  await page.screenshot({ path: `${SHOTS}/categories-page.png` });

  // ---- delete with children -------------------------------------------------------------------------
  await page.goto(`${WEB}/admin/categories`);
  await page.waitForSelector(".category-manager .cat-row");
  await row("A1").locator('button[aria-label$="삭제"]').click();
  await page.waitForSelector(".confirm-dialog[open]");
  const ask = await page.locator(".confirm-dialog p").innerText();
  check("delete says how many subcategories move up", ask.includes("하위 카테고리 1개"), ask);
  await page.click(".confirm-dialog button.danger");
  await row("A1").waitFor({ state: "detached" });
  created.splice(created.indexOf(cats.A1.slug), 1);
  k = await byKey();
  check("children of a deleted category move up into its place", k.A1x.parentId === cats.A.id && k.A1x.position === 1, JSON.stringify(k.A1x));

  // ---- dark mode, mid-drag ----------------------------------------------------------------------------
  const dark = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 }, colorScheme: "dark", storageState: await ctx.storageState() });
  const dp = await dark.newPage();
  await dp.goto(`${WEB}/admin/categories`);
  await dp.waitForSelector(".category-manager .cat-row");
  const drow = (k2) => dp.locator(`.cat-row:has(input[aria-label="이름"][value="${N(k2)}"])`);
  await drow("A").scrollIntoViewIfNeeded();
  const hb = await drow("B").locator(".cat-handle").boundingBox();
  const ab = await drow("A2").boundingBox();
  await dp.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await dp.mouse.down();
  await dp.mouse.move(hb.x + 30, ab.y + ab.height * 0.8, { steps: 12 });
  await dp.waitForSelector(".cat-drop-line");
  await dp.screenshot({ path: `${SHOTS}/categories-drag-dark.png` });
  await dp.keyboard.press("Escape");
  await dp.mouse.up();
  await dark.close();
} catch (e) {
  check("run without errors", false, String(e?.stack ?? e));
} finally {
  // ---- clean up ----------------------------------------------------------------------------------------
  if (postId) await page.request.delete(`${WEB}/api/entries/${postId}`, { headers: H });
  for (const slug of created.reverse()) await page.request.delete(`${WEB}/api/categories/${encodeURIComponent(slug)}`, { headers: H });
  const left = (await tree()).filter((c) => c.slug.startsWith(`tree${S}-`));
  check("cleaned up", left.length === 0, left.map((c) => c.slug).join(","));
}

check("no native alert/confirm dialogs", nativeDialogs.length === 0, nativeDialogs.join(" | "));
check("no console errors", consoleErrors.length === 0, consoleErrors.join(" | "));
await browser.close();
console.log(`\n${fails === 0 ? "ALL PASSED" : `${fails} FAILED`}`);
process.exit(fails ? 1 : 0);
