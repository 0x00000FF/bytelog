// The guestbook (/guestbook): a guest's entry (text only), a member's entry with a phone photo
// (HEIC → JPEG, EXIF, no GPS, lightbox), the editor without anything the guestbook refuses (toolbar,
// slash menu, markdown shortcuts, formatting keys, insert and block menus, pasted HTML and URLs), the
// API refusing what the editor can't make, private entries, replies, the admin's guestbook list and
// deletion, closing it (404) and the phone layout. Cleans up after itself.
//
//   node guestbook.mjs [screenshot-dir]      (dev site on :3000, API on :5080)
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2] ?? "screenshots";
const HEIC = readFileSync(fileURLToPath(new URL("./fixtures/photo.heic", import.meta.url)));
mkdirSync(SHOTS, { recursive: true });

let fails = 0, passes = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${typeof extra === "string" ? extra : JSON.stringify(extra)}]` : ""}`);
  if (cond) passes++; else fails++;
};
const RUN = Date.now().toString(36).slice(-5);
const H = { "X-Bytelog-Request": "1" };
// Guests are limited per address; each run comes from an address of its own (the dev rewrite passes it on).
const GUEST_IP = `198.51.100.${(Date.now() % 200) + 20}`;

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const nativeDialogs = [];
const pageErrors = [];
async function open(options = {}) {
  const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1100, height: 900 }, ...options });
  const page = await ctx.newPage();
  page.on("dialog", (d) => { nativeDialogs.push(d.message()); void d.dismiss(); });
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  return { ctx, page };
}
const api = (page, method, path, data) => page.request.fetch(`${WEB}${path}`, { method, headers: H, ...(data !== undefined ? { data } : {}) });

// ---- people: the admin, a member, a guest -------------------------------------------------------------
const admin = await open();
await admin.page.goto(`${WEB}/login`);
await admin.page.fill('input[name="username"]', USER);
await admin.page.fill('input[type="password"]', PASSWORD);
await admin.page.click('.auth-form button[type="submit"]');
await admin.page.waitForURL(`${WEB}/`);
const before = await (await api(admin.page, "GET", "/api/admin/settings/comments")).json();
const settings = (over) => api(admin.page, "PUT", "/api/admin/settings/comments", {
  allowMembers: true, allowGuests: true, providers: before.providers.filter((p) => p.enabled).map((p) => p.key), ...over,
});
check("admin opens the guestbook to members and guests", (await settings({ guestbook: true })).ok());

const member = await open();
const MEMBER = `gb_${RUN}`;
const reg = await api(member.page, "POST", "/api/auth/register", { username: MEMBER, password: "guestbook-password-1", email: `${MEMBER}@example.com` });
check("a member signs up", reg.ok(), await reg.text());

const guest = await open({ extraHTTPHeaders: { "X-Forwarded-For": GUEST_IP } });

const created = [];
const editor = (page) => page.locator(".guestbook-write .ed-content");
const tools = (page, scope = ".guestbook-write") => page.locator(`${scope} .ed-toolbar .ed-tool`).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));

// ---- the page ----------------------------------------------------------------------------------------
await guest.page.goto(`${WEB}/guestbook`);
await guest.page.waitForSelector(".guestbook-write .ed-content");
check("the header links to the guestbook", await guest.page.locator('header .nav a[href="/guestbook"]').count() === 1);
check("so does the sidebar", await guest.page.locator('.sidebar a[href="/guestbook"]').count() === 1);
check("the page is titled", (await guest.page.locator("h1.page-title").innerText()).includes("방명록"));

// ---- a guest writes: name, email, text only ------------------------------------------------------------
check("a guest's toolbar has no picture button, nothing but undo and redo", JSON.stringify(await tools(guest.page)) === JSON.stringify(["실행 취소", "다시 실행"]),
  await tools(guest.page));
