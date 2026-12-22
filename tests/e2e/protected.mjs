// A protected post first shows only a password card (no post chrome, no sidebar, nothing of its content,
// comments or counts); the right password turns it into the post in place, title focused, and a password
// already opened in this tab skips the card while moving around the site.
// A protected post's comments: nobody who has not opened the post with its password sees any of them,
// not even how many there are. Opening it fetches them with the access proof (a header, never the URL);
// a member replies after opening it; another browser without the password sees nothing, then opens it
// too. A reply's permalink shows only the post until it is opened. A post protected before there were
// access proofs (made here through the API, without one) opens its comments to others only after its
// author has opened it once.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const API = process.env.BYTELOG_API ?? "http://localhost:5080";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2] ?? "screenshots";
mkdirSync(SHOTS, { recursive: true });
const H = { "X-Bytelog-Request": "1" };
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};

const run = Date.now().toString(36).slice(-6);
const TITLE = `댓글 잠긴 글 ${run}`;
const POST_PW = `잠금비밀번호-${run}`;
const REPLY = `잠긴 글의 첫 댓글 ${run}`;
const ip = () => `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const pageErrors = [];
const proofRequests = [];
const proofInUrl = [];
async function newPage() {
  const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1100, height: 900 } });
  ctx.setDefaultTimeout(30000);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(`${page.url()}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Failed to load resource") && pageErrors.push(`${page.url()}: ${m.text()}`));
  page.on("dialog", (d) => { pageErrors.push(`native dialog: ${d.message()}`); void d.dismiss(); });
  page.on("request", (r) => {
    if (!r.url().includes("/api/")) return;
    if (r.headers()["x-bytelog-access"]) proofRequests.push(`${r.method()} ${new URL(r.url()).pathname}`);
    if (/access|token/i.test(new URL(r.url()).search)) proofInUrl.push(r.url());
  });
  return page;
}
async function apiLogin(page, username, password) {
  const res = await page.request.post(`${WEB}/api/auth/login`, { headers: H, data: { username, password } });
  if (!res.ok() || (await res.json()).twoFactorRequired) throw new Error(`login ${username}: ${res.status()}`);
}
async function unlock(page, password) {
  await page.fill('.protected-gate input[name="post-password"]', password);
  await page.click('.protected-gate button[type="submit"]');
}
/** Only the password card: no post, no comments, no sidebar. */
const onlyCard = (page) => page.evaluate(() => {
  const sidebar = document.querySelector(".sidebar");
  return !!document.querySelector(".protected-gate") && !document.querySelector(".entry-page, .replies, .reply-tree, .ancestors")
    && (!sidebar || getComputedStyle(sidebar).display === "none");
});
/** Everything a page shows about comments: the section, the tree, a count next to the heading. */
const commentTrace = (page) => page.evaluate(() => ({
  section: !!document.querySelector(".replies"),
  tree: document.querySelectorAll(".reply-tree li").length,
}));
const listCount = (page, title) => page.locator(".entry-card", { hasText: title }).locator(".meta svg.fa-reply").count();

// ---- the author writes a protected post ---------------------------------------------------------
const owner = await newPage();
await apiLogin(owner, USER, PASSWORD);
await owner.goto(`${WEB}/write`);
await owner.fill(".title-input", TITLE);
await owner.click('label:has-text("보호됨")');
await owner.locator(".body-input, .ProseMirror").first().fill("비밀번호를 아는 사람만 댓글을 봅니다.");
await owner.fill('.password-box input[placeholder="비밀번호"]', POST_PW);
await owner.fill('input[placeholder="비밀번호 확인"]', POST_PW);
await owner.click('button:has-text("발행")');
await owner.waitForURL(/\/e\/[A-Za-z0-9]{12}$/, { timeout: 30000 });
const postUrl = owner.url();
const postId = postUrl.split("/").pop();
const created = await (await owner.request.get(`${WEB}/api/entries/${postId}`)).json();
check("author: the post is protected and needs no proof yet to be set", created.entry.visibility === "protected" && created.accessUnset === false);

// ---- a member opens it and replies --------------------------------------------------------------
const memberName = `prot${run}`;
const reg = await fetch(`${API}/api/auth/register`, {
  method: "POST", headers: { ...H, "Content-Type": "application/json", "X-Forwarded-For": ip() },
  body: JSON.stringify({ username: memberName, password: "member-password-1" }),
});
check("member registered", reg.ok, String(reg.status));
await owner.request.post(`${WEB}/api/admin/users/${memberName}/email/verify`, { headers: H }).catch(() => {});
const member = await newPage();
await apiLogin(member, memberName, "member-password-1");
await member.goto(postUrl);
await member.waitForSelector(".protected-gate");
check("member: the password card comes first, and only it", await onlyCard(member));
const cardText = await member.locator(".protected-gate").innerText();
check("the card shows the author and the date, not the title or content", cardText.includes(created.entry.author.name) && !cardText.includes(TITLE) && !cardText.includes("비밀번호를 아는"));
check("the card's password field is focused", await member.evaluate(() => document.activeElement?.getAttribute("name") === "post-password"));
await member.click(".protected-gate .auth-reveal");
check("show password toggles the field", (await member.getAttribute('.protected-gate input[name="post-password"]', "type")) === "text");
await member.click(".protected-gate .auth-reveal");
// Leaving the card for the home page (a client-side navigation keeps the card's page in the
// document, hidden): the home page has its sidebar back. Then back to the card.
await member.waitForSelector("aside.sidebar", { state: "hidden" });
await member.click("header a.brand");
await member.waitForURL((u) => u.pathname === "/");
await member.waitForSelector("aside.sidebar", { state: "visible", timeout: 10000 }).catch(() => {});
check("leaving the card by the site's logo: the home page keeps its sidebar",
  (await member.locator("aside.sidebar").boundingBox())?.height > 0);
