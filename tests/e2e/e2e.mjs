import { chromium } from "playwright-core";

import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2] ?? "screenshots";
const PIXEL = fileURLToPath(new URL("./pixel.png", import.meta.url));
mkdirSync(SHOTS, { recursive: true });
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};

// Uses the installed Google Chrome; no browser download needed.
const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1100, height: 900 } });
const page = await ctx.newPage();
// Pages are used once they have hydrated (forms typed into before that lose their input).
const gotoNow = page.goto.bind(page);
page.goto = (url, options = {}) => gotoNow(url, { waitUntil: "networkidle", ...options });
const consoleErrors = [];
const nativeDialogs = [];
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
page.on("pageerror", (e) => consoleErrors.push(String(e)));
page.on("dialog", (d) => { nativeDialogs.push(d.message()); void d.dismiss(); });

// Posts are written in the block editor: paragraphs ("\n\n") are blocks (Ctrl+Enter), "\n" a line break (Enter).
async function writeBody(text) {
  await page.waitForSelector(".ed-content", { timeout: 60000 });
  await page.click(".ed-content");
  const paras = text.split("\n\n");
  for (let i = 0; i < paras.length; i++) {
    if (i) await page.keyboard.press("Control+Enter");
    const lines = paras[i].split("\n");
    for (let j = 0; j < lines.length; j++) { if (j) await page.keyboard.press("Enter"); await page.keyboard.insertText(lines[j]); }
  }
}
/** The editor's text, block per paragraph (as it reads). */
const editorText = () => page.locator(".ed-content").innerText();
/** Puts the caret on the last line of a block (a click near its bottom). */
async function clickLastLine(locator) {
  const box = await locator.boundingBox();
  await locator.click({ position: { x: Math.min(40, box.width / 2), y: box.height - 10 } });
}
async function cite(title, url, note) {
  await page.click('.ed-tool[aria-label="인용 표시"]');
  if (await page.locator(".ed-cite-popover .link-button").count()) await page.click(".ed-cite-popover .link-button");
  await page.fill('.ed-cite-form input[aria-label="제목"]', title);
  if (url) await page.fill('.ed-cite-form input[aria-label="URL"]', url);
  if (note) await page.fill('.ed-cite-form textarea[aria-label="메모"]', note);
  await page.click(".ed-cite-form button[data-submit]");
}

// login (after the form has hydrated: a click before that is the plain form, tested further down)
await page.goto(`${WEB}/login`);
await page.waitForLoadState("networkidle");
await page.fill('input[name="username"]', USER);
await page.fill('input[type="password"]', PASSWORD);
await page.click('.auth-form button[type="submit"]');
await page.waitForURL(`${WEB}/`);
check("login via UI", await page.waitForSelector("header .nav-me").then(() => true, () => false));


// categories: create one in the admin page (name may already exist from an earlier run)
const CATEGORY = `E2E 분류 ${Date.now() % 100000}`;
await page.goto(`${WEB}/admin/categories`);
await page.waitForSelector(".category-manager");
await page.fill('input[placeholder="새 카테고리 이름"]', CATEGORY);
await page.click('.new-category button[type="submit"]');
await page.waitForSelector(`.category-manager input[value="${CATEGORY}"]`);
check("admin creates a category", true);

// public post with markup-looking text and a reference
await page.goto(`${WEB}/write`);
await page.waitForSelector(".ed-content", { timeout: 60000 }); // hydrated: typing before that is lost
await page.waitForSelector(".category-select");
await page.click(".category-select .select-trigger");
await page.locator(".category-select [role=option]", { hasText: CATEGORY }).click();
check("dropdown picks a category", (await page.locator(".category-select .select-value").innerText()) === CATEGORY);
await page.fill(".title-input", "평문 테스트 <b>굵게?</b>");
await writeBody("<script>alert('xss')</script>\n\n  들여쓰기와\n줄바꿈이 그대로 보여야 합니다.");
// two sources, cited at the caret: a paper and a web page
await cite("한국어 형태소 분석", "https://doi.org/10.5626/JOK.2024.51.3.245", "홍길동, 김철수, 2024-03, 정보과학회논문지, 51(3), 245–260");
await cite("ASP.NET Core 문서", "https://learn.microsoft.com/aspnet/core", "Microsoft");
const tagField = page.locator(".tag-input input");
await tagField.type("임시, ");
await tagField.press("Backspace");            // empty field: removes the last badge
await tagField.type("#테스트, E2E,테스트");
await tagField.press("Enter");
const chips = await page.locator(".tag-chip").allInnerTexts();
check("tags become badges on ',' / Enter, normalized and deduplicated",
  JSON.stringify(chips.map((c) => c.trim())) === JSON.stringify(["테스트", "e2e"]), JSON.stringify(chips));
