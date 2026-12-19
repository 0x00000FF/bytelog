// The block editor for posts (frontend/src/components/editor): typing and keys, rows and moving
// blocks (real mouse), tall blocks, tables, images, videos, code (written and embedded), files
// with SHA-256 and archive listings, citations, equations, placeholder text, link cards,
// thumbnails, save → reload, protected posts, legacy text posts, drafts. Cleans up after itself.
//
//   node editor.mjs [screenshot-dir]      (dev site on :3000, API on :5080; ONLY=name,name runs some sections)
//
// The API reaches the outside world through a stand-in this test serves on 127.0.0.1:4599; start
// it (Development) with CodeEmbeds__GitHubApi=http://127.0.0.1:4599 CodeEmbeds__GitHubRaw=http://127.0.0.1:4599/raw
// YouTube__ApiBase=http://127.0.0.1:4599/youtube/v3 LinkPreviews__YouTubeThumbs=http://127.0.0.1:4599
import { chromium } from "playwright-core";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2] ?? "screenshots";
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
const PIXEL = fileURLToPath(new URL("./pixel.png", import.meta.url));
const STAND_IN = 4599;
mkdirSync(SHOTS, { recursive: true });

let fails = 0, passes = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${typeof extra === "string" ? extra : JSON.stringify(extra)}]` : ""}`);
  if (cond) passes++; else fails++;
};
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

// ---- fixtures ------------------------------------------------------------------------------------
const FX = mkdtempSync(join(tmpdir(), "bytelog-editor-"));
mkdirSync(join(FX, "zip", "docs"), { recursive: true });
writeFileSync(join(FX, "zip", "readme.txt"), "hello\n");
writeFileSync(join(FX, "zip", "docs", "guide.md"), "# guide\n");
execFileSync("zip", ["-qr", join(FX, "bundle.zip"), "."], { cwd: join(FX, "zip"), env: { ...process.env } });
const ZIP = join(FX, "bundle.zip");
const CODE_FILE = join(FX, "sample.py");
writeFileSync(CODE_FILE, Array.from({ length: 12 }, (_, i) => `def f${i + 1}():\n    return ${i + 1}`).join("\n") + "\n");
const DEMO_TS = Array.from({ length: 20 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join("\n") + "\n";
// A new commit each run: the API keeps fetched files by commit.
const DEMO_SHA = createHash("sha1").update(String(Date.now() + Math.random())).digest("hex");
const DEMO_BRANCH = `e2e-${Date.now().toString(36)}`;
// Video ids the YouTube stand-in answers with (11 characters, like YouTube's).
const YT_RUN = Date.now().toString(36).slice(-5);
const YT_IDS = Array.from({ length: 15 }, (_, i) => `e2e${YT_RUN}${String(i).padStart(3, "0")}`.slice(0, 11));

// A stand-in on 127.0.0.1 for the outside world: a page with Open Graph tags, and GitHub's API
// and raw files (the API is pointed here by its Development settings).
const PNG = readFileSync(PIXEL);
const standIn = createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${STAND_IN}`);
  if (url.pathname === "/og.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>Stand-in</title>
      <meta property="og:title" content="편집기 시험 페이지"><meta property="og:description" content="링크 카드 설명">
      <meta property="og:site_name" content="Stand-in Site"><meta property="og:image" content="http://127.0.0.1:${STAND_IN}/og.png">
      </head><body>hi</body></html>`);
    return;
  }
  if (url.pathname === "/og.png") { res.writeHead(200, { "content-type": "image/png" }); res.end(PNG); return; }
  // YouTube Data API v3 (search.list, videos.list) and its thumbnails.
  if (url.pathname === "/youtube/v3/search") {
    const second = url.searchParams.get("pageToken") === "P2";
    const ids = second ? YT_IDS.slice(12) : YT_IDS.slice(0, 12);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      ...(second ? {} : { nextPageToken: "P2" }),
      items: ids.map((id, i) => ({ id: { videoId: id }, snippet: { title: `편집기 영상 ${id.slice(-2)} &amp; 시험`, channelTitle: "스탠드인 채널", publishedAt: `2024-0${(i % 9) + 1}-15T10:00:00Z` } })),
    }));
    return;
  }
  if (url.pathname === "/youtube/v3/videos") {
    const ids = (url.searchParams.get("id") ?? "").split(",").filter(Boolean);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ items: ids.map((id, i) => ({ id, contentDetails: { duration: `PT3M${String(20 + i).padStart(2, "0")}S` }, statistics: { viewCount: String(12345 * (i + 1)) } })) }));
    return;
  }
  if (/^\/vi\/[^/]+\/(hq|mq)default\.jpg$/.test(url.pathname)) { res.writeHead(200, { "content-type": "image/png" }); res.end(PNG); return; }
  // GitHub's API (refs → commit) and raw files, as the API asks for them.
  const json = (v) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
  if (url.pathname === `/repos/e2e/demo/git/matching-refs/heads/${DEMO_BRANCH}`) return json([{ ref: `refs/heads/${DEMO_BRANCH}`, object: { sha: DEMO_SHA, type: "commit" } }]);
  if (url.pathname.startsWith("/repos/e2e/demo/git/matching-refs/")) return json([]);
  if (url.pathname.startsWith("/repos/e2e/demo/commits/")) { res.writeHead(200, { "content-type": "text/plain" }); res.end(DEMO_SHA); return; }
  if (url.pathname === `/raw/e2e/demo/${DEMO_SHA}/src/demo.ts`) { res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }); res.end(DEMO_TS); return; }
  res.writeHead(404); res.end();
});
await new Promise((r) => standIn.listen(STAND_IN, "127.0.0.1", r));

// ---- browser ---------------------------------------------------------------------------------------
const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1200, height: 900 } });
const page = await ctx.newPage();
const consoleErrors = [];
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
page.on("pageerror", (e) => consoleErrors.push(String(e)));
page.on("dialog", (d) => { consoleErrors.push(`native dialog: ${d.message()}`); void d.dismiss(); });
/** Uploads the page made: { id, encrypted }. */
const uploads = [];
page.on("response", async (r) => {
  if (r.request().method() !== "POST" || !/\/api\/files(\?|$)/.test(r.url()) || !r.ok()) return;
  try { uploads.push({ id: (await r.json()).id, encrypted: r.url().includes("encrypted=true") }); } catch { /* not JSON */ }
});

const H = { "X-Bytelog-Request": "1" };
const created = [];
const apiEntry = async (id) => (await (await page.request.get(`${WEB}/api/entries/${id}`)).json()).entry;
const docOf = async (id) => JSON.parse((await apiEntry(id)).body);
const blocks = (doc) => doc.rows.flatMap((r) => r.blocks);
const textOf = (b) => (b.text ?? []).map((x) => x.t ?? "").join("");

const ed = () => page.locator(".ed-content");
const block = (text) => page.locator(".ed-row > [data-block]", { hasText: text });
const blockCount = () => page.locator(".ed-row > [data-block]").count();
async function newPost(title) {
  await page.goto(`${WEB}/write`);
  await page.waitForSelector(".ed-content", { timeout: 60000 });
  if (title) await page.fill(".title-input", title);
}
async function publish() {
  await page.click('.composer button[type="submit"]');
  await page.waitForURL(/\/e\/[A-Za-z0-9]{12}$/, { timeout: 60000 });
  const id = page.url().split("/").pop();
  created.push(id);
  return id;
}
async function openEdit(id, password) {
  await page.goto(`${WEB}/e/${id}/edit`);
  if (password) {
    await page.waitForSelector('.unlock input[type="password"]', { timeout: 30000 });
    await page.fill('.unlock input[type="password"]', password);
    await page.click('.unlock button[type="submit"]');
  }
  await page.waitForSelector(".ed-content", { timeout: 60000 });
}
const idle = () => page.waitForFunction(() => !document.querySelector(".ed-upload") && !document.querySelector(".ed-busy"), null, { timeout: 60000 });
/** A block by its text, or by a selector (".ed-image"). */
const target = (t) => (t.startsWith(".") ? page.locator(`.ed-row > ${t}`) : block(t)).first();
async function openMenu(text) {
  await target(text).hover();
  await page.locator(".ed-handle").click();
  await page.waitForSelector(".ed-menu");
}
async function menu(text, item) {
  await openMenu(text);
  await page.locator(".ed-menu-item", { hasText: item }).click();
}
async function slash(query) {
  await page.keyboard.type(`/${query}`);
  await page.waitForSelector(".ed-slash");
  await page.keyboard.press("Enter");
}
async function dragHandle(text, to) {
  await target(text).hover();
  const h = await page.locator(".ed-handle").boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + 25, h.y - 15, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}
const run = (name) => !ONLY || ONLY.has(name);

// ---- login ----------------------------------------------------------------------------------------
await page.goto(`${WEB}/login`);
await page.fill('input[name="username"]', USER);
await page.fill('input[type="password"]', PASSWORD);
await page.click('.auth-form button[type="submit"]');
await page.waitForURL(`${WEB}/`, { timeout: 60000 });