await member.goBack();
await member.waitForSelector(".protected-gate", { state: "visible" });
check("back on the card: the sidebar is gone again", !(await member.locator("aside.sidebar").isVisible()));
await member.screenshot({ path: `${SHOTS}/protected-gate.png`, fullPage: true });
await unlock(member, "틀린 비밀번호");
await member.waitForSelector(".protected-gate .error", { timeout: 15000 });
check("wrong password: an error in the card, field cleared and focused",
  (await member.locator(".protected-gate .error").innerText()).includes("맞지 않습니다")
  && (await member.inputValue('.protected-gate input[name="post-password"]')) === ""
  && await member.evaluate(() => document.activeElement?.getAttribute("name") === "post-password"));
check("wrong password: still only the card", await onlyCard(member));
const historyBefore = await member.evaluate(() => { window.__samePage = true; return history.length; });
await unlock(member, POST_PW);
await member.waitForSelector(".entry-page .body-text, .entry-page .doc-p", { timeout: 30000 });
check("right password: the post appears in place (no navigation, no reload)",
  await member.evaluate((n) => window.__samePage === true && history.length === n, historyBefore) && member.url() === postUrl);
check("right password: the post's title is focused", await member.evaluate(() => document.activeElement?.classList.contains("entry-title")));
check("right password: the body is decrypted", (await member.locator(".entry-page .body-text, .entry-page .doc-p").innerText()).includes("비밀번호를 아는"));
check("no inline unlock box on the opened post", (await member.locator(".entry-page .unlock").count()) === 0);
await member.waitForSelector(".replies > .composer", { timeout: 30000 });
check("member, opened: the comment section appears", (await commentTrace(member)).section);
check("the thread was fetched again with the proof header", proofRequests.some((r) => r === `GET /api/entries/${postId}`), proofRequests.join(", "));
await member.locator(".replies > .composer .ProseMirror").fill(REPLY);
await member.locator('.replies > .composer button:has-text("댓글 달기")').click();
await member.waitForSelector(".reply-tree :is(.body-text, .doc)", { timeout: 30000 });
check("member: reply posted with the proof and shown decrypted", (await member.locator(".reply-tree :is(.body-text, .doc)").innerText()).includes(REPLY));
check("the reply was sent with the proof header", proofRequests.some((r) => r === "POST /api/entries"), proofRequests.join(", "));
check("member: the heading counts it", (await member.locator(".replies > h2").innerText()).includes("1"));
await member.screenshot({ path: `${SHOTS}/protected-comments-opened.png`, fullPage: true });
const replyId = (await (await owner.request.get(`${WEB}/api/entries/${postId}`)).json()).replies[0]?.id;
check("the author's API view has the reply", !!replyId);

// ---- another browser, no password ---------------------------------------------------------------
const stranger = await newPage();
const raw = await (await stranger.request.get(postUrl)).text();
check("server-rendered page holds no comment, id or count", !raw.includes(replyId) && !raw.includes(REPLY) && !raw.includes("replyCount"));
await stranger.goto(postUrl);
await stranger.waitForSelector(".protected-gate");
check("fresh browser: only the password card", await onlyCard(stranger) && !(await stranger.content()).includes(REPLY));
check("stranger, locked: no comment section, no count", JSON.stringify(await commentTrace(stranger)) === JSON.stringify({ section: false, tree: 0 }));
const strangerApi = await (await stranger.request.get(`${WEB}/api/entries/${postId}`)).text();
check("stranger's API answer: no replies and no trace", strangerApi.includes('"replies":[]') && !strangerApi.includes(replyId));
await stranger.goto(`${WEB}/`);
check("home list: the stranger sees no count", (await listCount(stranger, TITLE)) === 0);
await owner.goto(`${WEB}/`);
check("home list: the author sees the count", (await listCount(owner, TITLE)) === 1);
await stranger.screenshot({ path: `${SHOTS}/protected-comments-list.png`, fullPage: true });