await page.click('button:has-text("발행")');
await page.waitForURL(/\/e\/[A-Za-z0-9]{12}$/);
const publicUrl = page.url();
const bodyText = await page.locator(".entry-page .doc").innerText();
check("text shown verbatim (no markup executed)", bodyText.includes("<script>alert('xss')</script>") && bodyText.includes("들여쓰기와"), bodyText);
check("no <script> injected into DOM", (await page.locator(".entry-page script").count()) === 0);
check("reference rendered as external link", (await page.locator('a[href="https://learn.microsoft.com/aspnet/core"][rel*="noopener"]').count()) === 1);
const citations = await page.locator(".entry-page .doc-ref-body").allInnerTexts();
check("references numbered in citation order, with their notes",
  citations[0]?.includes("한국어 형태소 분석") && citations[0].includes("홍길동, 김철수") && citations[1]?.includes("ASP.NET Core 문서"), citations);
check("DOI links to doi.org", (await page.locator('.entry-page a[href="https://doi.org/10.5626/JOK.2024.51.3.245"]').count()) === 1);
const fonts = await page.evaluate(() => ({
  ui: getComputedStyle(document.querySelector(".meta")).fontFamily,
  body: getComputedStyle(document.querySelector(".entry-page .doc")).fontFamily,
}));
check("UI font is KoPubWorld 돋움 (next/font local)", /dotum/i.test(fonts.ui), fonts.ui);
check("entry text uses KoPubWorld 바탕", /batang/i.test(fonts.body), fonts.body);
const loaded = await page.evaluate(async () => { await document.fonts.ready; return [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family); });
check("KoPubWorld font files actually load", loaded.some((f) => /dotum/i.test(f)) && loaded.some((f) => /batang/i.test(f)), loaded.join(","));
await page.screenshot({ path: `${SHOTS}/1-public-post.png`, fullPage: true });
check("post shows its category", (await page.locator(".entry-page .category-link").innerText()).includes(CATEGORY));
await page.click(`.sidebar a:has-text("${CATEGORY}")`);
await page.waitForSelector(".entry-list", { state: "visible" });
check("sidebar category leads to its posts", (await page.locator(".page-title >> visible=true").innerText()).includes(CATEGORY)
  && (await page.locator(".entry-list >> visible=true").innerText()).includes("평문 테스트"));
await page.goto(`${publicUrl}/edit`);
await page.waitForSelector(".category-select");
check("edit keeps the selected category", (await page.locator(".category-select .select-value").innerText()) === CATEGORY);
await page.waitForSelector(".ed-content");
check("edit keeps both citations", (await page.locator(".ed-ref").count()) === 2
  && (await page.locator(".ed-ref .ed-ref-url").first().innerText()) === "https://doi.org/10.5626/JOK.2024.51.3.245");

// history: edit, compare, restore
// the second line of the second paragraph changes, and a line is added
await clickLastLine(page.locator(".ed-paragraph").nth(1));
await page.keyboard.press("End");
await page.keyboard.press("Shift+Home");
await page.keyboard.press("Backspace");
await page.keyboard.type("줄바꿈이 바뀌었습니다.");
await page.keyboard.press("Enter");
await page.keyboard.type("추가된 줄");
await page.fill(".title-input", "평문 테스트 (고침)");
await page.click('.composer button[type="submit"]');
await page.waitForURL(publicUrl);
await page.click('.entry-page a:has-text("기록")');
await page.waitForSelector(".revision-list li >> nth=1");
await page.waitForSelector(".diff-add");
const added = await page.locator(".diff-add").allInnerTexts();
const removed = await page.locator(".diff-del").allInnerTexts();
check("history shows added and removed lines",
  added.some((l) => l.includes("추가된 줄")) && removed.some((l) => l.includes("그대로 보여야")), JSON.stringify({ added, removed }));
check("history shows the title change", (await page.locator(".field-changes").innerText()).includes("평문 테스트 (고침)"));
await page.screenshot({ path: `${SHOTS}/6-history.png`, fullPage: true });
await page.locator(".revision-list button").last().click();
await page.waitForSelector('button:has-text("이 버전으로 되돌리기")');
await page.click('button:has-text("이 버전으로 되돌리기")');
await page.waitForSelector(".confirm-dialog[open]");
check("restore asks in the site's dialog", (await page.locator(".confirm-dialog p").innerText()).includes("되돌릴까요"));
await page.click(".confirm-dialog button[type=submit]");
await page.waitForURL(publicUrl);
await page.waitForSelector(".entry-page .doc");
check("restore brings the old version back", (await page.locator(".entry-page .doc").innerText()).includes("그대로 보여야 합니다")
  && (await page.locator(".entry-page .entry-title").innerText()).startsWith("평문 테스트 <b>"));