// ---- keys: Enter, Ctrl+Enter, Backspace, Ctrl+↑/↓, Alt+Shift+↑ --------------------------------------
if (run("keys")) {
  await newPost("편집기 키");
  await ed().click();
  await page.keyboard.type("첫 줄");
  await page.keyboard.press("Enter");
  await page.keyboard.type("둘째 줄");
  check("Enter is a line break inside the block", (await blockCount()) === 1 && (await page.locator(".ed-paragraph br").count()) >= 1);
  await page.keyboard.press("Control+Enter");
  await page.keyboard.type("새 블록");
  check("Ctrl+Enter starts a new block", (await blockCount()) === 2);
  await page.keyboard.press("Control+Enter");
  check("a third, empty block", (await blockCount()) === 3);
  await page.keyboard.press("Backspace");
  await page.keyboard.type("!");
  check("Backspace in an empty block deletes it and the caret goes to the previous block's end",
    (await blockCount()) === 2 && (await block("새 블록!").count()) === 1);
  await page.keyboard.press("Control+ArrowUp");
  await page.keyboard.type("^");
  check("Ctrl+↑ goes to the previous block (its start)", (await page.locator(".ed-paragraph").first().innerText()).startsWith("^첫 줄"));
  await page.keyboard.press("Control+ArrowDown");
  await page.keyboard.type("$");
  check("Ctrl+↓ goes to the next block (its end)", (await page.locator(".ed-paragraph").nth(1).innerText()) === "새 블록!$");
  await page.keyboard.press("Alt+Shift+ArrowUp");
  check("Alt+Shift+↑ moves the block up", (await page.locator(".ed-paragraph").first().innerText()) === "새 블록!$");
  await page.keyboard.press("Control+z");
  check("undo puts it back", (await page.locator(".ed-paragraph").first().innerText()).startsWith("^첫 줄"));
  await page.keyboard.press("Control+Shift+z");
  check("redo moves it again", (await page.locator(".ed-paragraph").first().innerText()) === "새 블록!$");
  // The block being worked on is highlighted, and only that one.
  const active = () => page.locator(".ed-row > .ed-active").evaluateAll((els) => els.map((e) => e.textContent));
  await page.locator(".ed-paragraph").nth(1).click();
  check("the clicked block is highlighted, only it", JSON.stringify(await active()) === JSON.stringify([await page.locator(".ed-paragraph").nth(1).textContent()]), await active());
  await page.keyboard.press("Control+ArrowUp");
  check("the highlight follows Ctrl+↑", JSON.stringify(await active()) === JSON.stringify([await page.locator(".ed-paragraph").first().textContent()]));
  await page.click(".title-input");
  check("leaving the editor clears the highlight", (await active()).length === 0);
  await page.locator(".ed-paragraph").first().click();
  // Marks
  await page.keyboard.press("Control+ArrowDown");
  await page.keyboard.press("Control+Enter");
  await page.keyboard.press("Control+b");
  await page.keyboard.type("굵게");
  await page.keyboard.press("Control+b");
  await page.keyboard.type(" 보통");
  check("Ctrl+B toggles bold", (await page.locator(".ed-paragraph strong").innerText()) === "굵게");
  const id = await publish();
  const doc = await docOf(id);
  check("saved as a document", (await apiEntry(id)).format === "doc" && blocks(doc).length === 3, blocks(doc).length);
  check("line break and marks saved", JSON.stringify(blocks(doc)[1].text).includes('{"br":true}') && blocks(doc)[2].text[0].b === true);
}

// ---- rows: drag beside (real mouse), tall block, stacking, keyboard alternative ------------------------
if (run("rows")) {
  await newPost("편집기 줄과 칸");
  await ed().click();
  await page.setInputFiles(".ed-pick-image", PIXEL);
  await idle();
  check("picking an image makes an image block", (await page.locator(".ed-row > .ed-image img").count()) === 1);
  await page.locator(".ed-image .ed-caption").click();
  for (const t of ["P1", "P2", "P3"]) { await page.keyboard.press("Control+Enter"); await page.keyboard.type(t); }
  // drag P1 beside the image, to its right
  const img = await page.locator(".ed-row > .ed-image").boundingBox();
  await dragHandle("P1", { x: img.x + img.width - 8, y: img.y + img.height / 2 });
  const rowOf = (t) => block(t).first().evaluate((el) => [...el.parentElement.children].map((c) => c.textContent.trim().slice(0, 2)));
  check("dragging with the mouse puts a block beside another", (await page.locator(".ed-row").first().locator("> [data-block]").count()) === 2, await rowOf("P1"));
  // make the image two rows tall (block menu), P2 lands beside it
  await menu(".ed-image", "아래 행까지 차지");
  const p2 = await block("P2").boundingBox(), p1 = await block("P1").boundingBox(), image = await page.locator(".ed-row > .ed-image").boundingBox();
  check("a tall block: the next row flows into the free column", Math.abs(p2.x - p1.x) < 2 && p2.y > p1.y && p2.y < image.y + image.height + 40, { p1, p2, image });
  // drag P3 into the stack below P2 (beside the tall image)
  await dragHandle("P3", { x: p2.x + p2.width / 2, y: p2.y + p2.height - 2 });
  const p3 = await block("P3").boundingBox();
  check("a block dropped beside a tall block joins its free column", Math.abs(p3.x - p1.x) < 2, { p1, p3 });
  // keyboard alternative: block menu "한 줄 따로 쓰기" then "앞 블록 옆에 놓기"
  await menu("P3", "한 줄 따로 쓰기");
  const p3b = await block("P3").boundingBox();
  check("block menu: out to a row of its own", p3b.x < p1.x - 50, p3b);
  await menu("P3", "위로 이동");
  check("block menu: move up", (await page.locator(".ed-row > [data-block]").first().innerText()).includes("P3"));
  await page.keyboard.press("Alt+Shift+ArrowDown");
  const id = await publish();
  const doc = await docOf(id);
  check("tall image with two paragraphs beside it is saved", JSON.stringify(doc.rows.slice(0, 3).map((r) => [r.blocks.map((b) => b.type), r.spans ?? null]))
    === JSON.stringify([[["image", "paragraph"], [2, 1]], [["paragraph"], null], [["paragraph"], null]]),
    doc.rows.map((r) => [r.blocks.map((b) => b.type), r.spans ?? null]));
  await openEdit(id);
  const again = { image: await page.locator(".ed-row > .ed-image").boundingBox(), p1: await block("P1").boundingBox(), p2: await block("P2").boundingBox() };
  check("the same layout comes back in the editor", Math.abs(again.p1.x - again.p2.x) < 2 && again.p1.x > again.image.x + again.image.width - 5, again);
  await page.click('.composer button[type="submit"]');
  await page.waitForURL(`${WEB}/e/${id}`, { timeout: 60000 });
  check("save → reload → the same document", JSON.stringify(await docOf(id)) === JSON.stringify(doc));
  await page.screenshot({ path: `${SHOTS}/editor-rows-post.png`, fullPage: true });
}

