// References of three kinds (web page, publication, post on this blog) in the post editor: the
// same form, with the kind to choose, for the first source, for a new one beside sources already
// there, and for one opened from its citation. A post's title fills in from its address. What is
// malformed is marked and not inserted. The post shows each kind as it is cited.
// The posts are removed at the end.
// Usage: node refs.mjs [screenshot dir]   (dev site on :3000, API on :5080)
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
const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 1000 } });
await ctx.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("dialog", (d) => { errors.push(`native dialog: ${d.message()}`); void d.dismiss(); });
const created = [];

const pop = () => page.locator(".ed-cite-popover");
const kinds = () => pop().locator(".ed-ref-kinds button");
const fields = () => pop().locator("[data-field]").evaluateAll((els) => els.map((e) => e.dataset.field));
const field = (f) => pop().locator(`[data-field="${f}"]`);
const pressed = () => pop().locator('.ed-ref-kinds button[aria-pressed="true"]').innerText();
const citeTool = () => page.locator('button.ed-tool[aria-label="인용 표시"]');
async function openCite() {
  await citeTool().click();
  await pop().waitFor();
}

try {
  await page.goto(`${WEB}/login`);
  await page.fill('input[name="username"]', USER);
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('.auth-form button[type="submit"]');
  await page.waitForURL(`${WEB}/`, { timeout: 60000 });

  // A post to cite.
  const target = await (await page.request.post(`${WEB}/api/entries`, { headers: H, data: { title: `인용될 글 ${S}`, body: "본문", visibility: "public" } })).json();
  created.push(target.id);

  await page.goto(`${WEB}/write`);
  await page.waitForSelector(".ed-content", { timeout: 60000 });
  await page.fill(".title-input", `레퍼런스 형식 ${S}`);
  await page.locator(".ed-content").click();
  await page.keyboard.type("논문을 인용한다");

  // ---- the first source: the kinds, and a publication ---------------------------------------------
  await openCite();
  check("first source: the kinds to choose", (await kinds().allInnerTexts()).join("|") === "웹 페이지|출판물|이 블로그의 글", await kinds().allInnerTexts());
  check("first source: a web page to begin with", (await pressed()) === "웹 페이지" && (await fields()).join() === "title,url,authors,note", await fields());
  await kinds().nth(1).click();
  check("publication: its fields", (await fields()).join() === "title,authors,date,publisher,volume,issue,pageStart,pageEnd,locator,note", await fields());
  await field("title").fill("A Study of Things");
  await field("authors").fill("Kim, J.; Lee, H.");
  await field("date").fill("2024-13");
  await field("publisher").fill("ACM");
  await field("volume").fill("3");
  await field("issue").fill("2");
  await field("pageStart").fill("10");
  await field("pageEnd").fill("20");
  await field("locator").fill("https://doi.org/10.1145/12345");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/refs-publication.png` });
  await pop().locator("[data-submit]").click();
  check("a malformed date is marked, nothing inserted", (await field("date").getAttribute("aria-invalid")) === "true" && (await page.locator(".ed-content sup.ed-cite").count()) === 0);
  await field("date").fill("2024-05");
  await pop().locator("[data-submit]").click();
  await pop().waitFor({ state: "detached" });
  check("the publication is cited", (await page.locator(".ed-content sup.ed-cite").count()) === 1);

  // ---- a new source beside one already there: the same form ---------------------------------------
  await page.keyboard.type(", 다른 글도 인용한다");
  await openCite();
  check("with sources already there: the list first", (await pop().locator(".ed-cite-list li").count()) === 1);
  await pop().locator(".link-button", { hasText: "새 레퍼런스" }).click();
  check("a new source there: the same kinds", (await kinds().allInnerTexts()).join("|") === "웹 페이지|출판물|이 블로그의 글");
  check("a new source there: web fields", (await fields()).join() === "title,url,authors,note", await fields());
  await kinds().nth(1).click();
  check("a new source there: publication fields too", (await fields()).join() === "title,authors,date,publisher,volume,issue,pageStart,pageEnd,locator,note", await fields());
  await kinds().nth(2).click();
  check("post on this blog: its address, a title, a note", (await fields()).join() === "entryId,title,note", await fields());
  await field("entryId").fill("/e/short");
  await pop().locator("[data-submit]").click();
  check("a bad address is marked", (await field("entryId").getAttribute("aria-invalid")) === "true");
  await field("entryId").fill(`${WEB}/e/${target.id}`);
  await page.waitForFunction((t) => document.querySelector('.ed-cite-popover [data-field="title"]')?.value === t, `인용될 글 ${S}`, { timeout: 15000 }).catch(() => {});
  check("its address becomes the post's id, its title fills in", (await field("entryId").inputValue()) === target.id && (await field("title").inputValue()) === `인용될 글 ${S}`,
    { id: await field("entryId").inputValue(), title: await field("title").inputValue() });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/refs-entry.png` });
  await pop().locator("[data-submit]").click();
  await pop().waitFor({ state: "detached" });

  await page.keyboard.type(", 웹 문서까지.");
  await openCite();
  await pop().locator(".link-button", { hasText: "새 레퍼런스" }).click();
  await field("title").fill("웹 문서");
  await field("url").fill("https://web.example/doc");
  await field("authors").fill("홍길동");
  await pop().locator("[data-submit]").click();
  await pop().waitFor({ state: "detached" });
  check("three citations", (await page.locator(".ed-content sup.ed-cite").count()) === 3);

  // ---- the editor's list -----------------------------------------------------------------------------
  const badges = await page.locator(".ed-refs .ed-ref-kind").allInnerTexts();
  check("the list names each kind", badges.join("|") === "출판물|이 블로그의 글|웹 페이지", badges);

  // ---- one opened from its citation --------------------------------------------------------------------
  await page.locator(".ed-content sup.ed-cite").first().click();
  await page.locator(".ed-ref-popover").waitFor();
  check("from its citation: the same form, its kind chosen", (await pressed()) === "출판물" && (await field("volume").inputValue()) === "3"
    && (await field("locator").inputValue()) === "10.1145/12345", { kind: await pressed(), loc: await field("locator").inputValue() });
  await field("volume").fill("4");
  await page.keyboard.press("Escape");
  await page.locator(".ed-ref-popover").waitFor({ state: "detached" });

  // ---- published -------------------------------------------------------------------------------------
  await page.click('.composer button[type="submit"]');
  await page.waitForURL(/\/e\/[A-Za-z0-9]{12}$/, { timeout: 60000 });
  const id = page.url().split("/").pop();
  created.push(id);
  const entry = (await (await page.request.get(`${WEB}/api/entries/${id}`)).json()).entry;
  const refs = JSON.parse(entry.body).refs.map(({ id: _, ...r }) => r);
  check("saved: each kind with its fields", JSON.stringify(refs) === JSON.stringify([
    { kind: "publication", authors: "Kim, J.; Lee, H.", date: "2024-05", title: "A Study of Things", publisher: "ACM", volume: "4", issue: "2", pageStart: "10", pageEnd: "20", doi: "10.1145/12345" },
    { kind: "entry", entryId: target.id, title: `인용될 글 ${S}` },
    { authors: "홍길동", title: "웹 문서", url: "https://web.example/doc" },
  ]), refs);

  const items = page.locator(".doc-refs .doc-ref-body");
  await items.first().waitFor();
  const texts = (await items.allInnerTexts()).map((t) => t.replace(/\s*↩.*$/s, "").trim());
  check("the publication as cited", texts[0] === "Kim, J.; Lee, H., 2024-05, A Study of Things, ACM, 4(2), 10–20, doi:10.1145/12345", texts[0]);
  check("its DOI links to doi.org", (await items.nth(0).locator('a[href="https://doi.org/10.1145/12345"]').count()) === 1);
  check("the post, by its title, linked to it", texts[1] === `인용될 글 ${S}` && (await items.nth(1).locator(`a[href="/e/${target.id}"]`).count()) === 1, texts[1]);
  check("the web page: authors, title linked", texts[2] === "홍길동, 웹 문서" && (await items.nth(2).locator('a[href="https://web.example/doc"]').count()) === 1, texts[2]);
  if (SHOTS) await page.locator(".doc-refs").screenshot({ path: `${SHOTS}/refs-post.png` });

  await page.locator(".doc a[data-cite]").first().hover();
  const tip = page.locator(".doc-citeprev-tip");
  await tip.waitFor({ timeout: 5000 }).catch(() => {});
  check("hovering the citation: the publication as cited", (await tip.innerText().catch(() => "")).includes("A Study of Things, ACM, 4(2), 10–20"), await tip.innerText().catch(() => "-"));
} finally {
  for (const id of created.reverse()) await page.request.delete(`${WEB}/api/entries/${id}`, { headers: H }).catch(() => {});
  check("no page errors", errors.length === 0, errors.slice(0, 3));
  await browser.close();
}

console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