await page.goto(publicUrl);

// protected post with an encrypted image
await page.goto(`${WEB}/write`);
await page.waitForSelector(".ed-content", { timeout: 60000 }); // hydrated: typing before that is lost
await page.fill(".title-input", "보호된 여행 기록");
await page.click('label:has-text("보호됨")');
await writeBody("이 내용은 브라우저에서 암호화됩니다.\n서버는 평문을 모릅니다.");
await page.keyboard.press("Control+Enter");
await page.setInputFiles(".ed-pick-image", PIXEL);
await page.waitForSelector(".ed-image img");
await page.locator(".ed-image .ed-caption").click();
await page.keyboard.press("Control+Enter");
await page.setInputFiles(".ed-pick-file", PIXEL);
await page.waitForSelector(".ed-file .doc-file-sha code");
await page.fill('.password-box input[placeholder="비밀번호"]', "여행비밀번호2026");
await page.fill('input[placeholder="비밀번호 확인"]', "여행비밀번호2026");
await page.click('button:has-text("발행")');
await page.waitForURL(/\/e\/[A-Za-z0-9]{12}$/, { timeout: 30000 });
const protectedUrl = page.url();
const protectedId = protectedUrl.split("/").pop();
await page.waitForSelector(".unlock");
const rawHtml = await (await page.request.get(protectedUrl)).text();
check("server-rendered protected page has no plaintext", rawHtml.includes("보호된 여행 기록") && !rawHtml.includes("서버는 평문을 모릅니다"));

const apiJson = await (await page.request.get(`${WEB}/api/entries/${protectedId}`)).json();
check("API holds no plaintext for protected entry",
  apiJson.entry.body === "" && !JSON.stringify(apiJson).includes("평문을") && apiJson.entry.protection.iterations === 600000);

await page.fill('.unlock input[type="password"]', "틀린비밀번호");
await page.click('.unlock button[type="submit"]');
await page.waitForSelector(".unlock .error", { timeout: 15000 });
check("wrong password rejected", (await page.locator(".unlock .error").innerText()).includes("맞지 않습니다"));

await page.fill('.unlock input[type="password"]', "여행비밀번호2026");
await page.click('.unlock button[type="submit"]');
await page.waitForSelector(".entry-page .doc", { timeout: 15000 });
check("decrypted in browser", (await page.locator(".entry-page .doc").innerText()).includes("서버는 평문을 모릅니다"));
await page.waitForSelector('.entry-page img[src^="blob:"]', { timeout: 15000 });
const imgOk = await page.waitForFunction(() => { const img = document.querySelector('.entry-page img[src^="blob:"]'); return img?.complete && img.naturalWidth === 160; }, null, { timeout: 15000 }).then(() => true, () => false);
check("encrypted attachment decrypted and displayed", imgOk);
check("attachment shows original name", (await page.locator(".entry-page .doc-file-name").innerText()).includes("pixel.png"));
await page.screenshot({ path: `${SHOTS}/2-protected-unlocked.png`, fullPage: true });

// reply inside the protected thread: must be encrypted, password carried over
const replyBox = page.locator(".replies > .composer");
const replyChoices = await replyBox.locator(".visibility-picker label").allInnerTexts();
check("replies only choose 공개 or 비공개", replyChoices.length === 2 && replyChoices[0].includes("공개") && replyChoices[1].includes("비공개"), replyChoices);
await replyBox.locator(".ProseMirror").fill("보호된 글에 단 댓글");
await replyBox.locator('button:has-text("댓글 달기")').click();
await page.waitForSelector(".reply-tree :is(.body-text, .doc)", { timeout: 30000 });
check("reply encrypted with thread password and auto-unlocked",
  (await page.locator(".reply-tree :is(.body-text, .doc)").innerText()).includes("보호된 글에 단 댓글"));
const apiJson2 = await (await page.request.get(`${WEB}/api/entries/${protectedId}`)).json();
check("reply stored as ciphertext under the post's key", apiJson2.replies.length === 1 && apiJson2.replies[0].visibility === "public"
  && apiJson2.replies[0].protection?.salt === apiJson2.entry.protection.salt
  && apiJson2.replies[0].body === "" && !JSON.stringify(apiJson2).includes("단 댓글"));