// ---- media, code, files, citations, equations ----------------------------------------------------------
if (run("blocks")) {
  await newPost("편집기 블록들");
  await ed().click();
  await page.keyboard.type("문장 하나");
  // citation A at the end of the first paragraph
  await page.click('.ed-tool[aria-label="인용 표시"]');
  await page.fill('.ed-cite-form input[aria-label="제목"]', "자료 A");
  await page.fill('.ed-cite-form input[aria-label="URL"]', "https://a.example/");
  await page.click('.ed-cite-form button[data-submit]');
  await page.keyboard.press("Control+Enter");
  await page.keyboard.type("두 번째 문단");
  await page.click('.ed-tool[aria-label="인용 표시"]');
  await page.click(".ed-cite-popover .link-button");
  await page.fill('.ed-cite-form input[aria-label="제목"]', "자료 B");
  await page.click('.ed-cite-form button[data-submit]');
  const nums = () => page.locator(".ed-content sup.ed-cite").evaluateAll((els) => els.map((e) => e.getAttribute("data-n")));
  check("citations are numbered in reading order", JSON.stringify(await nums()) === '["1","2"]', await nums());
  await page.keyboard.press("Alt+Shift+ArrowUp");
  check("moving a block renumbers its citations", JSON.stringify(await nums()) === '["1","2"]'
    && (await page.locator(".ed-ref").first().locator(".ed-ref-title").innerText()) === "자료 B");
  // the existing reference cited again, at the end of the (now first) block
  await block("두 번째 문단").locator("text=두 번째").click();
  await page.keyboard.press("End");
  await page.click('.ed-tool[aria-label="인용 표시"]');
  await page.locator(".ed-cite-list li", { hasText: "자료 A" }).click();
  check("citing an existing reference reuses its number", JSON.stringify(await nums()) === '["1","2","2"]', await nums());
  check("the reference list is numbered live", JSON.stringify(await page.locator(".ed-ref-n").allInnerTexts()) === '["1","2"]');
  check("the reference list is read-only (no add button, no fields)", (await page.locator(".ed-refs input, .ed-refs textarea").count()) === 0
    && (await page.getByText("레퍼런스 추가").count()) === 0);
  // a citation opens its source: edit it there
  await page.locator(".ed-content sup.ed-cite").first().click();
  await page.waitForSelector(".ed-ref-popover");
  await page.locator('.ed-ref-popover input[aria-label="제목"]').fill("자료 B (고침)");
  await page.keyboard.press("Escape");
  check("a citation's popover edits its source", (await page.locator(".ed-ref").first().locator(".ed-ref-title").innerText()) === "자료 B (고침)");
  await page.locator(".ed-ref").nth(1).locator(".ed-ref-back .link-button").first().click();
  check("the list links back to the citation", await page.evaluate(() => document.querySelector(".ed-content .ProseMirror-selectednode")?.matches("sup.ed-cite") ?? false));
  // remove B's only citation: B leaves the list; undo brings it back
  await page.locator(".ed-content sup.ed-cite").first().click();
  await page.waitForSelector(".ed-ref-popover");
  await page.locator(".ed-ref-popover button", { hasText: "이 인용 삭제" }).click();
  check("removing the last citation removes its reference", (await page.locator(".ed-ref").count()) === 1);
  await page.keyboard.press("Control+z");
  check("undo restores the citation and the reference", (await page.locator(".ed-ref").count()) === 2 && (await page.locator(".ed-content sup.ed-cite").count()) === 3);

  // code block: language, highlighting, Tab
  await page.keyboard.press("Control+ArrowDown");
  await page.keyboard.press("Control+Enter");
  await slash("코드");
  await page.keyboard.type("const answer = 42;");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.type("return answer;");
  await page.click(".ed-code-lang .select-trigger");
  await page.locator(".ed-code-lang [role=option]", { hasText: "TypeScript" }).click();
  check("code is highlighted live (Visual Studio classes)", (await page.locator(".ed-code-block .hljs-keyword").count()) >= 2);

  // YouTube URL pasted alone in an empty block → embed
  await page.locator(".ed-code-block pre").click();
  await page.keyboard.press("Control+Enter");
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "https://youtu.be/dQw4w9WgXcQ");
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  // the player where the site's CSP allows it (no URL under it), else a card linking to the video
  await page.waitForSelector(".ed-video .ed-embed-card, .ed-video .ed-embed-player");
  check("a pasted YouTube URL becomes a video embed", (await page.locator('.ed-video iframe[src*="dQw4w9WgXcQ"], .ed-video .ed-embed-card .doc-video-link[href*="dQw4w9WgXcQ"]').count()) === 1
    && (await page.locator(".ed-video .ed-embed-player .doc-video-link").count()) === 0);

  // a zip: SHA-256 shown, listing in the browser
  await page.locator(".ed-video .ed-caption").click();
  await page.click('.ed-tool[aria-label="파일"]').catch(() => {});
  await page.setInputFiles(".ed-pick-file", ZIP);
  await idle();
  const shown = (await page.locator(".ed-file .doc-file-sha code").innerText()).trim();
  check("an attached file shows its SHA-256", shown === sha256(readFileSync(ZIP)), shown);
  await page.locator(".ed-file .doc-file-toggle").click();
  await page.waitForSelector(".ed-file .doc-archive-tree");
  const tree = await page.locator(".ed-file .doc-archive").innerText();
  check("a zip's listing is read in the browser", tree.includes("readme.txt") && tree.includes("docs"), tree);

  // equations: live preview, errors in place, numbering (block by block down to the file, then a new block)
  await page.locator(".ed-code-block pre").click();
  await page.keyboard.press("Control+ArrowDown");
  await page.keyboard.press("Control+ArrowDown");
  check("Ctrl+↓ selects a file block", (await page.locator(".ed-row > .ed-file.ProseMirror-selectednode").count()) === 1);
  await page.keyboard.press("Control+Enter");
  await page.keyboard.type("$$");
  const tex = page.locator(".ed-math textarea").last();
  await tex.waitFor();
  await tex.type("\\frac{a}{b}");
  await page.waitForSelector(".ed-math .katex");
  check("an equation renders live", (await page.locator(".ed-math .katex").count()) >= 1);
  await tex.fill("\\frac{a");
  await page.waitForSelector(".ed-math-error");
  check("a TeX error shows in place", (await page.locator(".ed-math-error").count()) === 1);
  await tex.fill("E = mc^2");
  await page.locator(".ed-math").last().locator('input[type="checkbox"]').check();
  await tex.press("Control+Enter");
  await page.keyboard.type("$$");
  const tex2 = page.locator(".ed-math textarea").last();
  await tex2.waitFor();
  await tex2.type("a^2 + b^2 = c^2");
  await page.locator(".ed-math").last().locator('input[type="checkbox"]').check();
  const eqNums = () => page.locator(".ed-math .doc-math-number").allInnerTexts();
  await page.waitForFunction(() => document.querySelectorAll(".ed-math .doc-math-number").length === 2, null, { timeout: 5000 }).catch(() => {});
  check("numbered equations get (1), (2)", JSON.stringify(await eqNums()) === '["(1)","(2)"]', await eqNums());
  await tex2.press("Alt+Shift+ArrowUp").catch(() => {});
  await menu("a^2", "위로 이동").catch(() => {});
  check("equation numbers follow a move", JSON.stringify(await eqNums()) === '["(1)","(2)"]'
    && (await page.locator(".ed-math textarea").first().inputValue()).startsWith("a^2"), await eqNums());

  // image with alt text and a caption (numbered)
  await page.locator(".ed-math").last().click();
  await page.setInputFiles(".ed-pick-image", PIXEL);
  await idle();
  await page.locator(".ed-image .ed-alt").fill("그라디언트");
  await page.locator(".ed-image .ed-caption").click();
  await page.keyboard.type("그라디언트 그림");
  check("a caption gets its label before the text (그림 1.)", (await page.locator(".ed-image .ed-caption").getAttribute("data-label")) === "그림 1."
    && (await page.locator(".ed-image .ed-caption").innerText()) === "그라디언트 그림");
  const capBelow = async (sel) => { const b = await page.locator(`${sel} .ed-caption`).boundingBox(); const m = await page.locator(`${sel} > .ed-nv`).boundingBox(); return b.y >= m.y + m.height - 2; };
  check("image and code captions sit below the block", (await capBelow(".ed-row > .ed-image")) && (await capBelow(".ed-row > .ed-code-block")));
  await page.locator(".ed-code-block .ed-caption").click();
  check("an empty caption shows the number it will get (코드 1.)", (await page.locator(".ed-code-block .ed-caption").getAttribute("data-label")) === "코드 1.");

  await page.screenshot({ path: `${SHOTS}/editor-blocks.png`, fullPage: true });
  const id = await publish();
  const doc = await docOf(id);
  const kinds = blocks(doc).map((b) => b.type);
  check("all blocks saved", ["paragraph", "code", "video", "file", "math", "image"].every((k) => kinds.includes(k)), kinds);
  const code = blocks(doc).find((b) => b.type === "code");
  check("code saved with language and the Tab's spaces", code.language === "typescript" && code.code === "const answer = 42;\n  return answer;", code);
  const file = blocks(doc).find((b) => b.type === "file");
  check("file block keeps its hash and listing", file.file.sha256 === sha256(readFileSync(ZIP)) && file.archive.format === "zip"
    && file.archive.entries.some((e) => e.path === "docs/guide.md"), file.archive);
  check("references saved in order of first citation", doc.refs.length === 2);
  const image = blocks(doc).find((b) => b.type === "image");
  check("image saved with alt, caption and size", image.alt === "그라디언트" && textOf({ text: image.caption }) === "그라디언트 그림" && image.width === 160);
  check("equations saved numbered", blocks(doc).filter((b) => b.type === "math" && b.numbered).length === 2);
  await openEdit(id);
  await page.click('.composer button[type="submit"]');
  await page.waitForURL(`${WEB}/e/${id}`, { timeout: 60000 });
  check("save → reload → the same document (all blocks)", JSON.stringify(await docOf(id)) === JSON.stringify(doc));
}

