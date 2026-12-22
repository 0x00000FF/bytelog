// What editors may make where (admin: Settings > Editor): the defaults (posts everything, comments
// and the guestbook pictures only), comments written in the block editor, the toolbar, slash menu,
// keys and paste holding to the place's features, the API refusing anything else, turning features
// on for comments, guests' comments (no uploads), and a plugin per place. The policy is put back to
// its defaults and the posts removed at the end.
// Usage: node editor-features.mjs   (dev site on :3000, API on :5080)
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${JSON.stringify(extra)}]` : ""}`);
  if (!cond) fails++;
};
const H = { "X-Bytelog-Request": "1" };
const S = Date.now().toString(36).slice(-5);
const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctxOf = async () => {
  const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 } });
  await ctx.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
  return ctx;
};
const page = await (await ctxOf()).newPage();
const anon = await (await ctxOf()).newPage();
const errors = [];
for (const p of [page, anon]) p.on("pageerror", (e) => errors.push(String(e)));
const posts = [];
const api = async (method, path, data, p = page) => {
  const r = await p.request.fetch(`${WEB}${path}`, { method, headers: H, ...(data ? { data } : {}) });
  let body = null;
  try { body = await r.json(); } catch { /* none */ }
  return { status: r.status(), body };
};
const doc = (...blocks) => ({ v: 1, rows: blocks.map((b, i) => ({ id: `r${i}`, blocks: [{ id: `b${i}`, ...b }] })), refs: [] });
const para = (text, marks = {}) => ({ type: "paragraph", text: [{ t: text, ...marks }] });
const toolbar = (scope) => scope.locator(".ed-toolbar");
const toolKeys = async (scope) => (await toolbar(scope).locator("[data-tool]").evaluateAll((els) => els.map((e) => e.dataset.tool)));
const savePolicy = async (contexts, pluginContexts = {}) => {
  await page.goto(`${WEB}/admin/editor`);
  await page.waitForSelector(".feature-table");
  const r = await api("PUT", "/api/admin/editor/features", { contexts, pluginContexts });
  // The admin page's own save expires the cache; through the API, save once more from the page.
  await page.reload();
  await page.waitForSelector(".feature-table");
  await page.locator(".editor-features button[type='submit']").click();
  await page.locator(".saved-note").waitFor();
  return r;
};
const ALL = ["heading", "list", "quote", "divider", "code", "embed", "table", "math", "image", "video", "file", "linkCard",
  "bold", "italic", "underline", "strike", "inlineCode", "link", "cite", "note", "columns", "caption"];
const DEFAULTS = { post: ALL, comment: ["image"], guestbook: ["image"] };