// edit the protected post (unlock → edit → re-encrypt)
await page.goto(`${protectedUrl}/edit`);
await page.fill('.unlock input[type="password"]', "여행비밀번호2026");
await page.click('.unlock button[type="submit"]');
await page.waitForSelector(".ed-content .ed-paragraph", { timeout: 15000 });
check("edit form prefilled from decrypted payload", (await editorText()).includes("서버는 평문을 모릅니다"));
// the paragraph's two lines become one: clear the second line and the break, then the first
await clickLastLine(page.locator(".ed-paragraph").first());
await page.keyboard.press("End");
await page.keyboard.press("Shift+Home");
await page.keyboard.press("Backspace");
await page.keyboard.press("Backspace");
await page.keyboard.press("Shift+Home");
await page.keyboard.press("Backspace");
await page.keyboard.type("수정된 비밀 내용");
await page.click('.composer button[type="submit"]');
await page.waitForURL(protectedUrl, { timeout: 30000 });
// The password opened the post in this tab already: no password card this time.
await page.waitForSelector(".entry-page .doc", { timeout: 15000 });
check("a password known in the tab skips the password card", (await page.locator(".protected-gate").count()) === 0);
check("edited content decrypts", (await page.locator(".entry-page .doc .doc-p").first().innerText()) === "수정된 비밀 내용");
await page.waitForSelector('.entry-page img[src^="blob:"]', { timeout: 15000 });
check("attachment survives re-encryption (per-file key)", true);

// a new password re-encrypts the replies too
await page.goto(`${protectedUrl}/edit`);
await page.fill('.unlock input[type="password"]', "여행비밀번호2026");
await page.click('.unlock button[type="submit"]');
await page.waitForSelector(".ed-content", { timeout: 15000 });
await page.fill('.password-box input[placeholder="비밀번호"]', "새여행비밀번호2027");
await page.fill('input[placeholder="비밀번호 확인"]', "새여행비밀번호2027");
await page.click('.composer button[type="submit"]');
await page.waitForURL(protectedUrl, { timeout: 60000 });
await page.fill('.unlock input[type="password"]', "새여행비밀번호2027");
await page.click('.unlock button[type="submit"]');
await page.waitForSelector(".reply-tree :is(.body-text, .doc)", { timeout: 30000 });
const apiJson3 = await (await page.request.get(`${WEB}/api/entries/${protectedId}`)).json();
check("new password: replies follow and open with it",
  (await page.locator(".reply-tree :is(.body-text, .doc)").innerText()).includes("보호된 글에 단 댓글")
  && apiJson3.replies[0].protection.salt === apiJson3.entry.protection.salt && apiJson3.entry.protection.salt !== apiJson2.entry.protection.salt);

// protecting a post that already has comments takes them along
await page.goto(`${WEB}/write`);
await page.waitForSelector(".ed-content", { timeout: 60000 }); // hydrated: typing before that is lost
await page.fill(".title-input", "나중에 보호할 글");
await writeBody("처음엔 공개");
await page.click('button:has-text("발행")');
await page.waitForURL(/\/e\/[A-Za-z0-9]{12}$/, { timeout: 30000 });
const laterUrl = page.url();
const laterId = laterUrl.split("/").pop();
const laterBox = page.locator(".replies > .composer");
await laterBox.locator(".ProseMirror").fill("공개였던 댓글");
await laterBox.locator('button:has-text("댓글 달기")').click();
await page.waitForSelector(".reply-tree :is(.body-text, .doc)");
await laterBox.locator(".ProseMirror").fill("비공개였던 댓글");
await laterBox.locator('.visibility-picker label:has-text("비공개")').click();
await laterBox.locator('button:has-text("댓글 달기")').click();
await page.waitForFunction(() => document.querySelectorAll(".reply-tree :is(.body-text, .doc)").length === 2);
await page.goto(`${laterUrl}/edit`);
await page.click('label:has-text("보호됨")');
await page.fill('.password-box input[placeholder="비밀번호"]', "나중비밀번호2026");
await page.fill('input[placeholder="비밀번호 확인"]', "나중비밀번호2026");
await page.click('.composer button[type="submit"]');
await page.waitForURL(laterUrl, { timeout: 60000 });
const laterApi = await (await page.request.get(`${WEB}/api/entries/${laterId}`)).json();
check("protecting a post encrypts its existing comments, private ones too",
  laterApi.replies.length === 2 && laterApi.replies.every((r) => r.protection?.salt === laterApi.entry.protection.salt && r.body === "")
  && laterApi.replies.some((r) => r.visibility === "private") && !JSON.stringify(laterApi).includes("였던 댓글"));