// ---- publishing rule, thumbnails, video posters ----------------------------------------------------------
if (run("thumbs")) {
  await newPost("썸네일 시험");
  await ed().click();
  check("an empty body can't be published", await page.locator('.composer button[type="submit"]').isDisabled()
    && (await page.locator(".publish-blocked").count()) === 1);
  await page.setInputFiles(".ed-pick-image", [PIXEL, PIXEL]);
  await idle();
  const imgs = page.locator(".ed-row > .ed-image");
  check("two images", (await imgs.count()) === 2);
  check("the first image is the default thumbnail", (await imgs.nth(0).getAttribute("data-thumb")) === "썸네일 · 기본" && !(await imgs.nth(1).getAttribute("data-thumb")));
  check("two images and no text can't be published", await page.locator('.composer button[type="submit"]').isDisabled());
  await page.locator(".ed-row > .ed-image .ed-caption").nth(1).click();
  await page.keyboard.press("Control+Enter");
  await page.keyboard.type("사진 두 장");
  check("with some text it can", !(await page.locator('.composer button[type="submit"]').isDisabled()));
  await imgs.nth(1).hover();
  await page.locator(".ed-handle").click();
  await page.locator(".ed-menu-item", { hasText: "썸네일로 지정" }).click();
  check("choosing another image moves the mark", (await imgs.nth(1).getAttribute("data-thumb")) === "썸네일" && !(await imgs.nth(0).getAttribute("data-thumb")));
  await ed().click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press("Control+End").catch(() => {});
  const id = await publish();
  const doc = await docOf(id);
  check("the chosen thumbnail is saved", doc.thumbnail === blocks(doc)[1].id);
  await openEdit(id);
  await page.locator(".ed-row > .ed-image").nth(1).hover();
  await page.locator(".ed-handle").click();
  await page.locator(".ed-menu-item", { hasText: "삭제" }).click();
  check("deleting the chosen one falls back to the first image", (await page.locator(".ed-row > .ed-image").first().getAttribute("data-thumb")) === "썸네일 · 기본");
  await page.click('.composer button[type="submit"]');
  await page.waitForURL(`${WEB}/e/${id}`, { timeout: 60000 });
  check("…and the saved document has no thumbnail any more", (await docOf(id)).thumbnail === undefined);

  // a video upload gets a poster; a video-only post's thumbnail is that video
  const webm = await page.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = 320; c.height = 180;
    const g = c.getContext("2d");
    const rec = new MediaRecorder(c.captureStream(25), { mimeType: "video/webm" });
    const chunks = []; rec.ondataavailable = (e) => chunks.push(e.data);
    rec.start(100);
    for (let i = 0; i < 40; i++) { g.fillStyle = `hsl(${i * 9}, 70%, 50%)`; g.fillRect(0, 0, 320, 180); await new Promise((r) => setTimeout(r, 40)); }
    rec.stop(); await new Promise((r) => (rec.onstop = r));
    const buf = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let s = ""; for (const b of buf) s += String.fromCharCode(b);
    return btoa(s);
  });
  await newPost("영상만");
  await ed().click();
  await page.click('.ed-tool[aria-label="동영상"]');
  await page.locator(".ed-video-insert .ed-tab-action").click();
  await page.setInputFiles(".ed-pick-video", { name: "clip.webm", mimeType: "video/webm", buffer: Buffer.from(webm, "base64") });
  await idle();
  await page.waitForFunction(() => document.querySelector(".ed-video video")?.getAttribute("poster"), null, { timeout: 30000 }).catch(() => {});
  check("a video upload gets a poster", !!(await page.locator(".ed-video video").getAttribute("poster")));
  check("a video-only post: the video is the thumbnail", (await page.locator(".ed-row > .ed-video").getAttribute("data-thumb")) === "썸네일 · 기본");
  const vid = await publish();
  const vdoc = await docOf(vid);
  const v = blocks(vdoc)[0];
  check("…saved with its poster (and its hash)", v.type === "video" && /^[0-9a-f]{64}$/.test(v.poster?.file?.sha256 ?? ""), v.poster);
}

// ---- protected post: encrypted round trip ------------------------------------------------------------------
if (run("protected")) {
  await newPost("보호된 블록 글");
  await page.click('label:has-text("보호됨")');
  uploads.length = 0;
  await ed().click();
  await page.keyboard.type("암호화될 본문");
  await page.setInputFiles(".ed-pick-image", PIXEL);
  await idle();
  await page.setInputFiles(".ed-pick-file", ZIP);
  await idle();
  const shownSha = (await page.locator(".ed-file .doc-file-sha code").innerText()).trim();
  check("a protected post's file shows the original's SHA-256", shownSha === sha256(readFileSync(ZIP)));
  await page.fill('.password-box input[placeholder="비밀번호"]', "블록비밀번호2026");
  await page.fill('input[placeholder="비밀번호 확인"]', "블록비밀번호2026");
  const id = await publish();
  const entry = await apiEntry(id);
  check("protected doc post: nothing readable on the server", entry.body === "" && entry.protection && !JSON.stringify(entry).includes("암호화될"));
  const raws = await Promise.all(uploads.map(async (u) => sha256(Buffer.from(await (await page.request.get(`${WEB}/api/files/${u.id}`)).body()))));
  check("its files are uploaded and stored encrypted", uploads.length === 2 && uploads.every((u) => u.encrypted)
    && !raws.includes(sha256(readFileSync(ZIP))) && !raws.includes(sha256(PNG)), uploads);
  await openEdit(id, "블록비밀번호2026");
  check("the editor opens the decrypted document", (await page.locator(".ed-paragraph").first().innerText()) === "암호화될 본문");
  await page.waitForSelector('.ed-image img[src^="blob:"]', { timeout: 30000 });
  check("its image is decrypted in the editor", true);
  await page.keyboard.press("Control+End").catch(() => {});
  await page.locator(".ed-paragraph").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" (고침)");
  await page.click('.composer button[type="submit"]');
  await page.waitForURL(`${WEB}/e/${id}`, { timeout: 60000 });
  await openEdit(id, "블록비밀번호2026");
  check("an edit survives the encrypted round trip", (await page.locator(".ed-paragraph").first().innerText()) === "암호화될 본문 (고침)");
}

// ---- a legacy text post opens converted and saves as a document ---------------------------------------------
if (run("legacy")) {
  const up = await (await page.request.post(`${WEB}/api/files`, { headers: H, multipart: { file: { name: "old.png", mimeType: "image/png", buffer: PNG } } })).json();
  const res = await page.request.post(`${WEB}/api/entries`, {
    headers: H,
    data: {
      visibility: "public", title: "옛 글", format: "text", body: "옛 문단 하나\n둘째 줄\n\n옛 문단 둘", tags: [], fileIds: [up.id],
      references: [{ kind: "web", title: "옛 레퍼런스", url: "https://old.example/" }],
    },
  });
  const { id } = await res.json();
  created.push(id);
  check("a legacy text post exists", (await apiEntry(id)).format !== "doc");
  await openEdit(id);
  check("its paragraphs open as blocks", (await page.locator(".ed-paragraph").count()) === 2);
  check("its attachment becomes an image block", (await page.locator(".ed-row > .ed-image").count()) === 1);
  check("its references open in the list (uncited)", (await page.locator(".ed-ref.uncited .ed-ref-title").first().innerText()) === "옛 레퍼런스");
  await page.locator(".ed-paragraph").first().click();
  await page.keyboard.press("End");
  await page.click('.ed-tool[aria-label="인용 표시"]');
  await page.locator(".ed-cite-list li", { hasText: "옛 레퍼런스" }).click();
  check("an old reference can be cited from the text", (await page.locator(".ed-ref:not(.uncited) .ed-ref-title").first().innerText()) === "옛 레퍼런스");
  await idle();
  await page.click('.composer button[type="submit"]');
  await page.waitForURL(`${WEB}/e/${id}`, { timeout: 60000 });
  const e = await apiEntry(id);
  const doc = JSON.parse(e.body);
  check("saved as format doc", e.format === "doc");
  check("…with paragraphs, the image (hashed now) and the reference", blocks(doc).length === 3 && blocks(doc)[2].file.sha256 === sha256(PNG)
    && doc.refs[0].url === "https://old.example/", doc);
}

// ---- drafts: autosave and restore ----------------------------------------------------------------------
if (run("drafts")) {
  await newPost("블록 임시저장");
  await ed().click();
  await page.keyboard.type("아직 쓰는 블록");
  await page.keyboard.press("Control+Enter");
  await page.keyboard.type("두 번째");
  await page.waitForSelector(".draft-status", { timeout: 30000 });
  const drafts = await (await page.request.get(`${WEB}/api/drafts`)).json();
  const draft = drafts.find((d) => d.title === "블록 임시저장");
  check("the editor's document is autosaved as a draft", !!draft);
  await page.goto(`${WEB}/write?draft=${draft?.id}`);
  await page.waitForFunction(() => document.querySelectorAll(".ed-paragraph").length === 2, null, { timeout: 30000 });
  check("the draft restores the blocks", (await page.locator(".ed-paragraph").nth(1).innerText()) === "두 번째");
  if (draft) await page.request.delete(`${WEB}/api/drafts/${draft.id}`, { headers: H });
}

