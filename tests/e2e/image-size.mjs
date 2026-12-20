// Image sizes: drag either edge of an image in the editor (it stays centred and grows by twice the
// move, sticking to 25/33/50/67/75/100%), or use the right edge as a slider from the keyboard;
// Escape cancels a drag, Delete (or a double click) goes back to the image's own size, undo works.
// The post shows the same share of its column; on a phone a sized image is never thumb-small.
// The post is removed at the end.
// Usage: node image-size.mjs [screenshot dir]   (dev site on :3000, API on :5080)
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${typeof extra === "string" ? extra : JSON.stringify(extra)}]` : ""}`);
  if (!cond) fails++;
};
const H = { "X-Bytelog-Request": "1" };
const near = (a, b, tol = 3) => Math.abs(a - b) <= tol;

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 } });
await ctx.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("dialog", (d) => { errors.push(`native dialog: ${d.message()}`); void d.dismiss(); });
let postId = null;

// A wide photo-sized picture (wider than any column).
const FX = mkdtempSync(join(tmpdir(), "bytelog-image-size-"));
const BIG = join(FX, "wide.png");
const data = await page.evaluate(() => {
  const c = Object.assign(document.createElement("canvas"), { width: 1600, height: 800 });
  const g = c.getContext("2d");
  const grad = g.createLinearGradient(0, 0, 1600, 800);
  grad.addColorStop(0, "#2a6f97"); grad.addColorStop(1, "#e07a5f");
  g.fillStyle = grad; g.fillRect(0, 0, 1600, 800);
  return c.toDataURL("image/png").split(",")[1];
});
writeFileSync(BIG, Buffer.from(data, "base64"));

const frame = () => page.locator(".ed-image-frame").first();
const view = () => page.locator(".ed-image-view").first();
const ratio = async () => {
  const [f, v] = await Promise.all([frame().boundingBox(), view().boundingBox()]);
  return (f.width / v.width) * 100;
};
const sizeAttr = () => frame().getAttribute("data-size");
const badge = () => page.locator(".ed-size-badge");
async function dragEdge(which, dx, { finish = true } = {}) {
  await page.locator(".ed-image").first().hover();
  const h = await page.locator(`.ed-resize-${which}`).boundingBox();
  const x = h.x + h.width / 2, y = h.y + h.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 5 });
  await page.mouse.move(x + dx, y, { steps: 5 });
  if (finish) await page.mouse.up();
}

