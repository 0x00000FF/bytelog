// Scheduled publishing: a post saved as private with a time to go public, picked in the site's own
// date-time picker (Seoul time); the API refuses bad times; the API's job makes it public when the
// time comes, dated then. Editing a private post into a public one asks whether to date it now.
// The job is not waited out in real time: the test moves a schedule into the past in the database.
// The posts are removed at the end.
// Usage: node schedule.mjs   (dev site on :3000, API on :5080, Docker's bytelog-postgres-1)
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${JSON.stringify(extra)}]` : ""}`);
  if (!cond) fails++;
};
const H = { "X-Bytelog-Request": "1" };
const S = Date.now().toString(36).slice(-5);
const PG = "bytelog-postgres-1";
const pgUser = execFileSync("docker", ["exec", PG, "printenv", "POSTGRES_USER"]).toString().trim();
const sql = (q) => execFileSync("docker", ["exec", PG, "psql", "-U", pgUser, "-d", "bytelog", "-tAc", q]).toString().trim();

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctxOf = async () => {
  const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Seoul" });
  await ctx.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
  return ctx;
};
const page = await (await ctxOf()).newPage();
const anon = await (await ctxOf()).newPage();
const errors = [];
for (const p of [page, anon]) p.on("pageerror", (e) => errors.push(String(e)));
const created = [];
const entryOf = async (p, id) => (await (await p.request.get(`${WEB}/api/entries/${id}`)).json()).entry;
const post = async (data) => {
  const r = await page.request.post(`${WEB}/api/entries`, { headers: H, data: { body: "본문", ...data } });
  const j = await r.json();
  if (r.ok()) created.push(j.id);
  return { status: r.status(), body: j };
};
const seoul = (iso) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
}).format(new Date(iso));