check("a guest picks no visibility", await guest.page.locator(".guestbook-write .visibility-picker").count() === 0);
await guest.page.fill('.guestbook-write input[aria-label="이름"]', "나그네");
await guest.page.fill('.guestbook-write input[aria-label="이메일"]', "visitor@example.com");
await editor(guest.page).click();
await guest.page.keyboard.insertText(`지나가다 들렀어요 ${RUN}`);
await guest.page.keyboard.press("Enter");
await guest.page.keyboard.insertText("둘째 줄");
await guest.page.click('.guestbook-write button[type="submit"]');
const guestEntry = guest.page.locator(".guestbook-thread", { hasText: `지나가다 들렀어요 ${RUN}` });
await guestEntry.waitFor({ timeout: 20000 });
check("a guest's entry shows with their name and a masked address", (await guestEntry.locator(".author").first().innerText()).includes(`나그네(${GUEST_IP.split(".").slice(0, 2).join(".")}.*.*)`),
  await guestEntry.locator(".author").first().innerText());
check("…its line break kept", (await guestEntry.locator(".guestbook-body").innerText()).includes(`${RUN}\n둘째 줄`));
await guest.page.reload();
await guestEntry.waitFor();
check("the guest's email is nowhere on the page", !(await guest.page.content()).includes("visitor@example.com"));
created.push((await guestEntry.getAttribute("id")).slice(2));
await guest.page.screenshot({ path: `${SHOTS}/guestbook-guest.png`, fullPage: true });

// ---- a member's editor has only paragraphs and pictures ---------------------------------------------------
const mp = member.page;
await mp.goto(`${WEB}/guestbook`);
await mp.waitForSelector(".guestbook-write .ed-content");
check("a member's toolbar: a picture button, undo and redo — nothing else", JSON.stringify(await tools(mp)) === JSON.stringify(["이미지", "실행 취소", "다시 실행"]),
  await tools(mp));
check("no block-type picker", await mp.locator(".guestbook-write .ed-kind").count() === 0);
check("a member picks public or private", JSON.stringify(await mp.locator(".guestbook-write .visibility-picker label").allInnerTexts()) === JSON.stringify(["공개", "비공개"]));
await editor(mp).click();
await mp.keyboard.type("/");
await mp.waitForTimeout(300);
check("the slash menu offers only what the guestbook allows (pictures)",
  JSON.stringify((await mp.locator(".ed-slash [role=option]").allInnerTexts()).map((x) => x.trim())) === JSON.stringify(["이미지"]));
await mp.keyboard.press("Escape");
await mp.keyboard.press("Backspace");
await mp.keyboard.type("## ");
await mp.keyboard.type("> 인용? ");
check("markdown shortcuts make no heading or quote", await mp.locator(".guestbook-write .ed-content :is(h2, h3, h4, blockquote, ul, ol, hr)").count() === 0);
await mp.keyboard.press("ControlOrMeta+a");
await mp.keyboard.press("Backspace");
for (const key of ["Control+b", "Control+i", "Control+u", "Control+e"]) await mp.keyboard.press(key);
await mp.keyboard.type("서식 없이");
await mp.keyboard.press("Control+k");
await mp.waitForTimeout(200);
check("formatting keys do nothing (no bold, italic, underline, code, link popover)",
  await mp.locator(".guestbook-write .ed-content :is(strong, em, u, s, code, a)").count() === 0 && await mp.locator(".ed-popover").count() === 0);
// Pasted HTML is text; a pasted URL stays a URL (no card, no video).
await mp.keyboard.press("ControlOrMeta+a");
await mp.keyboard.press("Backspace");
await mp.evaluate(() => {
  const dt = new DataTransfer();
  dt.setData("text/html", "<h2>붙인 제목</h2><p><b>굵은</b> <a href='https://example.com/'>링크</a></p><ul><li>목록</li></ul><table><tr><td>표</td></tr></table>");
  dt.setData("text/plain", "붙인 제목\n\n굵은 링크\n\n목록\n\n표");
  document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
});
await mp.waitForTimeout(300);
check("pasted HTML comes in as plain paragraphs", await mp.locator(".guestbook-write .ed-content :is(h2, strong, b, a, ul, li, table)").count() === 0
  && (await editor(mp).innerText()).includes("굵은 링크") && await mp.locator(".guestbook-write .ed-content p").count() >= 3, await editor(mp).innerHTML());