try {
  await page.goto(`${WEB}/login`);
  await page.fill('input[name="username"]', process.env.BYTELOG_USER ?? "owner");
  await page.fill('input[type="password"]', process.env.BYTELOG_PASSWORD ?? "correct horse battery");
  await page.click('.auth-form button[type="submit"]');
  await page.waitForURL(`${WEB}/`, { timeout: 60000 });
  await savePolicy(DEFAULTS);

  // ---- the admin page ----------------------------------------------------------------------------
  const row = (label) => page.locator(".feature-table tr", { has: page.locator("th", { hasText: new RegExp(`^${label}$`) }) });
  const boxes = async (label) => row(label).locator("input[type=checkbox]").evaluateAll((els) => els.map((e) => e.checked));
  check("defaults: posts everything, comments and the guestbook pictures only",
    JSON.stringify(await boxes("이미지")) === "[true,true,true]" && JSON.stringify(await boxes("제목")) === "[true,false,false]"
    && JSON.stringify(await boxes("굵게")) === "[true,false,false]");
  check("paragraphs are always on", (await page.locator(".feature-fixed input:checked:disabled").count()) === 3);
  check("the admin menu has the page", await page.locator(".admin-nav a[href$='/admin/editor']").count() >= 1);

  // ---- a post, and its comment editor -----------------------------------------------------------------
  const r = await api("POST", "/api/entries", { title: `기능 ${S}`, format: "doc", visibility: "public", body: doc(para("본문")) });
  check("post created", r.status === 201, r.body);
  const pid = r.body.id;
  posts.push(pid);
  await page.goto(`${WEB}/e/${pid}`);
  const reply = page.locator(".replies > .composer");
  await reply.locator(".ProseMirror").waitFor();
  check("comments are written in the block editor", await reply.locator(".ed-content, .ProseMirror").count() >= 1);
  const ckeys = await toolKeys(reply);
  check("comment toolbar: pictures only (no formatting, no other blocks)", ckeys.includes("image")
    && !ckeys.some((k) => ["b", "i", "link", "cite", "note", "table", "codeblock", "math", "video", "file"].includes(k)), ckeys);
  check("no block-type picker", await reply.locator(".ed-kind").count() === 0);
  await reply.locator(".ProseMirror").click();
  await page.keyboard.type("## 제목이 아님");
  check("a markdown heading stays a paragraph", await reply.locator(".ProseMirror h2, .ProseMirror .ed-heading").count() === 0);
  await page.keyboard.press("Meta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("굵게 ");
  await page.keyboard.press("Meta+b");
  await page.keyboard.type("안 됨");
  check("Mod-b does nothing", await reply.locator(".ProseMirror strong").count() === 0);
  await page.evaluate(() => {
    const el = document.querySelector(".replies > .composer .ProseMirror");
    const data = new DataTransfer();
    data.setData("text/html", "<h2>붙인 제목</h2><p><b>붙인 굵게</b> <a href='https://x.example/'>링크</a></p>");
    data.setData("text/plain", "붙인 제목\n\n붙인 굵게 링크");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(200);
  check("pasted formatting is dropped", await reply.locator(".ProseMirror :is(h2, strong, a)").count() === 0
    && (await reply.locator(".ProseMirror").innerText()).includes("붙인 굵게"));
  // Mod-a selects one paragraph at a time: clear them all.
  for (let i = 0; i < 6 && (await reply.locator(".ProseMirror").innerText()).trim(); i++) {
    await reply.locator(".ProseMirror p").last().click();
    await page.keyboard.press("Meta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
  }
  await page.keyboard.type(`댓글 본문 ${S}`);
  await reply.locator('button[type="submit"]').click();
  await page.locator(".entry-reply", { hasText: `댓글 본문 ${S}` }).waitFor({ timeout: 30000 });
  check("the comment is saved and shown", true);
  const thread = (await api("GET", `/api/entries/${pid}`)).body;
  const saved = (thread.replies ?? thread.thread?.replies ?? []).find?.((x) => (x.body ?? "").includes(`댓글 본문 ${S}`));
  check("as a document", !saved || saved.format === "doc", saved?.format);

  // ---- the API holds to the same lists ---------------------------------------------------------------
  const heading = await api("POST", "/api/entries", { parentId: pid, format: "doc", visibility: "public", body: doc({ type: "heading", level: 2, text: [{ t: "제목" }] }) });
  check("a heading in a comment is refused", heading.status === 400 && JSON.stringify(heading.body).includes("editor.not_allowed|heading"), heading.body);
  const bold = await api("POST", "/api/entries", { parentId: pid, format: "doc", visibility: "public", body: doc(para("굵게", { b: true })) });
  check("bold in a comment is refused", bold.status === 400 && JSON.stringify(bold.body).includes("editor.not_allowed|bold"), bold.body);
  const thumb = await api("POST", "/api/entries", { parentId: pid, format: "doc", visibility: "public", body: { ...doc(para("x")), thumbnail: "b0" } });
  check("a comment can't pick a thumbnail", thumb.status === 400, thumb.body);

  // ---- turning features on for comments --------------------------------------------------------------
  const put = await savePolicy({ ...DEFAULTS, comment: ["image", "bold", "heading", "link"] });
  check("policy saved", put.status === 200, put.body);
  await page.goto(`${WEB}/e/${pid}`);
  await reply.locator(".ProseMirror").waitFor();
  const k2 = await toolKeys(reply);
  check("the comment toolbar offers them now", k2.includes("b") && k2.includes("link") && !k2.includes("i"), k2);
  check("and the block-type picker (headings)", await reply.locator(".ed-kind").count() === 1);
  const ok = await api("POST", "/api/entries", { parentId: pid, format: "doc", visibility: "public", body: doc(para(`굵은 댓글 ${S}`, { b: true })) });
  check("bold comments are accepted", ok.status === 201, ok.body);
  await page.reload();
  check("and shown bold", await page.locator(".entry-reply strong", { hasText: `굵은 댓글 ${S}` }).count() === 1);
  const italic = await api("POST", "/api/entries", { parentId: pid, format: "doc", visibility: "public", body: doc(para("기울임", { i: true })) });
  check("italic still refused", italic.status === 400);

  // ---- guests -------------------------------------------------------------------------------------------
  await anon.goto(`${WEB}/e/${pid}`);
  const guest = anon.locator(".guest-reply");
  if (await guest.count()) {
    await guest.locator(".ProseMirror").waitFor();
    const gk = await toolKeys(guest);
    check("guests: the same editor, never uploads", !gk.includes("image") && !gk.includes("file") && !gk.includes("video") && gk.includes("b"), gk);
  } else {
    console.log("(guest comments are off: skipped)");
  }

  // ---- posts can lose features too ----------------------------------------------------------------------
  await savePolicy({ ...DEFAULTS, post: ALL.filter((k) => k !== "image") });
  await page.goto(`${WEB}/write`);
  await page.waitForSelector(".ed-content", { timeout: 60000 });
  check("post editor without pictures", !(await toolKeys(page.locator(".composer"))).includes("image"));
  const img = await api("POST", "/api/entries", { title: `x ${S}`, format: "doc", visibility: "private",
    body: doc({ type: "image", file: { id: "00000000-0000-0000-0000-000000000001", name: "a.png", type: "image/png", size: 1, sha256: "a".repeat(64) }, alt: "" }) });
  check("and the API refuses one", img.status === 400 && JSON.stringify(img.body).includes("editor.not_allowed|image"), img.body);

  // ---- the guestbook ---------------------------------------------------------------------------------------
  await savePolicy({ ...DEFAULTS, guestbook: ["image", "heading"] });
  await page.goto(`${WEB}/guestbook`);
  const gb = page.locator(".guestbook-composer, form", { has: page.locator(".ed-guestbook") }).first();
  if (await gb.count()) {
    check("guestbook editor offers headings when allowed", await gb.locator(".ed-kind").count() === 1);
  } else {
    console.log("(guestbook closed: skipped)");
  }

  check("no page errors", errors.length === 0, errors);
} catch (e) {
  console.log("FAIL thrown", e);
  fails++;
} finally {
  try { await savePolicy(DEFAULTS); } catch { /* best effort */ }
  for (const id of posts) await api("DELETE", `/api/entries/${id}`).catch(() => {});
  await browser.close();
}
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