// ---- a document table: size picker, merge, shading, borders, calculation, caption above ----------------------
if (run("table")) {
  await newPost("표 시험");
  await ed().click();
  await page.keyboard.type("표 위 문단");
  await page.keyboard.press("Control+Enter");
  await slash("표");
  await page.waitForSelector(".ed-table-size");
  await page.locator('.ed-table-size [data-size="5x4"]').click();
  await page.waitForSelector(".ed-row > .ed-table .ed-table-editor");
  const cell = (r, c) => page.locator(`.ed-table-editor [data-rc="${r},${c}"]`);
  const value = async (r, c) => (await cell(r, c).innerText()).replace("∑", "").trim();
  check("the size picker makes a 5 × 4 table", (await page.locator(".ed-table-editor [data-rc]").count()) === 20);
  await cell(0, 0).click();
  for (const t of ["항목", "값", "메모", "비고"]) { await page.keyboard.type(t); await page.keyboard.press("Tab"); }
  for (const [name, n] of [["가", "10"], ["나", "20"], ["다", "5"]]) {
    await page.keyboard.type(name); await page.keyboard.press("Tab");
    await page.keyboard.type(n); await page.keyboard.press("Tab");
    await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
  }
  await page.keyboard.type("합계");
  // the caret shows in a cell (no inherited caret-color: transparent)
  await cell(1, 0).click();
  const caret = await page.evaluate(() => getComputedStyle(document.activeElement).caretColor);
  check("a clicked cell shows the caret", !/rgba\(0, 0, 0, 0\)|transparent/.test(caret), caret);
  // the total, typed in the cell: "=su" → pick SUM( from the list → ABOVE) → Enter
  await cell(4, 1).click();
  await page.keyboard.type("=su");
  await page.waitForSelector(".ed-formula-suggest [role=option]");
  check("typing = opens the formula list", (await page.locator('.ed-formula-suggest [data-insert="SUM("]').count()) === 1);
  await page.keyboard.press("Enter");
  await page.keyboard.type("ABOVE)");
  check("the result shows while typing", (await page.locator(".ed-formula-preview").innerText()).includes("35"));
  await page.keyboard.press("Enter");
  check("=SUM(ABOVE) in a cell adds the numbers above", (await value(4, 1)) === "35", await value(4, 1));
  check("a calculated cell carries the ∑ mark", (await cell(4, 1).locator(".ed-calc-mark").count()) === 1);
  check("no address hints when no formula is being written", (await page.locator(".ed-formula-hints").count()) === 0);
  await cell(1, 1).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("15");
  await page.keyboard.press("Tab");
  check("changing a number above recalculates at once", (await value(4, 1)) === "40", await value(4, 1));
  // a row added above the total is counted
  await cell(3, 1).click();
  await page.locator('.ed-table-tools button[aria-label="행·열"]').click();
  await page.locator('.ed-table-menu [data-key="rowBelow"]').click();
  await cell(4, 1).click();
  await page.keyboard.type("2");
  await page.keyboard.press("Tab");
  check("a row added above the total is counted", (await value(5, 1)) === "42", await value(5, 1));
  // the quick list shows what each choice would give
  await cell(5, 1).click();
  await page.waitForSelector(".ed-calc-popover");
  check("the quick list reads 위 셀 합계 — 42", (await page.locator('.ed-calc-popover [data-calc="SUM:ABOVE"] .ed-calc-label').innerText()) === "위 셀 합계"
    && (await page.locator('.ed-calc-popover [data-calc="SUM:ABOVE"] .ed-calc-value').innerText()).includes("42"));
  await page.keyboard.press("Escape");
  // an address by clicking a cell while writing a formula
  await cell(3, 2).click();
  await page.keyboard.type("=");
  check("address hints show only while writing a formula", (await page.locator('.ed-formula-hints [data-col-hint="A"]').count()) === 1
    && (await page.locator('.ed-formula-hints [data-row-hint="1"]').count()) === 1);
  await cell(1, 1).click();
  await page.keyboard.type("*2");
  check("clicking a cell puts its address in the formula", (await page.locator(".ed-formula-input").inputValue()) === "=B2*2");
  await page.keyboard.press("Enter");
  check("=B2*2 shows its result", (await value(3, 2)) === "30", await value(3, 2));
  check("the hints go when the formula is done", (await page.locator(".ed-formula-hints").count()) === 0);
  await cell(3, 2).dblclick();
  await page.waitForSelector(".ed-formula-input");
  check("double-click edits the formula's source", (await page.locator(".ed-formula-input").inputValue()) === "=B2*2");
  await page.keyboard.type("+1");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape").catch(() => {});
  check("Esc cancels the edit", (await value(3, 2)) === "30", await value(3, 2));
  // a formula that doesn't read stays as text, marked
  await cell(3, 3).click();
  await page.keyboard.type("=SUM(1");
  await page.keyboard.press("Enter");
  check("a bad formula is marked and kept as text", (await cell(3, 3).evaluate((el) => el.matches(".ed-formula-bad") || !!el.closest(".ed-formula-bad"))));
  // number format, apart from the calculation
  await cell(5, 1).click({ button: "right" });
  await page.locator('.ed-table-cellmenu [data-key="format"]').click();
  await page.waitForSelector(".ed-format-popover");
  await page.locator('.ed-format-popover .select-trigger[aria-label="숫자 형식"]').click();
  await page.locator(".ed-format-popover [role=option]", { hasText: "통화" }).click();
  await page.keyboard.press("Escape");
  check("a number format of its own (currency)", (await value(5, 1)).includes("₩") && (await value(5, 1)).includes("42"), await value(5, 1));
  // merge 2×2, shade it, border preset
  await cell(1, 2).click();
  await cell(2, 3).click({ modifiers: ["Shift"] });
  check("a range is selected with a tint", (await page.locator(".ed-table-editor .ed-sel").count()) === 4);
  await page.locator('.ed-table-tools button[aria-label="셀 병합"]').click();
  check("merging 2×2 makes one cell", (await page.locator(".ed-table-editor [data-rc]").count()) === 21);
  await cell(1, 2).click();
  await page.locator('.ed-table-tools button[aria-label="셀 배경"]').click();
  await page.locator('.ed-table-pop [aria-label="파랑"]').click();
  await cell(1, 2).click();
  await page.locator('.ed-table-tools button[aria-label="테두리"]').click();
  await page.locator('.ed-table-borders [aria-label="바깥 테두리"]').click();
  await page.keyboard.press("Escape");
  const text = await page.locator(".ed-row > .ed-table").innerText();
  check("no cell addresses or formula bar on screen", !/\b[A-Z]{1,2}[0-9]{1,3}\b/.test(text) && (await page.locator(".ed-table-bar").count()) === 0, text);
  // 합계 행 추가: a row of totals under every column with numbers
  await cell(1, 0).click();
  const rowsBefore = await page.locator(".ed-table-editor tbody tr, .ed-table-editor thead tr").count();
  await page.locator(".ed-add-total").click();
  check("합계 행 추가 appends a total row", (await page.locator(".ed-table-editor tbody tr, .ed-table-editor thead tr").count()) === rowsBefore + 1
    && (await cell(rowsBefore, 1).locator(".ed-calc-mark").count()) === 1);
  await page.keyboard.press("Escape").catch(() => {});
  // the caption sits above the table, with its label before the text
  await page.locator(".ed-row > .ed-table .ed-caption").click();
  await page.keyboard.type("분기별 값");
  const cap = await page.locator(".ed-row > .ed-table .ed-caption").boundingBox();
  const grid = await page.locator(".ed-row > .ed-table table").boundingBox();
  check("a table's caption is above the table", cap.y + cap.height <= grid.y + 2, { cap, grid });
  check("the caption shows the caret", !/rgba\(0, 0, 0, 0\)|transparent/.test(await page.evaluate(() => getComputedStyle(document.activeElement).caretColor)));
  check("…labelled 표 1.", (await page.locator(".ed-row > .ed-table .ed-caption").getAttribute("data-label")) === "표 1.");
  const id = await publish();
  const table = blocks(await docOf(id)).find((b) => b.type === "table");
  const total = table?.cells[5]?.[1];
  const merged = table?.cells[1]?.[2];
  check("table saved: header row, total as =SUM(ABOVE) in currency, merged and shaded cell, caption", table?.headerRows === 1 && total?.formula === "=SUM(ABOVE)"
    && total?.format?.kind === "currency" && merged?.rowSpan === 2 && merged?.colSpan === 2 && merged?.bg === "blue" && !!merged?.borders
    && textOf({ text: table.caption }) === "분기별 값", table);
  check("…the address formula and the bad one as text", table?.cells[3]?.[2]?.formula === "=B2*2" && !table?.cells[3]?.[3]?.formula
    && textOf(table?.cells[3]?.[3] ?? {}) === "=SUM(1", [table?.cells[3]?.[2], table?.cells[3]?.[3]]);
  check("…and the added total row", table?.cells[table.cells.length - 1]?.[1]?.formula === "=SUM(ABOVE)");
  await openEdit(id);
  await page.waitForSelector(".ed-table-editor");
  check("the table comes back with its totals", (await (await page.locator('.ed-table-editor [data-rc="5,1"]').innerText()).includes("42"))
    && (await (await page.locator('.ed-table-editor [data-rc="3,2"]').innerText()).replace("∑", "").trim()) === "30");
}