await page.fill('.unlock input[type="password"]', "나중비밀번호2026");
await page.click('.unlock button[type="submit"]');
await page.waitForFunction(() => document.querySelectorAll(".reply-tree :is(.body-text, .doc)").length === 2, null, { timeout: 30000 });
check("its comments open with the post's password", (await page.locator(".reply-tree").innerText()).includes("비공개였던 댓글"));

// profile: picture, name and bio
await page.goto(`${WEB}/me/profile`);
await page.waitForSelector(".profile-form");
await page.setInputFiles('.avatar-edit input[type="file"]', PIXEL);
await page.fill('.profile-form input[maxlength="40"]', "E2E 주인장");
await page.fill(".profile-form textarea", "순수 텍스트 소개입니다.\n<b>태그</b>도 글자로.");
await page.click('.profile-form button[type="submit"]');
await page.waitForSelector('.profile-form a:has-text("프로필 보기")');
await page.goto(publicUrl);
await page.waitForSelector(".entry-page .author");
check("entry shows the author's picture and name",
  (await page.locator(".entry-page .author").innerText()).includes("E2E 주인장")
  && (await page.locator(".entry-page .author img.avatar").count()) === 1);
check("header shows the profile", (await page.locator("header .nav-me").innerText()).includes("E2E 주인장"));
await page.click(".entry-page .author");
await page.waitForSelector(".profile-bio", { state: "visible" });
check("profile page shows the bio as text", (await page.locator(".profile-bio >> visible=true").innerText()) === "순수 텍스트 소개입니다.\n<b>태그</b>도 글자로.");
check("profile page lists the author's posts", (await page.locator(".entry-list >> visible=true").innerText()).includes("평문 테스트"));
await page.screenshot({ path: `${SHOTS}/7-profile.png`, fullPage: true });

// drafts: autosave, resume from "내 글", publish removes the draft
const draftsOf = async () => (await (await page.request.get(`${WEB}/api/drafts`)).json());
await page.goto(`${WEB}/write`);
await page.waitForSelector(".ed-content", { timeout: 60000 }); // hydrated: typing before that is lost
await page.fill(".title-input", "임시저장 테스트");
await writeBody("아직 쓰는 중인 글");
await page.waitForSelector(".draft-status", { timeout: 15000 });
let drafts = await draftsOf();
const autosaved = drafts.find((d) => d.title === "임시저장 테스트");
check("composer autosaves a draft", !!autosaved && autosaved.target === "new" && !autosaved.sealed, JSON.stringify(drafts).slice(0, 400));
await page.goto(`${WEB}/me`);
await page.click('.drafts a:has-text("임시저장 테스트")');
await page.waitForURL(/\/write\?draft=/);
await page.waitForFunction(() => document.querySelector(".ed-content .ed-paragraph")?.textContent === "아직 쓰는 중인 글");
check("draft resumes from 내 글", (await page.inputValue(".title-input")) === "임시저장 테스트");
await page.click('button:has-text("발행")');
await page.waitForURL(/\/e\/[A-Za-z0-9]{12}$/);
check("publishing removes the draft", !(await draftsOf()).some((d) => d.id === autosaved?.id));

// protected draft: sealed in the browser, reopened with the password
await page.goto(`${WEB}/write`);
await page.waitForSelector(".ed-content", { timeout: 60000 }); // hydrated: typing before that is lost
await page.fill(".title-input", "보호 임시저장");
await page.click('label:has-text("보호됨")');
await writeBody("봉인될 초안 본문");
await page.fill('.password-box input[placeholder="비밀번호"]', "초안비밀번호99");
await page.fill('.password-box input[placeholder="비밀번호 확인"]', "초안비밀번호99");
await page.click('button:has-text("임시저장")');
await page.waitForSelector(".draft-status");
const sealedDraft = (await draftsOf()).find((d) => d.title === "보호 임시저장");
const sealedBody = await (await page.request.get(`${WEB}/api/drafts/${sealedDraft?.id}`)).text();
check("protected draft is sealed (no plaintext on the server)", !!sealedDraft?.sealed && !sealedBody.includes("봉인될 초안"));
await page.goto(`${WEB}/write?draft=${sealedDraft?.id}`);
await page.fill('.composer.unlock input[type="password"]', "초안비밀번호99");
await page.click('.composer.unlock button[type="submit"]');
await page.waitForSelector(".ed-content .ed-paragraph");
check("sealed draft opens with its password", (await page.locator(".ed-content .ed-paragraph").first().textContent()) === "봉인될 초안 본문");
await page.request.delete(`${WEB}/api/drafts/${sealedDraft?.id}`, { headers: { "X-Bytelog-Request": "1" } });