await mp.keyboard.press("Control+Enter");
await mp.evaluate(() => {
  const dt = new DataTransfer();
  dt.setData("text/plain", "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
});
await mp.waitForTimeout(400);
check("a pasted URL stays text (no video, no link card, no link)", await mp.locator(".guestbook-write :is(.ed-video, .ed-link, .ed-content a)").count() === 0
  && (await editor(mp).innerText()).includes("youtube.com/watch"));
// The block chrome: rows only (no beside, no taller), insert menu with paragraph and picture only.
await mp.locator(".guestbook-write .ed-content p").first().hover();
check("no 'insert beside' or 'extend down' handles", await mp.locator(".guestbook-write :is(.ed-add-beside, .ed-span-handle)").count() === 0);
await mp.locator(".guestbook-write .ed-add-below").click();
const insertItems = await mp.locator(".ed-insert-menu [role=menuitem]").allInnerTexts();
check("the insert menu has paragraph and picture only", JSON.stringify(insertItems.map((x) => x.trim())) === JSON.stringify(["문단", "이미지"]), insertItems);
await mp.keyboard.press("Escape");
await mp.locator(".guestbook-write .ed-content p").first().hover();
await mp.locator(".guestbook-write .ed-handle").click();
const blockItems = await mp.locator(".ed-menu [role=menuitem]").allInnerTexts();
check("the block menu: move, duplicate and delete only (no side by side, no thumbnail, no turning into)",
  JSON.stringify(blockItems.map((x) => x.trim())) === JSON.stringify(["위로 이동", "아래로 이동", "복제", "삭제"]), blockItems);
await mp.keyboard.press("Escape");

// Start over (Ctrl+A takes one paragraph: empty them one by one): text, a line break, a phone photo.
await editor(mp).click();
for (let k = 0; k < 30; k++) {
  const left = await mp.evaluate(() => {
    const root = document.querySelector(".guestbook-write .ed-content");
    return root.querySelectorAll(".ed-row > [data-block]").length > 1 || root.textContent.trim() !== "";
  });
  if (!left) break;
  await mp.keyboard.press("ControlOrMeta+End");
  await mp.keyboard.press("ControlOrMeta+a");
  await mp.keyboard.press("Backspace");
  await mp.keyboard.press("Backspace");
}
await mp.keyboard.insertText(`회원 방명록 ${RUN}`);
await mp.keyboard.press("Enter");
await mp.keyboard.insertText("사진도 함께");
await mp.keyboard.press("Control+Enter");
await mp.setInputFiles(".guestbook-write .ed-pick-image", { name: "IMG_0001.HEIC", mimeType: "image/heic", buffer: HEIC });
await mp.waitForFunction(() => { const img = document.querySelector(".guestbook-write .ed-image img"); return img?.complete && img.naturalWidth > 0; }, null, { timeout: 30000 });
check("a phone photo goes in as a picture", true);
check("…its camera details show, no caption and no thumbnail mark",
  (await mp.locator(".guestbook-write .ed-image .doc-exif").innerText()).includes("TestCam 1")
  && !(await mp.locator(".guestbook-write .ed-image .ed-nv-content").isVisible())
  && await mp.locator(".guestbook-write .ed-thumb").evaluateAll((els) => els.every((e) => getComputedStyle(e, "::after").content === "none")));
await mp.screenshot({ path: `${SHOTS}/guestbook-editor.png`, fullPage: true });
await mp.click('.guestbook-write button[type="submit"]');
const memberEntry = mp.locator(".guestbook-thread", { hasText: `회원 방명록 ${RUN}` });
await memberEntry.waitFor({ timeout: 20000 });
const memberId = (await memberEntry.getAttribute("id")).slice(2);
created.push(memberId);
const stored = (await (await api(mp, "GET", `/api/entries/${memberId}`)).json()).entry;
const doc = JSON.parse(stored.body);
const image = doc.rows.flatMap((r) => r.blocks).find((b) => b.type === "image");
check("stored as a guestbook document of a paragraph and a picture", stored.kind === "guestbook" && stored.title === null
  && JSON.stringify(doc.rows.flatMap((r) => r.blocks.map((b) => b.type))) === JSON.stringify(["paragraph", "image"]), doc.rows);
check("the photo is a JPEG with its camera EXIF and no GPS", image?.file.type === "image/jpeg" && image.exif?.model === "TestCam 1"
  && !JSON.stringify(image.exif).toLowerCase().includes("gps"), image);
await memberEntry.locator(".doc-image-button").first().click();
await mp.waitForSelector(".doc-lightbox .doc-lightbox-img");
check("the picture opens in the lightbox", true);
await mp.keyboard.press("Escape");

// A private entry: its author and admins read it; anyone else sees only that it is there.
await mp.click('.guestbook-write .visibility-picker label:has-text("비공개")');
await editor(mp).click();
await mp.keyboard.insertText(`비밀 이야기 ${RUN}`);
await mp.click('.guestbook-write button[type="submit"]');
const secret = mp.locator(".guestbook-thread", { hasText: `비밀 이야기 ${RUN}` });
await secret.waitFor({ timeout: 20000 });
const secretId = (await secret.getAttribute("id")).slice(2);
created.push(secretId);
check("its author reads it, marked private", (await secret.locator(".badge-private").count()) === 1);
await guest.page.goto(`${WEB}/guestbook`);
const locked = guest.page.locator(`#e-${secretId}`);
await locked.waitFor();
check("others see 'private' with the author and date only", (await locked.innerText()).includes("비밀글입니다.") && !(await guest.page.content()).includes(`비밀 이야기 ${RUN}`)
  && (await locked.locator(".author").innerText()).length > 0 && await locked.locator(".entry-actions").count() === 0);
check("the private entry's page is not found for others", (await guest.page.goto(`${WEB}/e/${secretId}`)) && await guest.page.locator(".guestbook-thread").count() === 0);

// ---- the API refuses what the editor can't make ------------------------------------------------------------
const para = (t) => ({ id: "p", type: "paragraph", text: [{ t }] });
const body = (...blocks) => ({ v: 1, rows: blocks.map((b, i) => ({ id: `r${i}`, blocks: [{ ...b, id: `b${i}` }] })), refs: [] });
const refusals = [
  ["a heading", { format: "doc", body: body({ type: "heading", level: 2, text: [{ t: "제목" }] }) }, "body", "editor.not_allowed|heading|rows[0].blocks[0]"],
  ["a table", { format: "doc", body: body({ type: "table", cells: [[{ text: [{ t: "칸" }] }]] }) }, "body", "editor.not_allowed|table|rows[0].blocks[0]"],
  ["a video", { format: "doc", body: body({ type: "video", source: { embed: { provider: "youtube", id: "dQw4w9WgXcQ" } } }) }, "body", "editor.not_allowed|video|rows[0].blocks[0]"],
  ["bold text", { format: "doc", body: body({ type: "paragraph", text: [{ t: "굵게", b: true }] }) }, "body", "editor.not_allowed|bold|rows[0].blocks[0].text[0]"],
  ["a link", { format: "doc", body: body({ type: "paragraph", text: [{ t: "링크", href: "https://example.com/" }] }) }, "body", "editor.not_allowed|link|rows[0].blocks[0].text[0]"],
  ["a title", { format: "doc", body: body(para("글")), title: "제목" }, "title", "guestbook.title"],
  ["tags", { format: "doc", body: body(para("글")), tags: ["태그"] }, "tags", "guestbook.tags"],
  ["protected", { format: "doc", body: body(para("글")), visibility: "protected" }, "visibility", "guestbook.visibility"],
];
for (const [name, data, key, code] of refusals) {
  const r = await api(mp, "POST", "/api/guestbook", data);
  const errors = r.status() === 400 ? (await r.json()).errors?.[key] : r.status();
  check(`the API refuses ${name}`, JSON.stringify(errors) === JSON.stringify([code]), errors);
}
const edit = await api(mp, "PUT", `/api/entries/${memberId}`, { format: "doc", body: body({ type: "quote", text: [{ t: "인용" }] }) });
check("…and an edit adding a quote", edit.status() === 400 && (await edit.json()).errors?.body?.[0] === "editor.not_allowed|quote|rows[0].blocks[0]");
const draft = await api(mp, "POST", "/api/drafts", { target: "guestbook", title: "", sealed: false, data: { v: 1, doc: body({ type: "divider" }) } });
check("…and a draft with a divider", draft.status() === 400 && (await draft.json()).errors?.data?.[0] === "editor.not_allowed|divider|rows[0].blocks[0]");
const guestPicture = await api(guest.page, "POST", "/api/guestbook/guest", { name: "나그네", email: "visitor@example.com", format: "doc", body: body({ ...image }) });
check("…and a guest's picture", guestPicture.status() === 400 && (await guestPicture.json()).errors?.body?.[0] === "guestbook.image|rows[0].blocks[0]");
check("guestbook entries stay out of the post list and search", !(await (await api(mp, "GET", "/api/entries?pageSize=50")).text()).includes(memberId)
  && (await (await api(mp, "GET", `/api/search?q=${encodeURIComponent(`회원 방명록 ${RUN}`)}`)).json()).total === 0);

// ---- replies: the admin answers in the same editor -----------------------------------------------------------
const ap = admin.page;
await ap.goto(`${WEB}/guestbook`);
const adminView = ap.locator(`#e-${secretId}`);
await adminView.waitFor();
check("an admin reads a private entry", (await adminView.innerText()).includes(`비밀 이야기 ${RUN}`));
const target = ap.locator(`#e-${memberId}`);
await target.locator(".entry-actions button", { hasText: "답글" }).first().click();
const replyEditor = target.locator(".guestbook-composer .ed-content");
await replyEditor.waitFor();
check("the reply's editor is the guestbook's too", JSON.stringify(await tools(ap, `#e-${memberId} .guestbook-composer`)) === JSON.stringify(["이미지", "실행 취소", "다시 실행"]));
await replyEditor.click();
await ap.keyboard.press("Control+b");
await ap.keyboard.insertText(`관리자 답글 ${RUN}`);
await target.locator('.guestbook-composer button[type="submit"]').click();
const reply = ap.locator(`#e-${memberId} .guestbook-replies li`, { hasText: `관리자 답글 ${RUN}` });
await reply.waitFor({ timeout: 20000 });
check("the reply shows under the entry, plain", await reply.locator(":is(strong, b)").count() === 0);
await mp.goto(`${WEB}/guestbook`);
check("the entry's author sees the reply", await mp.locator(`#e-${memberId} .guestbook-replies`, { hasText: `관리자 답글 ${RUN}` }).count() === 1);

// ---- the entry's own page, edit and history ---------------------------------------------------------------------
await mp.goto(`${WEB}/e/${memberId}`);
await mp.waitForSelector(".guestbook-thread");
check("an entry's permalink shows it as the guestbook does, with its replies", (await mp.locator(".guestbook-thread").innerText()).includes(`관리자 답글 ${RUN}`)
  && await mp.locator('.guestbook-back a[href="/guestbook"]').count() === 1);
await mp.click(`#e-${memberId} .entry-actions a:has-text("수정")`);
await mp.waitForSelector(".guestbook-composer .ed-content");
check("editing uses the guestbook editor", JSON.stringify(await tools(mp, ".guestbook-composer")) === JSON.stringify(["이미지", "실행 취소", "다시 실행"]));
await mp.locator(".guestbook-composer .ed-content p").first().click();
await mp.keyboard.press("End");
await mp.keyboard.insertText(" (고침)");
await mp.click('.guestbook-composer button[type="submit"]');
await mp.waitForURL(`${WEB}/e/${memberId}`);
await mp.waitForSelector(".guestbook-thread");
check("the edit is saved", (await mp.locator(`#e-${memberId} .guestbook-body`).first().innerText()).includes("(고침)"));
await mp.goto(`${WEB}/e/${memberId}/history`);
await mp.waitForSelector(".revision-list li");
check("its history has both versions", await mp.locator(".revision-list li").count() === 2);

// ---- the admin's guestbook list, deleting -------------------------------------------------------------------
await ap.goto(`${WEB}/admin/guestbook`);
await ap.waitForSelector('.admin-table tbody tr input[type="checkbox"]');
check("the admin has a guestbook tab", await ap.locator('.admin-nav a[href="/admin/guestbook"]').count() === 1);
const row = ap.locator(".admin-table tbody tr", { hasText: `비밀 이야기 ${RUN}` });
check("the admin's list shows private entries", await row.count() === 1);
check("…and replies", await ap.locator(".admin-table tbody tr", { hasText: `관리자 답글 ${RUN}` }).count() === 1);
await row.locator('input[type="checkbox"]').check();
await ap.click('.admin-toolbar button:has-text("삭제")');
await ap.waitForSelector(".confirm-dialog[open]");
await ap.click(".confirm-dialog button.danger");
await ap.waitForFunction((t) => ![...document.querySelectorAll(".admin-table tbody tr")].some((r) => r.textContent.includes(t)), `비밀 이야기 ${RUN}`);
await ap.goto(`${WEB}/guestbook`);
await ap.waitForSelector(".guestbook-list");
check("deleted from the guestbook", await ap.locator(`#e-${secretId}`).count() === 0);
check("the admin's comments list leaves the guestbook out", !(await (await api(ap, "GET", "/api/admin/entries?kind=comments&pageSize=100")).text()).includes(`관리자 답글 ${RUN}`));

// ---- on a phone ----------------------------------------------------------------------------------------------
const phone = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
await phone.page.goto(`${WEB}/guestbook`);
await phone.page.waitForSelector(".guestbook-list");
const overflow = await phone.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
check("phone: nothing runs off the side", overflow <= 0, overflow);
const nameBox = await phone.page.locator('.guestbook-write input[aria-label="이름"]').boundingBox();
const emailBox = await phone.page.locator('.guestbook-write input[aria-label="이메일"]').boundingBox();
check("phone: name and email stack", emailBox.y > nameBox.y + nameBox.height - 1, { nameBox, emailBox });
check("phone: the header keeps the guestbook link", await phone.page.locator('header .nav a[href="/guestbook"]').isVisible());
await phone.page.screenshot({ path: `${SHOTS}/guestbook-phone.png`, fullPage: true });

// ---- closing it -------------------------------------------------------------------------------------------------
await ap.goto(`${WEB}/admin/settings`);
const toggle = ap.locator('input[name="guestbook"]');
await toggle.waitFor();
check("the admin's setting shows it open", await toggle.isChecked());
await toggle.uncheck();
await ap.waitForFunction(() => !document.querySelector('input[name="guestbook"]')?.checked);
await ap.waitForTimeout(500);
const closed = await guest.page.goto(`${WEB}/guestbook`);
check("closed: /guestbook is a 404", closed.status() === 404, closed.status());
check("closed: no link in the header", await guest.page.locator('header .nav a[href="/guestbook"]').count() === 0);
check("closed: entries are gone too", (await api(guest.page, "GET", `/api/entries/${memberId}`)).status() === 404);
await ap.reload();
await ap.locator('input[name="guestbook"]').check();
await ap.waitForFunction(() => document.querySelector('input[name="guestbook"]')?.checked);
await ap.waitForTimeout(500);
check("opened again", (await guest.page.goto(`${WEB}/guestbook`)).status() === 200);

// ---- clean up --------------------------------------------------------------------------------------------------
const left = (await (await api(ap, "GET", "/api/admin/entries?kind=guestbook&pageSize=100")).json()).items.filter((x) => x.snippet?.includes(RUN));
await api(ap, "POST", "/api/admin/entries/delete", { ids: [...new Set([...created, ...left.map((x) => x.id)])].slice(0, 100) });
await settings({ allowMembers: before.allowMembers, allowGuests: before.allowGuests, guestbook: before.guestbook });
check("no native dialogs", nativeDialogs.length === 0, nativeDialogs);
check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3));

await browser.close();
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