// ---- video players the CSP blocks: the admin allows one from the editor ------------------------------------
if (run("allow")) {
  const CSP = `${WEB}/api/admin/settings/csp`;
  const original = await (await page.request.get(CSP)).json();
  const YT = { "frame-src": ["https://www.youtube-nocookie.com", "https://www.youtube.com"], "img-src": ["https://i.ytimg.com"] };
  const without = Object.fromEntries(Object.entries(original.sources ?? {}).map(([d, list]) => [d, (list ?? []).filter((v) => !(YT[d] ?? []).includes(v))]));
  const putCsp = (sources) => page.request.put(CSP, { headers: H, data: { mode: original.mode, sources } });
  const pasteYoutube = () => page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  try {
    check("test setup: YouTube taken out of the CSP", (await putCsp(without)).ok());
    // The pages' proxy keeps the policy for a few seconds.
    await page.waitForTimeout(11000);
    await newPost("유튜브 허용");
    await ed().click();
    await page.keyboard.type("영상 위 문단");
    await page.keyboard.press("Control+Enter");
    await pasteYoutube();
    await page.waitForSelector(".ed-video .ed-embed-card");
    check("a blocked player shows a card, not an empty frame", (await page.locator(".ed-video iframe").count()) === 0);
    const allow = page.locator(".ed-video .ed-embed-allow");
    check("the admin is offered 'YouTube 재생 허용'", (await allow.innerText()).includes("YouTube 재생 허용"));
    await allow.click();
    await page.waitForSelector(".ed-video .ed-embed-allowed");
    const after = await (await page.request.get(CSP)).json();
    check("allowing adds exactly the YouTube preset's origins", YT["frame-src"].every((v) => after.sources["frame-src"]?.includes(v))
      && after.sources["img-src"]?.includes("https://i.ytimg.com")
      && Object.entries(without).every(([d, list]) => list.every((v) => after.sources[d]?.includes(v))), after.sources);
    await page.waitForTimeout(11000);
    const id = await publish();
    await page.waitForSelector(".doc-video-frame iframe", { timeout: 30000 });
    check("no URL under the published player", (await page.locator(".doc-video-frame ~ a.doc-video-link, .doc-video a.doc-video-link").count()) === 0);
    check("the published post plays the video in place", (await page.locator('.doc-video-frame iframe[src*="youtube-nocookie.com/embed/dQw4w9WgXcQ"]').count()) === 1);
    await openEdit(id);
    await page.waitForSelector(".ed-video .ed-embed-player iframe", { timeout: 30000 });
    check("…and the editor shows the player too, without a URL under it", (await page.locator(".ed-video .doc-video-link").count()) === 0);
    check("no allow button once it is allowed", (await page.locator(".ed-embed-allow").count()) === 0);
  } finally {
    await putCsp(original.sources ?? {});
    const restored = await (await page.request.get(CSP)).json();
    check("the CSP is back as it was", JSON.stringify(restored.sources) === JSON.stringify(original.sources), restored.sources);
  }
}

// ---- YouTube search (a stand-in YouTube Data API) ------------------------------------------------------
if (run("youtube")) {
  const KEY_URL = `${WEB}/api/admin/settings/youtube`;
  const had = (await (await page.request.get(KEY_URL)).json()).apiKeySet;
  const openVideo = async () => {
    await page.click('.ed-tool[aria-label="동영상"]');
    await page.waitForSelector(".ed-video-insert");
  };
  try {
    await newPost("유튜브 검색");
    await ed().click();
    await page.keyboard.type("검색해 넣은 영상");
    await page.keyboard.press("Control+Enter");
    if (!had) {
      await openVideo();
      await page.waitForSelector(".ed-yt-nokey");
      check("without a key: 'YouTube API 키 필요' and a link to the settings (admin)", (await page.locator(".ed-yt-nokey").innerText()).includes("YouTube API 키 필요")
        && (await page.locator('.ed-yt-nokey a[href="/admin/integrations"]').count()) === 1);
      await page.keyboard.press("Escape");
      check("test setup: a key for the stand-in", (await page.request.put(KEY_URL, { headers: H, data: { apiKey: `AIza${"E2eStandInKey".padEnd(35, "0")}` } })).ok());
    }
    await openVideo();
    await page.locator('.ed-yt-bar input[type="search"]').fill(`편집기 ${YT_RUN}`);
    await page.waitForSelector(".ed-yt-item", { timeout: 30000 });
    check("searching shows twelve results", (await page.locator(".ed-yt-item").count()) === 12);
    const first = page.locator(".ed-yt-item").first();
    check("a result has its thumbnail from this site, title, channel, length and views",
      (await first.locator(".ed-yt-thumb img").getAttribute("src"))?.startsWith("/api/link-previews/")
      && (await first.locator(".ed-yt-title").innerText()).includes("& 시험")
      && (await first.locator(".ed-yt-meta").innerText()).includes("스탠드인 채널")
      && (await first.locator(".ed-yt-duration").innerText()) === "3:20"
      && (await first.locator(".ed-yt-meta").innerText()).includes("조회수"), await first.innerText());
    await page.locator(".ed-yt-more").click();
    await page.waitForFunction(() => document.querySelectorAll(".ed-yt-item").length === 15, null, { timeout: 30000 });
    check("'더 보기' loads the next page", true);
    await page.locator(".ed-yt-results").focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".ed-yt-preview");
    check("arrows and Enter pick a result to preview", (await page.locator(".ed-yt-preview .ed-yt-title").innerText()).includes(YT_IDS[1].slice(-2)));
    await page.locator(".ed-yt-insert").click();
    await page.waitForSelector(".ed-row > .ed-video");
    const id = await publish();
    const video = blocks(await docOf(id)).find((b) => b.type === "video");
    check("the video block holds the embed and the result's thumbnail as its poster", video?.source?.embed?.provider === "youtube"
      && video.source.embed.id === YT_IDS[1] && !!video.poster?.preview?.id && !video.caption, video);
    await page.waitForSelector(`.doc-video-frame iframe[src*="${YT_IDS[1]}"], a.doc-video-card[href*="${YT_IDS[1]}"]`, { timeout: 30000 });
    check("the published post shows it (player or card)", true);
  } finally {
    if (!had) await page.request.delete(KEY_URL, { headers: H });
  }
}

