// Deleted comments: a comment its author deletes leaves "deleted" in its place (nothing else of it);
// one an admin deletes goes, with a mark only while replies hang under it. Admins read what a deleted
// comment said and restore it, from the post and from the admin's comment list; a restored comment
// says so. The guestbook's replies the same. Deleting the post takes every comment along. Phone width
// too. Cleans up after itself.
//
//   node deleted-comments.mjs [screenshot-dir]      (dev site on :3000, API on :5080)
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2] ?? "screenshots";
mkdirSync(SHOTS, { recursive: true });

let fails = 0, passes = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${typeof extra === "string" ? extra : JSON.stringify(extra)}]` : ""}`);
  if (cond) passes++; else fails++;
};
const RUN = Date.now().toString(36).slice(-5);
const H = { "X-Bytelog-Request": "1" };

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const nativeDialogs = [], pageErrors = [];
async function open(options = {}) {
  const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1100, height: 900 }, ...options });
  const page = await ctx.newPage();
  page.on("dialog", (d) => { nativeDialogs.push(d.message()); void d.dismiss(); });
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  return { ctx, page };
}
const api = async (page, method, path, data) => {
  const r = await page.request.fetch(`${WEB}${path}`, { method, headers: H, ...(data !== undefined ? { data } : {}) });
  return { status: r.status(), json: r.headers()["content-type"]?.includes("json") ? await r.json() : null };
};
const confirmDialog = async (page, danger) => {
  await page.waitForSelector(".confirm-dialog[open]");
  await page.click(`.confirm-dialog button${danger ? ".danger" : "[type=submit]"}`);
};

// ---- people and a post ---------------------------------------------------------------------------------
const { page: ap } = await open();
await ap.goto(`${WEB}/login`);
await ap.fill('input[name="username"]', USER);
await ap.fill('input[type="password"]', PASSWORD);
await ap.click('.auth-form button[type="submit"]');
await ap.waitForURL(`${WEB}/`);
const { page: mp } = await open();
const MEMBER = `dc_${RUN}`;
check("a member signs up", (await api(mp, "POST", "/api/auth/register", { username: MEMBER, password: "deleted-comments-1", email: `${MEMBER}@example.com` })).status < 300);
const { page: vp } = await open();

const post = (await api(ap, "POST", "/api/entries", { title: `삭제 흔적 ${RUN}`, body: "본문" })).json.id;
const comment = async (page, body, parentId = post) => (await api(page, "POST", "/api/entries", { parentId, body })).json.id;
const withdrawn = await comment(mp, `내가 지울 댓글 ${RUN}`);
const removed = await comment(mp, `관리자가 지울 댓글 ${RUN}`);
const held = await comment(mp, `답글이 달린 댓글 ${RUN}`);
await comment(ap, `그 아래 답글 ${RUN}`, held);

// ---- the author deletes: the mark stays, nothing of the comment ----------------------------------------
await mp.goto(`${WEB}/e/${post}`);
await mp.locator(`#e-${withdrawn} .entry-actions button`, { hasText: "삭제" }).first().click();
await confirmDialog(mp, true);
await mp.waitForFunction((id) => document.querySelector(`#e-${id} .entry.deleted`), withdrawn);
check("the author's deletion leaves 'deleted' in its place", (await mp.locator(`#e-${withdrawn} > .entry`).innerText()).trim() === "삭제된 댓글입니다.");
await vp.goto(`${WEB}/e/${post}`);
const mark = vp.locator(`#e-${withdrawn} > .entry`);
await mark.waitFor();
check("visitors see only the mark: no text, author or buttons", (await mark.innerText()).trim() === "삭제된 댓글입니다."
  && !(await vp.content()).includes(`내가 지울 댓글 ${RUN}`) && await mark.locator(".author, button").count() === 0);
check("the comment count leaves it out", (await vp.locator(".replies h2").innerText()).includes("3"));

// ---- an admin deletes: gone, or a mark of its own while replies hang under it ---------------------------------
await ap.goto(`${WEB}/e/${post}`);
for (const id of [removed, held]) {
  await ap.locator(`#e-${id} > .entry .entry-actions button`, { hasText: "삭제" }).first().click();
  await confirmDialog(ap, true);
  await ap.waitForFunction((x) => !document.querySelector(`#e-${x} > .entry:not(.deleted)`), id);
}
await vp.reload();
await vp.locator(`#e-${held}`).waitFor();
check("an admin's deletion leaves no trace", await vp.locator(`#e-${removed}`).count() === 0 && !(await vp.content()).includes(`관리자가 지울 댓글 ${RUN}`));
check("…unless replies hang under it: then the admin's mark", (await vp.locator(`#e-${held} > .entry`).innerText()).trim() === "관리자가 삭제한 댓글입니다."
  && (await vp.locator(`#e-${held} .reply-tree`).innerText()).includes(`그 아래 답글 ${RUN}`));
check("members get no admin menu on a mark", await (async () => { await mp.reload(); return mp.locator(`#e-${withdrawn} > .entry button`).count(); })() === 0);