try {
  await page.goto(`${WEB}/login`);
  await page.fill('input[name="username"]', process.env.BYTELOG_USER ?? "owner");
  await page.fill('input[type="password"]', process.env.BYTELOG_PASSWORD ?? "correct horse battery");
  await page.click('.auth-form button[type="submit"]');
  await page.waitForURL(`${WEB}/`, { timeout: 60000 });

  // ---- the API's rules ----------------------------------------------------------------------------
  const soon = new Date(Date.now() + 3 * 3600_000).toISOString();
  const past = await post({ title: `지난 예약 ${S}`, visibility: "private", publishAt: new Date(Date.now() - 60_000).toISOString() });
  check("a time already past is refused", past.status === 400 && past.body.errors?.publishAt?.[0] === "entry.schedule_past", past);
  const pub = await post({ title: `공개 예약 ${S}`, visibility: "public", publishAt: soon });
  check("only a private post is scheduled", pub.status === 400 && pub.body.errors?.publishAt?.[0] === "entry.schedule_invalid", pub);
  const ok = await post({ title: `예약 글 ${S}`, visibility: "private", publishAt: soon });
  check("a private post takes a schedule", ok.status === 201, ok);
  const scheduledId = ok.body.id;
  const e1 = await entryOf(page, scheduledId);
  check("it is saved private, with its time (to the minute)",
    e1.visibility === "private" && seoul(e1.publishAt) === seoul(soon) && new Date(e1.publishAt).getUTCSeconds() === 0, e1.publishAt);

  // ---- lists: marked for the writer, hidden from others --------------------------------------------
  await page.goto(`${WEB}/`);
  await page.locator(".entry-list").first().waitFor({ timeout: 60000 });
  const item = page.locator(".entry-list li, .entry-list article").filter({ hasText: `예약 글 ${S}` }).first();
  const badge = await item.locator(".badge-scheduled").innerText().catch(() => "");
  check("the writer's list marks it scheduled, with when", badge.startsWith("예약") && /\d/.test(badge), badge);
  await anon.goto(`${WEB}/`);
  await anon.waitForLoadState("networkidle").catch(() => {});
  check("a visitor's list does not show it", !(await anon.locator("main").innerText()).includes(`예약 글 ${S}`));

  // ---- the picker, in the editor ------------------------------------------------------------------------
  const plain = await post({ title: `에디터 예약 ${S}`, visibility: "public" });
  await page.goto(`${WEB}/e/${plain.body.id}/edit`);
  await page.locator(".composer").waitFor({ timeout: 60000 });
  await page.locator(".visibility-picker label", { hasText: "예약" }).click();
  const trigger = page.locator(".schedule-picker .datetime-trigger");
  await trigger.waitFor();
  check("choosing 예약 shows when, starting at the next full hour", /:00/.test(await trigger.innerText()), await trigger.innerText());
  await trigger.click();
  const panel = page.locator(".datetime-panel");
  await panel.waitFor();
  check("the calendar is the site's own (no native date input)", (await page.locator('input[type="date"], input[type="datetime-local"]').count()) === 0);
  const prevDisabled = await panel.locator(".datetime-nav").first().isDisabled();
  check("months before this one can't be picked", prevDisabled);
  const pastDays = await panel.locator(".day:disabled").count();
  const today = Number(seoul(new Date().toISOString()).slice(8, 10));
  check("days before today can't be picked", pastDays === today - 1, { pastDays, today });
  await panel.locator(".datetime-nav").nth(1).click();
  await panel.locator(".day", { hasText: /^15$/ }).click();
  await panel.locator(".datetime-hour .select-trigger").click();
  await panel.locator(".datetime-hour .select-list li", { hasText: /^10$/ }).click();
  await panel.locator(".datetime-minute .select-trigger").click();
  await panel.locator(".datetime-minute .select-list li", { hasText: /^30$/ }).click();
  const shown = await trigger.innerText();
  check("the trigger shows the picked time", shown.includes("15") && shown.includes("10:30"), shown);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  await page.click('.composer button[type="submit"]');
  await page.waitForURL(new RegExp(`/e/${plain.body.id}$`), { timeout: 60000 });
  const e2 = await entryOf(page, plain.body.id);
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 15));
  const want = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-15, 10:30`;
  check("saved private, to go public at that time in Seoul", e2.visibility === "private" && seoul(e2.publishAt) === want,
    { v: e2.visibility, at: e2.publishAt && seoul(e2.publishAt), want });
  check("the post page marks it scheduled", (await page.locator(".badge-scheduled").first().innerText()).includes("10:30"));

  // Editing it again opens with the schedule; choosing 공개 drops it (and asks about the date).
  await page.goto(`${WEB}/e/${plain.body.id}/edit`);
  await page.locator(".composer").waitFor({ timeout: 60000 });
  check("reopened with 예약 chosen and its time", (await page.locator(".visibility-picker label.selected").innerText()).includes("예약")
    && (await page.locator(".schedule-picker .datetime-trigger").innerText()).includes("10:30"));

  // ---- going public by hand: the date question ------------------------------------------------------------
  const old = await post({ title: `옛 비공개 ${S}`, visibility: "private" });
  sql(`UPDATE entries SET created_at = '2025-01-02 03:04:00+00' WHERE public_id = '${old.body.id}'`);
  const toPublic = async (answer) => {
    await page.goto(`${WEB}/e/${old.body.id}/edit`);
    await page.locator(".composer").waitFor({ timeout: 60000 });
    await page.locator(".visibility-picker label", { hasText: /^\s*공개\s*$/ }).click();
    await page.click('.composer button[type="submit"]');
    const dialog = page.locator("dialog.confirm-dialog[open]");
    await dialog.waitFor();
    const asked = { message: await dialog.locator("p").innerText(), buttons: await dialog.locator("button").allInnerTexts() };
    await dialog.locator("button", { hasText: answer }).click();
    return asked;
  };
  const asked = await toPublic("취소");
  check("private to public asks: change the date, keep it, or cancel",
    asked.message === "등록 일자를 지금으로 바꿀까요?" && asked.buttons.join("|") === "취소|그대로 두기|지금으로 바꾸기", asked);
  check("cancel: still on the editor, nothing saved",
    page.url().endsWith("/edit") && (await entryOf(page, old.body.id)).visibility === "private");
  await toPublic("그대로 두기");
  await page.waitForURL(new RegExp(`/e/${old.body.id}$`), { timeout: 60000 });
  const kept = await entryOf(page, old.body.id);
  check("keep: public, the old date stays", kept.visibility === "public" && kept.createdAt.startsWith("2025-01-02T03:04"), kept.createdAt);
  // Back to private, then public again with a new date.
  const r = await page.request.put(`${WEB}/api/entries/${old.body.id}`, { headers: H, data: { title: `옛 비공개 ${S}`, body: "본문", visibility: "private" } });
  check("(back to private)", r.ok(), r.status());
  await toPublic("지금으로 바꾸기");
  await page.waitForURL(new RegExp(`/e/${old.body.id}$`), { timeout: 60000 });
  const redated = await entryOf(page, old.body.id);
  check("change: public, dated now", redated.visibility === "public" && Math.abs(Date.parse(redated.createdAt) - Date.now()) < 120_000, redated.createdAt);
  // Public to public asks nothing.
  await page.goto(`${WEB}/e/${old.body.id}/edit`);
  await page.locator(".composer").waitFor({ timeout: 60000 });
  await page.click('.composer button[type="submit"]');
  await page.waitForURL(new RegExp(`/e/${old.body.id}$`), { timeout: 60000 });
  check("a post already public is saved without asking", true);

  // ---- the time comes ----------------------------------------------------------------------------------------
  const before = await entryOf(page, scheduledId);
  sql(`UPDATE entries SET publish_at = date_trunc('minute', now()) - interval '1 minute' WHERE public_id = '${scheduledId}'`);
  const due = sql(`SELECT to_char(publish_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') FROM entries WHERE public_id = '${scheduledId}'`);
  let after = null;
  for (let i = 0; i < 45; i++) {
    const res = await anon.request.get(`${WEB}/api/entries/${scheduledId}`);
    if (res.ok()) { after = (await res.json()).entry; break; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  check("when its time comes it goes public (within the job's half minute)", after?.visibility === "public", after?.visibility);
  check("dated the time it was scheduled for, schedule gone",
    after?.createdAt.startsWith(due) && !after?.publishAt, { created: after?.createdAt, due, publishAt: after?.publishAt });
  check("as a new revision", after?.revision === before.revision + 1, { before: before.revision, after: after?.revision });
  await anon.goto(`${WEB}/`);
  await anon.waitForLoadState("networkidle").catch(() => {});
  check("visitors now see it in the list", (await anon.locator("main").innerText()).includes(`예약 글 ${S}`));

  check("no page errors", errors.length === 0, errors);
} finally {
  for (const id of created) await page.request.delete(`${WEB}/api/entries/${id}`, { headers: H }).catch(() => {});
  await browser.close();
}
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