// ---- the link bar: a link in the text becomes a card, a video or code; edit, remove, copy ---------------------
if (run("linkbar")) {
  const OG = `http://127.0.0.1:${STAND_IN}/og.html?bar=${Date.now()}`;
  const bar = page.locator(".ed-linkbar");
  /** Types text and makes it a link (select it, Ctrl+K, the address). */
  async function typeLink(text, url) {
    await page.keyboard.type(text);
    for (let i = 0; i < text.length; i++) await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Control+k");
    await page.waitForSelector(".ed-popover input");
    await page.locator(".ed-popover input").fill(url);
    await page.locator(".ed-popover button[data-submit]").click();
    await page.keyboard.press("End");
  }
  await newPost("링크 막대");
  await ed().click();
  await page.keyboard.type("앞 문장 ");
  await typeLink("스탠드인 페이지", OG);
  await page.keyboard.type(" 뒤 문장");
  check("no link bar while the caret is outside a link", (await bar.count()) === 0);
  await page.locator(".ed-paragraph a").first().click();
  await bar.waitFor();
  check("clicking a link shows its bar with the address", (await page.locator(".ed-linkbar-url").innerText()).includes(`127.0.0.1:${STAND_IN}/og.html`)
    && (await page.locator(".ed-linkbar-url").getAttribute("rel")) === "noopener noreferrer");
  check("a plain page offers a card, not a video or code", (await bar.locator('[data-action="card"]').count()) === 1
    && (await bar.locator('[data-action="video"], [data-action="code"]').count()) === 0);
  await page.keyboard.press("Escape");
  check("Esc closes the bar", (await bar.count()) === 0);
  // keyboard: the caret moving into the link shows it; Tab goes into it, Shift+Tab back
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await page.locator(".ed-paragraph").first().click({ position: { x: 3, y: 10 } });
  await page.keyboard.press("Home");
  for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowRight");
  await bar.waitFor();
  check("the caret moving into a link shows the bar without taking the focus", await page.evaluate(() => document.activeElement?.classList.contains("ed-content")));
  await page.keyboard.press("Tab");
  check("Tab goes into the bar", await page.evaluate(() => !!document.activeElement?.closest(".ed-linkbar")));
  await page.keyboard.press("Shift+Tab");
  check("Shift+Tab goes back to the text", await page.evaluate(() => document.activeElement?.classList.contains("ed-content")));
  // a sentence's link: the card goes below, the link stays
  await bar.locator('[data-action="card"]').click();
  await page.waitForSelector(".ed-row > .ed-link-card .doc-link-title", { timeout: 30000 });
  check("a link in a sentence: the card goes in a row below, the link stays", (await page.locator(".ed-row > .ed-link-card").count()) === 1
    && (await page.locator(".ed-paragraph a").count()) === 1 && (await page.locator(".ed-row").count()) === 2);
  await page.locator(".ed-paragraph").first().click();
  await page.keyboard.press("Control+z");
  check("one undo takes the card away", (await page.locator(".ed-row > .ed-link-card").count()) === 0);
  await page.keyboard.press("Control+Shift+z");
  check("redo brings it back", (await page.locator(".ed-row > .ed-link-card").count()) === 1);
  // a paragraph that is only a YouTube link becomes the video
  await page.locator(".ed-row > .ed-link-card").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+Enter");
  await typeLink("유튜브 영상", "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await page.locator(".ed-paragraph a", { hasText: "유튜브 영상" }).click();
  await bar.waitFor();
  await bar.locator('[data-action="video"]').click();
  await page.waitForSelector(".ed-row > .ed-video");
  check("a paragraph that is only a video link becomes the video", (await page.locator(".ed-paragraph", { hasText: "유튜브 영상" }).count()) === 0);
  // a paragraph that is only a link becomes the card
  await page.locator(".ed-row > .ed-video .ed-caption").click();
  await page.keyboard.press("Control+Enter");
  await typeLink("카드가 될 링크", `${OG}&only=1`);
  await page.locator(".ed-paragraph a", { hasText: "카드가 될 링크" }).click();
  await bar.waitFor();
  await bar.locator('[data-action="card"]').click();
  await page.waitForFunction(() => document.querySelectorAll(".ed-row > .ed-link-card").length === 2, null, { timeout: 30000 });
  check("a paragraph that is only a link becomes the card", (await page.locator(".ed-paragraph", { hasText: "카드가 될 링크" }).count()) === 0);
  // edit and remove
  await page.locator(".ed-paragraph a").first().click();
  await bar.waitFor();
  await bar.locator('button[aria-label="링크 편집"]').click();
  await page.locator(".ed-popover input").fill("https://example.org/edited");
  await page.locator(".ed-popover button[data-submit]").click();
  check("editing the link from the bar", (await page.locator(".ed-paragraph a").first().getAttribute("href")) === "https://example.org/edited");
  await page.locator(".ed-paragraph a").first().click();
  await bar.waitFor();
  await bar.locator('button[aria-label="링크 제거"]').click();
  check("removing the link from the bar", (await page.locator(".ed-paragraph").first().locator("a").count()) === 0
    && (await page.locator(".ed-paragraph").first().innerText()).includes("스탠드인 페이지"));
  const id = await publish();
  const doc = await docOf(id);
  check("saved: the sentence, its card below, the video and the card that replaced its paragraph",
    JSON.stringify(doc.rows.map((r) => r.blocks.map((b) => b.type))) === JSON.stringify([["paragraph"], ["link"], ["video"], ["link"]])
    && doc.rows[1].blocks[0].title === "편집기 시험 페이지" && doc.rows[2].blocks[0].source.embed.id === "dQw4w9WgXcQ",
    doc.rows.map((r) => r.blocks.map((b) => b.type)));
}

// ---- phone formats: an iPhone photo (HEIC) becomes a JPEG on the server, GPS gone; an iPhone video (.mov) ----
if (run("heic")) {
  const HEIC = fileURLToPath(new URL("./fixtures/photo.heic", import.meta.url));
  const MOV = fileURLToPath(new URL("./fixtures/clip.mov", import.meta.url));
  await newPost("아이폰 사진");
  await ed().click();
  await page.keyboard.type("아이폰으로 찍은 사진");
  await page.keyboard.press("Control+Enter");
  check("the image picker takes HEIC", (await page.locator(".ed-pick-image").getAttribute("accept")).includes(".heic"));
  await page.setInputFiles(".ed-pick-image", { name: "IMG_0001.HEIC", mimeType: "image/heic", buffer: readFileSync(HEIC) });
  await idle();
  await page.waitForFunction(() => { const img = document.querySelector(".ed-row > .ed-image img"); return img?.complete && img.naturalWidth > 0; }, null, { timeout: 30000 });
  check("a HEIC photo becomes an image block, shown", true);
  const exifLine = await page.locator(".ed-row > .ed-image .doc-exif").innerText();
  check("its EXIF shows (camera, lens, f-number, ISO)", exifLine.includes("TestCam 1") && exifLine.includes("TestLens") && exifLine.includes("f/1.8") && exifLine.includes("ISO 200"), exifLine);
  await page.locator(".ed-row > .ed-image .ed-caption").click();
  await page.keyboard.press("Control+Enter");
  await page.click('.ed-tool[aria-label="동영상"]');
  await page.locator(".ed-video-insert .ed-tab-action").click();
  check("the video picker takes .mov", (await page.locator(".ed-pick-video").getAttribute("accept")).includes(".mov"));
  await page.setInputFiles(".ed-pick-video", { name: "IMG_0002.MOV", mimeType: "video/quicktime", buffer: readFileSync(MOV) });
  await idle();
  check("an iPhone .mov becomes a video block", (await page.locator(".ed-row > .ed-video .ed-video-player").count()) === 1);
  const id = await publish();
  const doc = await docOf(id);
  const image = blocks(doc).find((b) => b.type === "image");
  check("saved as a JPEG (name, type), upright (240 × 320)", image?.file.type === "image/jpeg" && image.file.name === "IMG_0001.jpg"
    && image.width === 240 && image.height === 320, image);
  check("…with its camera EXIF and nothing about the place", image?.exif?.model === "TestCam 1" && image.exif.iso === 200
    && !JSON.stringify(image.exif).toLowerCase().includes("gps"), image?.exif);
  const stored = Buffer.from(await (await page.request.get(`${WEB}/api/files/${image.file.id}`)).body());
  check("the stored file is that JPEG (hash matches)", stored[0] === 0xff && stored[1] === 0xd8 && sha256(stored) === image.file.sha256);
  const video = blocks(doc).find((b) => b.type === "video");
  check("the .mov saved as a video", !!video?.source?.file && video.source.file.type.startsWith("video/"), video?.source);
  await page.waitForSelector(".doc-image img, .doc-figure img", { timeout: 30000 });
  check("the post shows the photo", await page.locator(".doc-figure img").first().evaluate((img) => img.complete && img.naturalWidth > 0).catch(() => false));
  const pageExif = await page.locator(".doc-exif").first().innerText().catch(() => "");
  check("…with its camera details", pageExif.includes("TestCam 1"), pageExif);
  // A protected post's files are encrypted before upload, so the server can't convert them: the browser
  // makes the JPEG if it can read HEIC (Safari), else (Chrome) the photo is attached as a file.
  await newPost("보호된 아이폰 사진");
  await page.click('label:has-text("보호됨")');
  await ed().click();
  await page.setInputFiles(".ed-pick-image", { name: "IMG_0003.HEIC", mimeType: "image/heic", buffer: readFileSync(HEIC) });
  await idle();
  const asImage = await page.locator(".ed-row > .ed-image").count(), asFile = await page.locator(".ed-row > .ed-file").count();
  check("a protected post: HEIC becomes a browser-made JPEG or an attached file", asImage + asFile === 1
    && (asImage === 0 || (await page.locator(".ed-row > .ed-image img").count()) === 1), { asImage, asFile });
}

// ---- placeholder text (lorem ipsum) ------------------------------------------------------------------
if (run("lorem")) {
  await newPost("로렘");
  await ed().click();
  const pickIn = async (label, option) => {
    await page.locator(`.ed-lorem .select-trigger[aria-label="${label}"]`).click();
    await page.locator(".ed-lorem [role=option]", { hasText: option }).first().click();
  };
  const lorem = async () => { await slash("lorem"); await page.waitForSelector(".ed-lorem"); };
  const insert = () => page.locator(".ed-lorem button[data-submit]").click();
  await lorem();
  await page.locator('.ed-lorem input[aria-label="문단 수"]').fill("3");
  await insert();
  const paras = await page.locator(".ed-paragraph").allInnerTexts();
  check("ko paragraphs: as many blocks as asked, in Hangul", paras.length === 3 && paras.every((t) => /[가-힣]/.test(t)), paras.length);
  await page.keyboard.press("Control+Enter");
  await lorem();
  await pickIn("형식", "표");
  await insert();
  await page.waitForSelector(".ed-row > .ed-table");
  check("ko table: a table with a header row", (await page.locator(".ed-row > .ed-table th").count()) >= 1, await page.locator(".ed-row > .ed-table").innerHTML().catch(() => ""));
  await page.keyboard.press("Control+z");
  check("one undo removes the insertion (the empty block it replaced comes back)", (await page.locator(".ed-row > .ed-table").count()) === 0
    && (await page.locator(".ed-paragraph").count()) === 4);
  await page.locator(".ed-paragraph").last().click();
  await page.keyboard.press("Control+Enter");
  await lorem();
  await pickIn("언어", "日本語");
  await pickIn("단위", "단어");
  await page.locator('.ed-lorem input[aria-label="개수"]').fill("20");
  await insert();
  const ja = await page.locator(".ed-paragraph").last().innerText();
  check("ja words", /[\u3040-\u30ff\u4e00-\u9fff]/.test(ja), ja.slice(0, 40));
  await page.keyboard.press("Control+Enter");
  await lorem();
  await pickIn("언어", "中文");
  await pickIn("글자 수", "300");
  await insert();
  const heading = await page.locator("h2.ed-heading").last().innerText();
  const zhText = (await page.locator(".ed-row > .ed-paragraph").evaluateAll((els) => els.map((e) => e.textContent))).filter((t) => /[\u4e00-\u9fff]/.test(t) && !/[\u3040-\u30ff]/.test(t));
  const zhLen = zhText.join("").replace(/\s/g, "").length;
  check("zh 300: a heading and about 300 characters", heading.length > 0 && zhLen >= 250 && zhLen <= 400, zhLen);
}

// ---- code embedding: from a git URL (a stand-in GitHub) and from a file -----------------------------------
if (run("embed")) {
  await newPost("코드 임베딩");
  await ed().click();
  await page.keyboard.type("임베드한 코드");
  await page.keyboard.press("Control+Enter");
  await slash("embed");
  await page.locator('.ed-popover input[aria-label="GitHub, GitLab, Gitea 파일 주소"]').fill(`https://github.com/e2e/demo/blob/${DEMO_BRANCH}/src/demo.ts#L3-L7`);
  await page.locator(".ed-popover button[data-submit]").click();
  await page.waitForSelector(".ed-embed-dialog .ed-embed-line.selected", { timeout: 30000 });
  check("the picker opens with the URL's range", JSON.stringify(await page.locator(".ed-embed-line.selected").evaluateAll((els) => els.map((e) => e.dataset.line))) === '["3","4","5","6","7"]');
  await page.locator(".ed-embed-submit").click();
  const bar = () => page.locator(".ed-embed-bar .ed-embed-source").first().innerText();
  await page.waitForSelector(".ed-embed-bar");
  const b1 = await bar();
  check("the bar shows repo, path, L3–L7 and the short sha", b1.includes("e2e/demo") && b1.includes("src/demo.ts") && b1.includes("L3–L7") && b1.includes(`@${DEMO_SHA.slice(0, 7)}`), b1);
  check("embedded code is the chosen lines, read-only", (await page.locator(".ed-code-block pre").first().innerText()).trim().startsWith("export const line3")
    && (await page.locator(".ed-code-block .ed-embedded").first().getAttribute("contenteditable")) === "false");
  await page.locator('.ed-embed-bar button[aria-label="범위 변경"]').first().click();
  await page.waitForSelector(".ed-embed-dialog");
  await page.locator('.ed-embed-line[data-line="2"]').click();
  await page.locator('.ed-embed-line[data-line="4"]').click({ modifiers: ["Shift"] });
  await page.locator(".ed-embed-submit").click();
  await page.waitForFunction(() => document.querySelector(".ed-embed-bar .ed-embed-source")?.textContent.includes("L2–L4"));
  check("changing the range updates the bar", (await bar()).includes("L2–L4"));
  // from a file
  await page.locator(".ed-code-block .ed-caption").first().click();
  await page.keyboard.press("Control+Enter");
  await slash("embed");
  await page.locator(".ed-popover button.secondary", { hasText: "파일에서" }).click();
  await page.setInputFiles(".ed-pick-code", CODE_FILE);
  await page.waitForSelector(".ed-embed-dialog");
  await page.locator('.ed-embed-line[data-line="3"]').click();
  await page.locator('.ed-embed-line[data-line="5"]').click({ modifiers: ["Shift"] });
  await page.locator(".ed-embed-submit").click();
  await page.waitForFunction(() => document.querySelectorAll(".ed-embed-bar").length === 2, null, { timeout: 30000 });
  const b2 = await page.locator(".ed-embed-bar .ed-embed-source").nth(1).innerText();
  check("a file embed shows its name and range", b2.includes("sample.py") && b2.includes("L3–L5"), b2);
  const id = await publish();
  const codes = blocks(await docOf(id)).filter((b) => b.type === "code");
  check("git embed saved pinned to its commit with its lines", codes[0]?.source?.commit === DEMO_SHA && codes[0].lines.start === 2 && codes[0].lines.end === 4
    && codes[0].code === "export const line2 = 2;\nexport const line3 = 3;\nexport const line4 = 4;", codes[0]);
  check("file embed saved with the file's SHA-256", codes[1]?.source?.file?.sha256 === sha256(readFileSync(CODE_FILE)) && codes[1].lines.start === 3, codes[1]);
  await openEdit(id);
  check("embeds come back after a reload", (await page.locator(".ed-embed-bar").count()) === 2 && (await bar()).includes("L2–L4"));
}

// ---- link cards (a stand-in page with Open Graph tags) ----------------------------------------------------
if (run("link")) {
  await newPost("링크 카드");
  await ed().click();
  await page.keyboard.type("링크 카드 위");
  await page.keyboard.press("Control+Enter");
  const url = `http://127.0.0.1:${STAND_IN}/og.html?t=${Date.now()}`;
  await page.evaluate((u) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", u);
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, url);
  await page.waitForSelector(".ed-link-view .doc-link-title", { timeout: 30000 });
  check("a pasted URL becomes a link card read by the server", (await page.locator(".ed-link-view .doc-link-title").innerText()) === "편집기 시험 페이지"
    && (await page.locator(".ed-link-view .doc-link-site").innerText()) === "Stand-in Site");
  const thumb = page.locator(".ed-link-view .doc-link-thumb img");
  check("its image comes from this site", (await thumb.count()) === 1 && (await thumb.getAttribute("src")).startsWith("/api/link-previews/"));
  await page.locator(".ed-link-view").hover();
  await page.locator('.ed-link-actions button[aria-label="이미지 빼기"]').click();
  check("the image can be removed", (await thumb.count()) === 0);
  const id = await publish();
  const link = blocks(await docOf(id)).find((b) => b.type === "link");
  check("link card saved without the image", link?.title === "편집기 시험 페이지" && !link.image && link.url.startsWith("http://127.0.0.1"), link);
}

// ---- screenshots (ko, light and dark): paragraphs, a table, an image, code -----------------------------------
if (run("shots")) {
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    await newPost("블록 편집기");
    await ed().click();
    await page.keyboard.type("블록 편집기는 문단, 표, 이미지, 동영상을 한 줄에 나란히 놓을 수 있습니다");
    await page.click('.ed-tool[aria-label="인용 표시"]');
    await page.fill('.ed-cite-form input[aria-label="제목"]', "참고 자료");
    await page.fill('.ed-cite-form input[aria-label="URL"]', "https://example.com/");
    await page.click(".ed-cite-form button[data-submit]");
    await page.keyboard.type(".");
    await page.keyboard.press("Control+Enter");
    await page.keyboard.type("Enter는 블록 안의 줄바꿈이고");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Ctrl+Enter는 새 블록입니다.");
    await page.keyboard.press("Control+Enter");
    await slash("표");
    await page.locator('.ed-table-size [data-size="3x3"]').click();
    await page.waitForSelector(".ed-table-editor");
    const cell = (r, c) => page.locator(`.ed-table-editor [data-rc="${r},${c}"]`);
    await cell(0, 0).click();
    for (const t of ["분기", "매출", "비고", "1분기", "120", "", "2분기", "80", ""]) { if (t) await page.keyboard.type(t); await page.keyboard.press("Tab"); }
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Control+ArrowDown").catch(() => {});
    await page.locator(".ed-row > .ed-table .ed-caption").click();
    await page.keyboard.type("분기별 매출");
    await page.keyboard.press("Control+Enter");
    await page.setInputFiles(".ed-pick-image", PIXEL);
    await idle();
    await page.locator(".ed-row > .ed-image .ed-caption").click();
    await page.keyboard.type("그라디언트");
    await page.keyboard.press("Control+Enter");
    await page.keyboard.type("이미지 옆에 놓인 셋째 문단입니다. 블록을 끌어 옆에 놓거나 블록 메뉴로 옮길 수 있습니다.");
    await menu("셋째 문단", "앞 블록 옆에 놓기");
    await block("셋째 문단").click();
    await page.mouse.move(5, 5);
    await page.screenshot({ path: `${SHOTS}/editor-ko-${scheme}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

// ---- clean up --------------------------------------------------------------------------------------------
for (const id of created) await page.request.delete(`${WEB}/api/entries/${id}`, { headers: H }).catch(() => {});
const leftover = (await (await page.request.get(`${WEB}/api/drafts`)).json()).filter((d) => ["편집기 키", "편집기 줄과 칸", "편집기 블록들", "썸네일 시험", "영상만", "보호된 블록 글", "스크린샷", "블록 임시저장"].includes(d.title));
for (const d of leftover) await page.request.delete(`${WEB}/api/drafts/${d.id}`, { headers: H });

// The published page may try to frame a video the site's CSP doesn't allow (the renderer's business).
const relevant = consoleErrors.filter((e) => !/favicon|Download the React DevTools|frame-src/.test(e));
check("no console errors or native dialogs", relevant.length === 0, relevant.slice(0, 5));
await browser.close();
standIn.close();
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