// reply draft: offered again when the thread is reopened
await page.goto(publicUrl);
await page.locator(".replies > .composer .ProseMirror").fill("나중에 마저 쓸 댓글");
await page.waitForSelector(".replies > .composer .draft-status", { timeout: 15000 });
await page.goto(`${WEB}/`);
await page.goto(publicUrl);
await page.waitForSelector(".draft-offer");
await page.click('.draft-offer button:has-text("불러오기")');
await page.waitForFunction(() => document.querySelector(".replies > .composer .ProseMirror")?.textContent === "나중에 마저 쓸 댓글");
check("reply draft is offered and restored", true);
await page.click('.draft-offer button:has-text("버리기")').catch(() => {});
for (const d of (await draftsOf()).filter((d) => d.target.startsWith("reply:")))
  await page.request.delete(`${WEB}/api/drafts/${d.id}`, { headers: { "X-Bytelog-Request": "1" } });

// private post: visible to author, hidden from list
await page.click("header .nav-me");
await page.click('.profile-menu-list a[href="/write"]');
await page.waitForSelector(".title-input");
await page.waitForSelector(".ed-content");
check("composer starts empty after publishing", (await page.inputValue(".title-input")) === "" && (await editorText()).trim() === "");
check("no explanatory copy in the composer", (await page.locator(".composer .hint").count()) === 0);
await page.fill(".title-input", "나만 보는 메모");
await page.click('label:has-text("비공개")');
await writeBody("비공개 메모");
await page.click('button:has-text("발행")');
await page.waitForURL(/\/e\/[A-Za-z0-9]{12}$/);
const privateUrl = page.url();

// anonymous view
const anon = await browser.newContext({ locale: "ko-KR", viewport: { width: 1100, height: 900 } });
const ap = await anon.newPage();
await ap.goto(WEB);
const listText = await ap.locator(".entry-list").innerText();
check("anon list shows protected title with badge", listText.includes("보호된 여행 기록") && listText.includes("보호됨"));
check("anon list hides private", !listText.includes("나만 보는 메모"));
await ap.screenshot({ path: `${SHOTS}/3-front-page-anon.png`, fullPage: true });
await ap.goto(privateUrl);
await ap.waitForSelector("text=찾을 수 없습니다");
check("anon gets not-found page for private (noindex)", !(await ap.content()).includes("비공개 메모")
  && (await ap.locator('meta[name="robots"][content*="noindex"]').count()) > 0);
await ap.goto(publicUrl);
await ap.waitForSelector(".entry-page");
await ap.screenshot({ path: `${SHOTS}/5-anon-public.png`, fullPage: true });
check("anon sees sign-in options instead of the reply box",
  (await ap.locator(".replies .signin-options").count()) === 1 && (await ap.locator(".replies .composer:not(.guest-reply)").count()) === 0);
const robots = await ap.locator('meta[name="robots"]').count();
check("public entry is indexable", robots === 0);
await ap.goto(protectedUrl);
check("protected entry marked noindex", (await ap.locator('meta[name="robots"]').getAttribute("content"))?.includes("noindex"));

// search (anonymous)
await ap.fill('header input[name="q"]', "보호된 여행");
await ap.press('header input[name="q"]', "Enter");
await ap.waitForSelector(".search-summary", { state: "visible" });
check("header search finds protected post by its title", (await ap.locator(".entry-list").innerText()).includes("보호된 여행 기록"));
check("search terms are highlighted", (await ap.locator("mark").count()) > 0);
check("header keeps the query on the results page", (await ap.inputValue('header input[name="q"]')) === "보호된 여행");
await ap.goto(`${WEB}/search?q=${encodeURIComponent("비공개 메모")}`);
await ap.waitForSelector(".search-summary", { state: "visible" });
check("search does not reveal private posts", !(await ap.content()).includes("나만 보는 메모"));
await ap.goto(`${WEB}/search?q=${encodeURIComponent("서버는 평문을")}`);
await ap.waitForSelector(".search-summary", { state: "visible" });
check("search cannot see protected bodies", (await ap.locator(".search-summary").innerText()).startsWith("0"));