await stranger.goto(postUrl);
await unlock(stranger, "틀린 비밀번호");
await stranger.waitForSelector(".protected-gate .error", { timeout: 15000 });
check("wrong password: still nothing", !(await commentTrace(stranger)).section);
await unlock(stranger, POST_PW);
await stranger.waitForSelector(".reply-tree :is(.body-text, .doc)", { timeout: 30000 });
check("stranger opens it: the comment shows, decrypted", (await stranger.locator(".reply-tree :is(.body-text, .doc)").innerText()).includes(REPLY));

// a password opened in this tab skips the card when coming back through the site
await stranger.evaluate(() => {
  window.__gateSeen = false;
  new MutationObserver(() => { if (document.querySelector(".protected-gate")) window.__gateSeen = true; })
    .observe(document.body, { subtree: true, childList: true });
});
await stranger.locator(".entry-page .author").first().click();
await stranger.waitForURL(/\/u\//);
await stranger.locator(".entry-card a", { hasText: TITLE }).first().click();
await stranger.waitForURL(postUrl);
await stranger.waitForSelector(".entry-page .body-text, .entry-page .doc-p", { timeout: 30000 });
await stranger.waitForSelector(".reply-tree :is(.body-text, .doc)", { timeout: 30000 });
check("remembered password: straight to the post and its comments, no card in between",
  await stranger.evaluate(() => window.__gateSeen === false));

// ---- a reply's permalink ------------------------------------------------------------------------
const linked = await newPage();
await linked.goto(`${WEB}/e/${replyId}`);
await linked.waitForSelector(".protected-gate");
check("locked reply permalink: only the password card", await onlyCard(linked) && !(await linked.content()).includes(REPLY));
await unlock(linked, POST_PW);
await linked.waitForSelector(".ancestors", { timeout: 30000 });
await linked.waitForFunction((t) => document.querySelector(".entry-page .body-text, .entry-page .doc-p")?.textContent?.includes(t), REPLY, { timeout: 30000 });
check("opened reply permalink shows the reply under its post", (await linked.locator(".ancestors").innerText()).includes(TITLE));

// ---- a post protected before access proofs ------------------------------------------------------
// Sealed in the page with WebCrypto exactly as the composer does, but stored without an access token.
const LEGACY_PW = `예전비밀번호-${run}`;
const legacyId = await owner.evaluate(async ({ pw, title }) => {
  const enc = new TextEncoder();
  const b64 = (u8) => btoa(String.fromCharCode(...new Uint8Array(u8)));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const material = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 }, material,
    { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const seal = async (payload) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode("bytelog:entry:v1") }, key,
      enc.encode(JSON.stringify(payload)));
    return { iterations: 600000, salt: b64(salt), iv: b64(iv), ciphertext: b64(ct) };
  };
  const post = async (json) => {
    const r = await fetch("/api/entries", { method: "POST", headers: { "X-Bytelog-Request": "1", "Content-Type": "application/json" }, body: JSON.stringify(json) });
    return (await r.json()).id;
  };
  const id = await post({ title, visibility: "protected", protection: await seal({ v: 1, body: "예전 본문", references: [], files: [] }) });
  await post({ parentId: id, protection: await seal({ v: 1, body: "예전 댓글", references: [], files: [] }) });
  return id;
}, { pw: LEGACY_PW, title: `예전 보호 글 ${run}` });
const legacyUrl = `${WEB}/e/${legacyId}`;
await stranger.goto(legacyUrl);
await unlock(stranger, LEGACY_PW);
await stranger.waitForSelector(".entry-page .body-text, .entry-page .doc-p", { timeout: 30000 });
await stranger.waitForTimeout(1500);
check("legacy post: opened by someone else, still no comments", !(await commentTrace(stranger)).section);
const puts = [];
owner.on("request", (r) => r.method() === "PUT" && r.url().endsWith(`/api/entries/${legacyId}/access`) && puts.push(r.postDataJSON()));
await owner.goto(legacyUrl);
await unlock(owner, LEGACY_PW);
await owner.waitForSelector(".reply-tree :is(.body-text, .doc)", { timeout: 30000 });
for (let i = 0; i < 30 && puts.length === 0; i++) await owner.waitForTimeout(200);
check("legacy post: the author's browser registers the proof on opening", puts.length === 1 && typeof puts[0]?.accessToken === "string");
await owner.waitForTimeout(500);
check("legacy post: then it has one", (await (await owner.request.get(`${WEB}/api/entries/${legacyId}`)).json()).accessUnset === false);
await stranger.goto(legacyUrl);
await unlock(stranger, LEGACY_PW);
await stranger.waitForSelector(".reply-tree :is(.body-text, .doc)", { timeout: 30000 });
check("legacy post: after that, others who open it see the comment", (await stranger.locator(".reply-tree :is(.body-text, .doc)").innerText()).includes("예전 댓글"));

check("the proof never travels in a URL", proofInUrl.length === 0, proofInUrl.join(", "));
check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
await browser.close();
console.log(`\n${fails === 0 ? "ALL PASSED" : `${fails} FAILED`}`);
process.exit(fails ? 1 : 0);