// ---- the admin reads and restores ----------------------------------------------------------------------
await ap.reload();
const adminMark = ap.locator(`#e-${withdrawn} > .entry`);
await adminMark.locator("button", { hasText: "원래 내용 보기" }).click();
const original = adminMark.locator(".deleted-original");
await original.waitFor();
await original.getByText(`내가 지울 댓글 ${RUN}`).waitFor();
check("the admin reads what it said, who wrote it and who deleted it", (await original.innerText()).includes(MEMBER)
  && (await original.innerText()).includes("작성자가 삭제"));
await ap.screenshot({ path: `${SHOTS}/deleted-comments-admin.png`, fullPage: true });
await adminMark.locator("button", { hasText: "복원" }).click();
await confirmDialog(ap, false);
await ap.waitForFunction((id) => document.querySelector(`#e-${id} > .entry:not(.deleted)`), withdrawn);
const back = ap.locator(`#e-${withdrawn} > .entry`);
check("restored as it was, marked as restored by an admin", (await back.innerText()).includes(`내가 지울 댓글 ${RUN}`)
  && (await back.locator(".badge-restored").innerText()) === "관리자가 복원한 댓글");
await vp.reload();
check("visitors see it back, with the mark", (await vp.locator(`#e-${withdrawn} > .entry .badge-restored`).count()) === 1);

// From the admin's comment list.
await ap.goto(`${WEB}/admin/comments`);
await ap.click(".state-filter .select-trigger");
await ap.locator(".state-filter [role=option]", { hasText: "삭제됨" }).click();
const row = ap.locator(".admin-table tbody tr", { hasText: `관리자가 지울 댓글 ${RUN}` });
await row.waitFor();
check("the admin's list shows deleted comments, what they said and who deleted them", (await row.innerText()).includes("관리자가 삭제"));
await row.locator("button", { hasText: "복원" }).click();
await confirmDialog(ap, false);
await ap.waitForFunction((t) => ![...document.querySelectorAll(".admin-table tbody tr")].some((r) => r.textContent.includes(t)), `관리자가 지울 댓글 ${RUN}`);
check("restored from the list", (await api(vp, "GET", `/api/entries/${post}`)).json.replies.some((r) => r.id === removed && r.restored && !r.deleted));
check("others can't read or restore deleted comments", (await api(mp, "GET", `/api/admin/entries/${held}/deleted`)).status === 403
  && (await api(mp, "POST", `/api/admin/entries/${held}/restore`)).status === 403);

// ---- the guestbook's replies ------------------------------------------------------------------------------
const gb = (await api(ap, "POST", "/api/guestbook", { format: "doc", body: { v: 1, rows: [{ id: "r", blocks: [{ id: "p", type: "paragraph", text: [{ t: `삭제 시험 방명록 ${RUN}` }] }] }], refs: [] } })).json?.id;
const gbReply = (await api(mp, "POST", "/api/entries", { parentId: gb, format: "doc", body: { v: 1, rows: [{ id: "r", blocks: [{ id: "p", type: "paragraph", text: [{ t: `지울 방명록 답글 ${RUN}` }] }] }], refs: [] } })).json?.id;
await mp.goto(`${WEB}/guestbook`);
await mp.locator(`#e-${gbReply} .entry-actions button`, { hasText: "삭제" }).click();
await confirmDialog(mp, true);
await mp.waitForFunction((id) => document.querySelector(`#e-${id} .entry.deleted`), gbReply);
check("a guestbook reply its author deleted leaves the mark", (await mp.locator(`#e-${gbReply} > .entry`).innerText()).trim() === "삭제된 댓글입니다.");
await ap.goto(`${WEB}/guestbook`);
await ap.locator(`#e-${gbReply} > .entry button`, { hasText: "복원" }).click();
await confirmDialog(ap, false);
await ap.waitForFunction((id) => document.querySelector(`#e-${id} > .entry .badge-restored`), gbReply);
check("…and an admin restores it there", true);

// ---- on a phone -------------------------------------------------------------------------------------------
const { page: phone } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
await phone.goto(`${WEB}/e/${post}`);
await phone.locator(`#e-${held}`).waitFor();
check("phone: nothing runs off the side", await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 0);
await phone.screenshot({ path: `${SHOTS}/deleted-comments-phone.png`, fullPage: true });

// ---- deleting the post takes the whole thread, deleted comments included ----------------------------------
const goner = await comment(mp, `지워질 댓글 ${RUN}`);
await api(mp, "DELETE", `/api/entries/${goner}`);
await ap.goto(`${WEB}/e/${post}`);
await ap.locator(".entry-page .entry-actions button", { hasText: "삭제" }).click();
await confirmDialog(ap, true);
await ap.waitForURL(`${WEB}/`);
check("the post's comments are gone with it", (await Promise.all([withdrawn, removed, held, goner].map(async (id) => (await api(ap, "GET", `/api/entries/${id}`)).status)))
  .every((st) => st === 404));
check("…nothing left for the admin to read or restore", (await api(ap, "GET", `/api/admin/entries/${goner}/deleted`)).status === 404
  && (await api(ap, "POST", `/api/admin/entries/${goner}/restore`)).status === 404);

// ---- clean up -------------------------------------------------------------------------------------------
if (gb) await api(ap, "DELETE", `/api/entries/${gb}`);
check("no native dialogs", nativeDialogs.length === 0, nativeDialogs);
check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3));
await browser.close();
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