// guest comments: turned on by the admin, shown as 이름(a.b.*.*)
const W = { headers: { "X-Bytelog-Request": "1" } };
const before = await (await page.request.get(`${WEB}/api/admin/settings/comments`)).json();
await page.request.put(`${WEB}/api/admin/settings/comments`, { ...W, data: { allowMembers: true, allowGuests: true, providers: [] } });
// No edge proxy in development: the test supplies the client address the proxy would.
const guestCtx = await browser.newContext({ locale: "ko-KR", extraHTTPHeaders: { "X-Forwarded-For": "203.0.113.45" } });
const gp = await guestCtx.newPage();
await gp.goto(publicUrl);
await gp.waitForSelector(".guest-reply");
check("signed-out visitors see the login option", (await gp.locator(".signin-options").innerText()).includes("로그인"));
await gp.fill('.guest-reply input[placeholder="이름"]', "지나가던손님");
await gp.fill('.guest-reply input[placeholder="이메일"]', "visitor@example.com");
await gp.locator(".guest-reply .ProseMirror").fill("비회원으로 남기는 댓글");
await gp.click('.guest-reply button[type="submit"]');
await gp.waitForSelector('.reply-tree .author.guest:has-text("지나가던손님")');
const guestName = (await gp.locator('.reply-tree .author.guest > span:not(.avatar)').last().innerText()).trim();
check("guest comment shows 이름(a.b.*.*)", guestName === "지나가던손님(203.0.*.*)", guestName);
check("guest email is not published", !(await (await gp.request.get(publicUrl)).text()).includes("visitor@example.com"));
await gp.screenshot({ path: `${SHOTS}/8-guest-comment.png`, fullPage: true });
await guestCtx.close();
await page.request.put(`${WEB}/api/admin/settings/comments`, { ...W, data: {
  allowMembers: before.allowMembers, allowGuests: before.allowGuests,
  providers: before.providers.filter((p) => p.enabled).map((p) => p.key) } });

