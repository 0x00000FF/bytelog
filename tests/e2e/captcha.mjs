// The challenge guests answer before writing: the admin's choice (none, Cloudflare Turnstile,
// hCaptcha, Google reCAPTCHA), per place (comments, guestbook), the keys (the secret never comes
// back), the pages' policy gaining the provider's origins only while it is in use, the API refusing
// a missing or wrong answer, and real widgets passing with each provider's published test keys.
// Cleans up after itself.
//
//   node captcha.mjs [screenshot-dir]      (dev site on :3000, API on :5080; reaches the providers)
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
let ip = (Date.now() % 150) + 20;
// Guests are limited per address: each guest here comes from one of its own.
const nextIp = () => `198.51.100.${ip++ % 250}`;

// The providers' published test keys: they always pass (or, for Turnstile's 2x secret, always fail).
const KEYS = {
  turnstile: { siteKey: "1x00000000000000000000AA", secret: "1x0000000000000000000000000000000AA", failing: "2x0000000000000000000000000000000AA" },
  hcaptcha: { siteKey: "10000000-ffff-ffff-ffff-000000000001", secret: "0x0000000000000000000000000000000000000000" },
  recaptcha: { siteKey: "6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXmiIKhI", secret: "6LeIxAcTAAAAAGG-vFI1TnRWxMZNFuojJ4WifJWe" },
};

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const nativeDialogs = [];
const cspViolations = [];
async function open({ guest = false } = {}) {
  const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1100, height: 900 } });
  const page = await ctx.newPage();
  if (guest) {
    // Only to our own site: the providers' scripts are fetched with CORS, which a stray header breaks.
    const addr = nextIp();
    page.guestIp = addr;
    await ctx.route(`${WEB}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-forwarded-for": addr } }));
  }
  page.on("dialog", (d) => { nativeDialogs.push(d.message()); void d.dismiss(); });
  page.on("console", (msg) => { if (/Content.Security.Policy/i.test(msg.text())) cspViolations.push(msg.text()); });
  return { ctx, page };
}
const api = async (page, method, path, data) => {
  const res = await page.request.fetch(`${WEB}${path}`, { method, headers: { ...H, ...(page.guestIp ? { "X-Forwarded-For": page.guestIp } : {}) }, ...(data !== undefined ? { data } : {}) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status(), json, text, headers: res.headers() };
};
const doc = (text) => ({ v: 1, rows: [{ id: "r", blocks: [{ id: "p", type: "paragraph", text: [{ t: text }] }] }], refs: [] });
const codes = (r) => Object.values(r.json?.errors ?? {}).flat().concat(r.json?.title ? [r.json.title] : []);

/** The provider's widget has rendered (Turnstile keeps its frame in a closed shadow root; its answer field is outside). */
const widgetIn = (scope, provider) => scope.locator(provider === "turnstile"
  ? '.captcha[data-provider="turnstile"] input[name="cf-turnstile-response"]'
  : `.captcha[data-provider="${provider}"] iframe`).first().waitFor({ state: "attached", timeout: 20000 }).then(() => true, () => false);

// ---- the admin --------------------------------------------------------------------------------------------
const admin = await open();
const ap = admin.page;
await ap.goto(`${WEB}/login`);
await ap.fill('input[name="username"]', USER);
await ap.fill('input[type="password"]', PASSWORD);
await ap.click('.auth-form button[type="submit"]');
await ap.waitForURL(`${WEB}/`);

const before = (await api(ap, "GET", "/api/admin/settings/comments")).json;
const captchaBefore = (await api(ap, "GET", "/api/admin/settings/captcha")).json;
check("nothing is asked to begin with (or the last run cleaned up)", captchaBefore?.provider === "none", captchaBefore);
check("all three providers are listed", JSON.stringify(captchaBefore?.keys.map((k) => k.provider)) === '["turnstile","hcaptcha","recaptcha"]', captchaBefore);
await api(ap, "PUT", "/api/admin/settings/comments", {
  allowMembers: true, allowGuests: true, providers: before.providers.filter((p) => p.enabled).map((p) => p.key), guestbook: true,
});
const post = (await api(ap, "POST", "/api/entries", { title: `캡차 ${RUN}`, body: "본문" })).json.id;
const made = [post];

const setChoice = (provider, comments, guestbook) => api(ap, "PUT", "/api/admin/settings/captcha", { provider, comments, guestbook });
const setKey = (provider, siteKey, secret) => api(ap, "PUT", `/api/admin/settings/captcha/${provider}/key`, { siteKey, secret });

try {
  // ---- choosing and keys -------------------------------------------------------------------------------
  let r = await setChoice("turnstile", true, false);
  check("a provider without keys can't be chosen", r.status === 400 && codes(r).includes("captcha.not_configured"), r.text);
  r = await setChoice("mystery", true, false);
  check("an unknown provider is refused", r.status === 400 && codes(r).includes("captcha.provider"), r.text);
  r = await setKey("turnstile", KEYS.turnstile.siteKey, "");
  check("the first keys need a secret", r.status === 400 && codes(r).includes("captcha.secret_required"), r.text);
  r = await setKey("turnstile", "<bad key>", KEYS.turnstile.secret);
  check("a site key is a plain token", r.status === 400 && codes(r).includes("captcha.site_key"), r.text);
  r = await setKey("turnstile", KEYS.turnstile.siteKey, KEYS.turnstile.secret);
  check("Turnstile's keys are stored", r.status === 200 && r.json.keys[0].configured && r.json.keys[0].siteKey === KEYS.turnstile.siteKey, r.text);
  check("the secret never comes back", !r.text.includes(KEYS.turnstile.secret) && !(await api(ap, "GET", "/api/admin/settings/captcha")).text.includes(KEYS.turnstile.secret));
  r = await api(ap, "PUT", "/api/admin/settings/captcha/nope/key", { siteKey: "a", secret: "b" });
  check("keys for an unknown provider: 404", r.status === 404, r.status);

  const options = async () => (await api(ap, "GET", "/api/auth/comment-options")).json;
  check("stored keys alone ask nothing", (await options()).captcha == null);
  const policy = async () => (await ap.request.get(`${WEB}/guestbook`)).headers()["content-security-policy"] ?? "";
  check("and the pages' policy has no provider in it", !(await policy()).includes("challenges.cloudflare.com"));

  r = await setChoice("turnstile", true, false);
  check("Turnstile for comments", r.status === 200 && r.json.provider === "turnstile" && r.json.comments && !r.json.guestbook, r.text);
  const o = await options();
  check("the pages learn the provider, its site key and where it is asked",
    o.captcha?.provider === "turnstile" && o.captcha.siteKey === KEYS.turnstile.siteKey && o.captcha.comments && !o.captcha.guestbook, o);
  check("never the secret", !JSON.stringify(o).includes(KEYS.turnstile.secret));
  // The proxy keeps the policy a few seconds (and the API lets it be cached as long).
  let p = "";
  for (let i = 0; i < 30 && !p.includes("challenges.cloudflare.com"); i++) { await ap.waitForTimeout(1000); p = await policy(); }
  check("the pages' policy lets Turnstile's frame in", /frame-src[^;]*https:\/\/challenges\.cloudflare\.com/.test(p), p);
  const cspAdmin = (await api(ap, "GET", "/api/admin/settings/csp")).json;
  check("the admin's CSP page shows it in the policy, not among the admin's own sources",
    cspAdmin.policy.includes("challenges.cloudflare.com") && !JSON.stringify(cspAdmin.sources).includes("cloudflare"), cspAdmin);

  // ---- the API -----------------------------------------------------------------------------------------
  const g1 = await open({ guest: true });
  const guestComment = (page, extra) => api(page, "POST", "/api/entries/guest",
    { parentId: post, name: "손님", email: "guest@example.com", format: "doc", body: doc(`캡차 댓글 ${RUN}`), ...extra });
  r = await guestComment(g1.page, {});
  check("a guest's comment without an answer is refused", r.status === 400 && codes(r).includes("captcha.required"), r.text);
  r = await guestComment(g1.page, { captcha: "not a token" });
  check("a malformed answer is refused without asking anyone", r.status === 400 && codes(r).includes("captcha.failed"), r.text);
  r = await guestComment(g1.page, { name: "", captcha: "XXXX.DUMMY.TOKEN.XXXX" });
  check("the entry's own problems come first (the answer is kept for the next try)", r.status === 400 && codes(r).includes("guest.name|20") && !codes(r).some((c) => c.startsWith("captcha")), r.text);
  r = await api(g1.page, "POST", "/api/guestbook/guest", { name: "손님", email: "guest@example.com", format: "doc", body: doc(`캡차 없는 방명록 ${RUN}`) });
  check("the guestbook, not asked, takes a guest's entry without one", r.status === 201, r.text);
  if (r.json?.id) made.push(r.json.id);

  await g1.ctx.close();
  const g2 = await open({ guest: true });
  await setKey("turnstile", KEYS.turnstile.siteKey, KEYS.turnstile.failing);
  r = await guestComment(g2.page, { captcha: "XXXX.DUMMY.TOKEN.XXXX" });
  check("an answer the provider turns down is refused", r.status === 400 && codes(r).includes("captcha.failed"), r.text);
  await setKey("turnstile", KEYS.turnstile.siteKey, KEYS.turnstile.secret);
  r = await guestComment(g2.page, { captcha: "XXXX.DUMMY.TOKEN.XXXX" });
  check("an answer the provider accepts lets the comment in", r.status === 201, r.text);

  const member = await open();
  const name = `cap_${RUN}`;
  await api(member.page, "POST", "/api/auth/register", { username: name, password: "captcha-password-1", email: `${name}@example.com` });
  r = await api(member.page, "POST", "/api/entries", { parentId: post, format: "doc", body: doc(`회원 댓글 ${RUN}`) });
  check("members are not asked", r.status === 201, r.text);
  await g2.ctx.close();

  // ---- the widgets -------------------------------------------------------------------------------------
  /** A guest on the post: the widget, an answer, the comment. `solve` clicks what the provider needs clicked. */
  async function guestThroughWidget(provider, solve) {
    const g = await open({ guest: true });
    const page = g.page;
    await page.goto(`${WEB}/e/${post}`);
    const form = page.locator(".guest-reply");
    await form.locator(".ed-content").waitFor();
    await page.waitForTimeout(800);   // hydrated
    const shown = await widgetIn(form, provider);
    check(`${provider}: the widget shows in the guest's comment form`, shown);
    const text = `${provider} 위젯 댓글 ${RUN}`;
    await form.locator('input[aria-label="이름"]').fill("위젯손님");
    await form.locator('input[type="email"]').fill("widget@example.com");
    await form.locator(".ed-content").click();
    await page.keyboard.type(text);
    if (provider !== "turnstile") {
      await form.locator('button[type="submit"]').click();
      check(`${provider}: sending before answering asks for it`, await form.locator(".error", { hasText: "캡차를 완료해 주세요" }).waitFor({ timeout: 5000 }).then(() => true, () => false));
    }
    if (shown) await solve(page);
    await page.screenshot({ path: `${SHOTS}/captcha-${provider}.png` });
    // Turnstile's test key answers on its own; give every provider a moment to hand over the answer.
    await page.waitForTimeout(1500);
    await form.locator('button[type="submit"]').click();
    const posted = await page.locator(".replies article", { hasText: text }).first().waitFor({ timeout: 15000 }).then(() => true, () => false);
    check(`${provider}: the answered comment is posted`, posted, await form.locator(".error").allInnerTexts().catch(() => []));
    await g.ctx.close();
  }

  await guestThroughWidget("turnstile", async () => {});

  await setKey("hcaptcha", KEYS.hcaptcha.siteKey, KEYS.hcaptcha.secret);
  await setChoice("hcaptcha", true, true);
  for (let i = 0; i < 30 && !(await policy()).includes("hcaptcha.com"); i++) await ap.waitForTimeout(1000);
  await guestThroughWidget("hcaptcha", async (page) => {
    await page.frameLocator('.captcha[data-provider="hcaptcha"] iframe[src*="checkbox"]').locator("#checkbox").click();
  });

  await setKey("recaptcha", KEYS.recaptcha.siteKey, KEYS.recaptcha.secret);
  await setChoice("recaptcha", true, true);
  for (let i = 0; i < 30 && !(await policy()).includes("recaptcha"); i++) await ap.waitForTimeout(1000);
  // Google's published test site key no longer renders a checkbox ("invalid site key"); its test
  // secret still verifies. So: the widget loads with the site key, and the server takes an answer.
  {
    const g = await open({ guest: true });
    await g.page.goto(`${WEB}/e/${post}`);
    const form = g.page.locator(".guest-reply");
    await form.locator(".ed-content").waitFor();
    check("recaptcha: the widget shows in the guest's comment form", await widgetIn(form, "recaptcha"));
    const src = await form.locator('.captcha[data-provider="recaptcha"] iframe[src*="anchor"]').first().getAttribute("src").catch(() => "");
    check("recaptcha: with the site key, in the page's language", src.includes(`k=${KEYS.recaptcha.siteKey}`) && src.includes("hl=ko"), src);
    r = await api(g.page, "POST", "/api/entries/guest",
      { parentId: post, name: "손님", email: "guest@example.com", format: "doc", body: doc(`recaptcha 댓글 ${RUN}`), captcha: "test-answer" });
    check("recaptcha: Google's verification lets the comment in", r.status === 201, r.text);
    await g.ctx.close();
  }

  // ---- the guestbook -----------------------------------------------------------------------------------
  await setChoice("turnstile", false, true);
  for (let i = 0; i < 30 && !(await policy()).includes("challenges.cloudflare.com"); i++) await ap.waitForTimeout(1000);
  {
    const g = await open({ guest: true });
    await g.page.goto(`${WEB}/guestbook`);
    const write = g.page.locator(".guestbook-write");
    check("the guestbook's guest form has the widget", await widgetIn(write, "turnstile"));
    r = await api(g.page, "POST", "/api/guestbook/guest", { name: "손님", email: "guest@example.com", format: "doc", body: doc(`방명록 ${RUN}`) });
    check("the guestbook now asks for an answer", r.status === 400 && codes(r).includes("captcha.required"), r.text);
    await g.page.goto(`${WEB}/e/${post}`);
    await g.page.locator(".guest-reply .ed-content").waitFor();
    check("comments, no longer asked, show no widget", await g.page.locator(".guest-reply .captcha").count() === 0);
    await g.ctx.close();
  }

  // ---- the admin page ----------------------------------------------------------------------------------
  await ap.goto(`${WEB}/admin/settings`, { waitUntil: "networkidle" });
  const section = ap.locator(".captcha-settings");
  await section.locator(".captcha-choice").waitFor();
  check("the settings page has the CAPTCHA section", (await section.locator("h2").innerText()).includes("캡차"));
  check("it shows the provider in use", (await section.locator(".select-value").innerText()).includes("Turnstile"));
  check("and where it is asked", !(await section.locator('input[name="captchaComments"]').isChecked()) && await section.locator('input[name="captchaGuestbook"]').isChecked());
  await section.locator('input[name="captchaComments"]').click();
  await ap.waitForTimeout(500);
  check("ticking comments saves it", (await api(ap, "GET", "/api/admin/settings/captcha")).json.comments === true);
  await section.locator(".select-trigger").click();
  await ap.locator(".select-list [role=option]", { hasText: "적용 안 함" }).click();
  await ap.waitForTimeout(500);
  check("choosing 적용 안 함 turns it off", (await api(ap, "GET", "/api/admin/settings/captcha")).json.provider === "none");
  check("and the places can't be ticked then", await section.locator('input[name="captchaComments"]').isDisabled());
  check("the pages are told nothing", (await options()).captcha == null);
  await section.locator('[data-captcha="hcaptcha"] button', { hasText: "키 변경" }).click();
  const editor = section.locator('[data-captcha="hcaptcha"] .credential-editor');
  check("a provider's key editor shows its site key, not its secret",
    await editor.locator('input[name="siteKey"]').inputValue() === KEYS.hcaptcha.siteKey && await editor.locator('input[name="secret"]').inputValue() === "");
  await editor.locator("button", { hasText: "삭제" }).click();
  await ap.locator(".confirm-dialog button, dialog button", { hasText: "삭제" }).last().click();
  await ap.waitForTimeout(500);
  check("deleting a provider's keys", (await api(ap, "GET", "/api/admin/settings/captcha")).json.keys.find((k) => k.provider === "hcaptcha").configured === false);
  await ap.screenshot({ path: `${SHOTS}/captcha-admin.png`, fullPage: true });

  // Removing the keys of the provider in use turns the challenge off.
  await setChoice("recaptcha", true, true);
  await api(ap, "DELETE", "/api/admin/settings/captcha/recaptcha/key");
  check("removing the keys in use turns it off", (await api(ap, "GET", "/api/admin/settings/captcha")).json.provider === "none");
} finally {
  await setChoice("none", false, false);
  for (const p of ["turnstile", "hcaptcha", "recaptcha"]) await api(ap, "DELETE", `/api/admin/settings/captcha/${p}/key`);
  for (const id of made.reverse()) await api(ap, "DELETE", `/api/entries/${id}`);
  await api(ap, "PUT", "/api/admin/settings/comments", {
    allowMembers: before.allowMembers, allowGuests: before.allowGuests,
    providers: before.providers.filter((p) => p.enabled).map((p) => p.key), guestbook: before.guestbook,
  });
}

check("no native dialogs", nativeDialogs.length === 0, nativeDialogs);
check("no CSP violations", cspViolations.length === 0, cspViolations.slice(0, 3));
await browser.close();
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