try {
  await page.goto(`${WEB}/login`);
  await page.fill('input[name="username"]', USER);
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('.auth-form button[type="submit"]');
  await page.waitForURL(`${WEB}/`, { timeout: 60000 });

  await page.goto(`${WEB}/write`);
  await page.waitForSelector(".ed-content", { timeout: 60000 });
  await page.fill(".title-input", `이미지 크기 ${Date.now().toString(36).slice(-5)}`);
  await page.locator(".ed-content").click();
  await page.setInputFiles(".ed-pick-image", BIG);
  await frame().waitFor({ timeout: 60000 });
  await page.waitForFunction(() => document.querySelector(".ed-image-frame img")?.complete, null, { timeout: 30000 });

  // ---- its own size, and the edges --------------------------------------------------------------
  check("a wide image starts at its own size, as wide as the column", (await sizeAttr()) === null && near(await ratio(), 100, 0.5), await ratio());
  await page.mouse.move(5, 5);
  const hidden = await page.locator(".ed-resize-end").evaluate((el) => getComputedStyle(el).opacity);
  await page.locator(".ed-image").first().hover();
  await page.waitForTimeout(250);
  const shown = await page.locator(".ed-resize-end").evaluate((el) => getComputedStyle(el).opacity);
  check("the edges show on the image under the pointer", shown === "1", { hidden, shown });

  // ---- dragging --------------------------------------------------------------------------------
  const col = (await view().boundingBox()).width;
  await dragEdge("end", -col * 0.24, { finish: false });
  check("while dragging, the size is shown", (await badge().innerText()).trim() === "50%", await badge().innerText().catch(() => "-"));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/image-size-drag.png` });
  await page.mouse.up();
  check("the right edge dragged in by a quarter: half, snapped to 50%", (await sizeAttr()) === "50" && near(await ratio(), 50, 0.5), { size: await sizeAttr(), ratio: await ratio() });
  const f = await frame().boundingBox(), v = await view().boundingBox();
  check("it stays centred", near(f.x - v.x, v.x + v.width - (f.x + f.width), 2), { left: f.x - v.x, right: v.x + v.width - (f.x + f.width) });
  check("the badge goes when the drag ends", (await badge().count()) === 0);

  await dragEdge("end", -col * 0.1, { finish: false });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  check("Escape cancels a drag", (await sizeAttr()) === "50", await sizeAttr());

  await dragEdge("start", col * 0.085);
  check("the left edge works the same way (50 - 17 = 33%)", (await sizeAttr()) === "33", await sizeAttr());

  // ---- the keyboard ----------------------------------------------------------------------------
  const slider = page.locator(".ed-resize-end");
  check("the right edge is a named slider", (await slider.getAttribute("role")) === "slider" && (await slider.getAttribute("aria-label")) === "이미지 크기"
    && (await slider.getAttribute("aria-valuenow")) === "33");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  check("→ adds 5%", (await sizeAttr()) === "38" && (await badge().innerText()).trim() === "38%", await sizeAttr());
  await page.keyboard.press("Shift+ArrowLeft");
  check("Shift+← takes 1%", (await sizeAttr()) === "37", await sizeAttr());
  await page.keyboard.press("Home");
  check("Home: the smallest (10%)", (await sizeAttr()) === "10" && near(await ratio(), 10, 0.5), await sizeAttr());
  await page.keyboard.press("End");
  check("End: the whole column", (await sizeAttr()) === "100", await sizeAttr());
  await page.keyboard.press("Delete");
  check("Delete: its own size again", (await sizeAttr()) === null && (await badge().innerText()).trim() === "원래 크기");
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  check("undo brings the size back", (await sizeAttr()) === "100", await sizeAttr());
  await page.keyboard.press("Shift+ArrowLeft");
  for (let k = 0; k < 11; k++) await page.keyboard.press("ArrowLeft");
  check("down to 44%", (await sizeAttr()) === "44", await sizeAttr());

  await page.locator(".ed-resize-start").dblclick();
  check("a double click on an edge: its own size", (await sizeAttr()) === null);
  await dragEdge("end", -col * 0.165);
  check("dragged again to 67%", (await sizeAttr()) === "67", await sizeAttr());

  // ---- saved, shown in the post ------------------------------------------------------------------
  await page.locator(".ed-image .ed-caption").click();
  await page.keyboard.type("크기를 줄인 그림");
  await page.keyboard.press("Control+Enter");
  await page.keyboard.type("그림 아래 본문 문단입니다.");
  await page.click('.composer button[type="submit"]');
  await page.waitForURL(/\/e\/[A-Za-z0-9]{12}$/, { timeout: 60000 });
  postId = page.url().split("/").pop();
  const entry = (await (await page.request.get(`${WEB}/api/entries/${postId}`)).json()).entry;
  const img = JSON.parse(entry.body).rows.flatMap((r) => r.blocks).find((b) => b.type === "image");
  check("saved: size 67", img?.size === 67, img);

  const pimg = page.locator(".doc-image[data-size='67'] img");
  await pimg.waitFor({ timeout: 30000 });
  const shareOf = async (p) => p.locator(".doc-image").first().evaluate((fig) => {
    const i = fig.querySelector("img"), b = fig.querySelector(".doc-image-button") ?? fig;
    return (i.getBoundingClientRect().width / b.getBoundingClientRect().width) * 100;
  });
  check("the post shows it at 67% of the column", near(await shareOf(page), 67, 0.5), await shareOf(page));
  const pb = await pimg.boundingBox(), pf = await page.locator(".doc-image").first().boundingBox();
  check("centred in the post", near(pb.x - pf.x, pf.x + pf.width - (pb.x + pb.width), 2));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/image-size-post.png` });

  // ---- back in the editor --------------------------------------------------------------------------
  await page.goto(`${WEB}/e/${postId}/edit`);
  await frame().waitFor({ timeout: 60000 });
  check("editing again: the size is kept", (await sizeAttr()) === "67" && near(await ratio(), 67, 0.5));

  // ---- a phone -----------------------------------------------------------------------------------
  const phone = await browser.newContext({ locale: "ko-KR", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
  const pp = await phone.newPage();
  // A small size on a phone: 20% of a 350px column would be 70px; it is shown at least 12rem.
  const put = await page.request.put(`${WEB}/api/entries/${postId}`, { headers: H, data: {
    title: entry.title, visibility: entry.visibility, format: "doc", body: entry.body.replace('"size":67', '"size":20'), fileIds: [img.file.id],
  } });
  check("the size can be changed through the API (20%)", put.ok(), `${put.status()} ${await put.text()}`);
  await pp.goto(`${WEB}/e/${postId}`);
  await pp.locator(".doc-image img").waitFor({ timeout: 60000 });
  const phoneImg = await pp.locator(".doc-image img").boundingBox();
  const phoneSize = await pp.locator(".doc-image").getAttribute("data-size");
  check("phone: a sized image is never thumb-small", phoneImg.width >= 190, { phoneSize, w: phoneImg.width });
  if (SHOTS) await pp.screenshot({ path: `${SHOTS}/image-size-phone.png` });
  await phone.close();
} finally {
  if (postId) await page.request.delete(`${WEB}/api/entries/${postId}`, { headers: H }).catch(() => {});
  check("no page errors", errors.length === 0, errors.slice(0, 3));
  await browser.close();
}

console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