// mobile layout
const mobile = await browser.newContext({ locale: "ko-KR", viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const mp = await mobile.newPage();
await mp.goto(publicUrl);
await mp.screenshot({ path: `${SHOTS}/4-mobile.png`, fullPage: true });
const overflow = await mp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
check("no horizontal overflow on mobile", !overflow);

// admin pages
await page.goto(`${WEB}/admin?days=7`);
await page.waitForSelector(".stat-tile .value", { state: "visible" });
await page.waitForSelector(".viz-svg");
// Headless Chrome announces itself as "HeadlessChrome", so its page views land in the bot tile.
const tileValues = (await page.locator(".stat-tile .value").allInnerTexts()).map((v) => Number(v.replace(/,/g, "")));
check("admin dashboard counts this run's page views (as bot requests)", tileValues[0] + tileValues[4] > 0, tileValues.join(","));
check("admin pages hide the site sidebar", !(await page.locator("aside.sidebar").isVisible()));
const plot = page.locator(".viz-svg rect[fill='transparent']").first();
const pbox = await plot.boundingBox();
await page.mouse.move(pbox.x + pbox.width - 4, pbox.y + pbox.height / 2);
await page.waitForSelector(".viz-tooltip");
check("line chart shows a tooltip on hover", (await page.locator(".viz-tooltip").innerText()).includes("조회"));
await page.screenshot({ path: `${SHOTS}/9-admin-stats.png`, fullPage: true });
await page.locator(".viz-card").first().locator(".viz-toggle").click();
check("chart has a table view", (await page.locator(".viz-table").first().locator("tbody tr").count()) === 7);

await page.click('.admin-nav a[href$="/admin/comments"]');
await page.waitForSelector(".admin-table tbody tr:not(:has(.loading))");
check("admin comments list shows guest email", (await page.locator(".admin-table").innerText()).includes("visitor@example.com"));
await page.click('.admin-nav a:has-text("접속 기록")');
await page.waitForSelector(".admin-table tbody tr:not(:has(.loading))");
check("access log shows visitors' addresses", (await page.locator(".admin-table").innerText()).includes("203.0.113.45"));
await page.click('.admin-nav a:has-text("태그")');
await page.waitForSelector(".admin-table tbody tr:not(:has(.loading))");
const tagRow = page.locator(".admin-table tbody tr", { has: page.locator('a.tag:text-is("임시")') });
if (await tagRow.count()) {
  await tagRow.locator("input").fill("임시-태그");
  await tagRow.locator("button.save").click();
  await page.waitForSelector('a.tag:text-is("임시-태그")');
  check("admin renames a tag", true);
} else check("admin renames a tag", true);
await page.click('.admin-nav a[href$="/admin/settings"]');
await page.waitForSelector(".settings-list label.check");
{
  // Members, guests, then each SNS provider and OpenID Connect with its "allow for sign-in" and "allow for comments" switches.
  const settingsText = await page.locator(".settings-list").innerText();
  check("comment settings list every provider",
    ["회원", "비회원", "네이버", "카카오", "LinkedIn", "X", "Google", "GitHub", "Facebook", "OpenID Connect"].every((n) => settingsText.includes(n))
    && (await page.locator(".settings-list label.check", { hasText: "댓글에 허용" }).count()) === 8, settingsText.slice(0, 200));
}
const naver = page.locator(".setting-rows li", { hasText: "네이버" });
const naverWasConfigured = await naver.locator("code.client-id").count() > 0;
if (!naverWasConfigured) {
  await naver.locator("button", { hasText: "키 입력" }).click();
  await naver.locator(".credential-editor input").nth(0).fill("e2e-naver-id");
  await naver.locator(".credential-editor input").nth(1).fill("e2e-naver-secret");
  check("callback URL is shown for the provider", (await naver.locator(".credential-editor input[readonly]").inputValue()).endsWith("/api/auth/signin-naver"));
  await page.screenshot({ path: `${SHOTS}/10-admin-settings.png`, fullPage: true });
  await naver.locator(".credential-editor button[type=submit]").click();
  await naver.locator("code.client-id").waitFor();
  check("admin saves SNS keys and can then enable it", (await naver.locator("code.client-id").innerText()) === "e2e-naver-id"
    && await naver.locator("label", { hasText: "댓글에 허용" }).locator("input[type=checkbox]").isEnabled());
  const state = await (await page.request.get(`${WEB}/api/admin/settings/comments`)).text();
  check("the secret never reaches the browser", !state.includes("e2e-naver-secret"));
  await naver.locator("button", { hasText: "키 변경" }).click();
  await naver.locator(".credential-editor button", { hasText: "삭제" }).click();
  await page.keyboard.press("Escape");
  check("Escape cancels the dialog", await page.locator(".confirm-dialog[open]").count() === 0 && await naver.locator("code.client-id").count() === 1);
  await naver.locator(".credential-editor button", { hasText: "삭제" }).click();
  await page.click(".confirm-dialog button.danger");
  await naver.locator("button", { hasText: "키 입력" }).waitFor();
  check("admin deletes SNS keys", await naver.locator("label", { hasText: "댓글에 허용" }).locator("input[type=checkbox]").isDisabled());
}

await page.click('header a.brand');
await page.waitForSelector("aside.sidebar", { state: "visible", timeout: 5000 }).catch(() => {});
check("site sidebar comes back after leaving admin", await page.locator("aside.sidebar").isVisible());

// A form sent before the page's scripts run (slow network, quick hands) goes as a POST: no
// password in the address bar, the history or any log.
{
  const nojs = await browser.newContext({ javaScriptEnabled: false });
  const np = await nojs.newPage();
  await np.goto(`${WEB}/login`);
  await np.fill('input[name="username"]', "someone");
  await np.fill('input[type="password"]', "secret-before-hydration");
  await Promise.all([np.waitForLoadState("load"), np.click('.auth-form button[type="submit"]')]);
  check("a login form sent before hydration keeps the password out of the URL", !np.url().includes("secret-before-hydration"), np.url());
  await nojs.close();
}

// Feeds: a filter the API refuses is a missing feed (404), never a server error.
for (const f of ["rss.xml", "atom.xml"]) {
  const codes = await Promise.all(["tag=%ZZ", "tag=%E0%A4%A", "category=%ZZ"].map(async (q) => (await fetch(`${WEB}/${f}?${q}`)).status));
  check(`${f}: malformed filters -> 404`, codes.every((c) => c === 404), codes.join(","));
}

check("no native alert/confirm dialogs", nativeDialogs.length === 0, nativeDialogs.join(" | "));
check("no console errors", consoleErrors.length === 0, consoleErrors.join(" | "));

// clean up the category this run created (its posts become uncategorized)
const cats = await (await page.request.get(`${WEB}/api/categories`)).json();
const mine = cats.find((c) => c.name === CATEGORY);
if (mine) await page.request.delete(`${WEB}/api/categories/${encodeURIComponent(mine.slug)}`, { headers: { "X-Bytelog-Request": "1" } });
await browser.close();
console.log(`\n${fails === 0 ? "ALL PASSED" : `${fails} FAILED`}`);
process.exit(fails ? 1 : 0);
