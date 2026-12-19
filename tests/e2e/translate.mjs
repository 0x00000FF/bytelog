// Automatic translation: the composer's language and translation options, the post page's
// language switch (default follows the UI language), translated titles in lists, the author's
// translation status with retry, and the admin LLM settings (the key is never echoed).
// There is no real API key, so a finished translation is written straight into the database
// (docker compose exec postgres psql). Everything created here is removed at the end, and the
// LLM settings are put back (disabled, no key).
// Usage: node translate.mjs [screenshot dir]
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SHOTS = process.argv[2];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// caret "initial": hiding the caret touches inputs, which a page still hydrating reports as a mismatch.
const shot = (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true, caret: "initial" });

/** Runs SQL in the compose database; returns psql's unaligned output. */
const sql = (query) => execFileSync("docker", ["compose", "exec", "-T", "postgres", "psql", "-U", "bytelog", "-d", process.env.BYTELOG_DB ?? "bytelog", "-v", "ON_ERROR_STOP=1", "-tAc", query],
  { cwd: ROOT, encoding: "utf8" }).trim();
const quote = (s) => `'${String(s).replaceAll("'", "''")}'`;

// ---- API helpers -----------------------------------------------------------------------------

const H = { "Content-Type": "application/json", "X-Bytelog-Request": "1" };
const authCookie = (res) => res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("bytelog.auth="));

/** Signs in through the API; if the account asks for a second step (another test), tries again later. */
async function login() {
  for (let i = 0; ; i++) {
    const res = await fetch(`${WEB}/api/auth/login`, { method: "POST", headers: H, body: JSON.stringify({ username: USER, password: PASSWORD }) });
    const body = await res.json().catch(() => ({}));
    if (res.ok && !body.twoFactorRequired) return authCookie(res);
    if (i >= 36) throw new Error(`login failed: ${res.status} ${JSON.stringify(body)}`);
    await sleep(5000);
  }
}
const cookie = await login();
const call = async (path, init = {}) => {
  const res = await fetch(`${WEB}${path}`, { ...init, headers: { ...H, cookie, ...init.headers } });
  const text = res.status === 204 ? "" : await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, body, text };
};

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const consoleErrors = [];
const watch = (p) => {
  // The connection test with a made-up key answers with an error on purpose.
  p.on("console", (m) => m.type() === "error" && !/status of (4\d\d|502)/.test(m.text()) && consoleErrors.push(m.text()));
  p.on("pageerror", (e) => consoleErrors.push(String(e)));
};
const [cookieName, cookieValue] = [cookie.slice(0, cookie.indexOf("=")), cookie.slice(cookie.indexOf("=") + 1)];
/** A browser context in `lang` (the language cookie), signed in or not. */
async function context(lang, signedIn) {
  const ctx = await browser.newContext({ locale: lang === "ko" ? "ko-KR" : lang === "en" ? "en-US" : "ja-JP", viewport: { width: 1200, height: 900 } });
  const cookies = [{ name: "bytelog-lang", value: lang, domain: "localhost", path: "/", sameSite: "Lax" }];
  if (signedIn) cookies.push({ name: cookieName, value: cookieValue, domain: "localhost", path: "/", httpOnly: true, sameSite: "Strict" });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  watch(page);
  return { ctx, page };
}

const llmBefore = (await call("/api/admin/settings/llm")).body;
check("api: LLM settings readable", llmBefore && typeof llmBefore.providers?.anthropic?.apiKeySet === "boolean", JSON.stringify(llmBefore));
const anyKeyBefore = !!llmBefore && Object.values(llmBefore.providers).some((p) => p.apiKeySet);
let postId = null;
const stamp = Date.now().toString(36);
const KO_TITLE = `번역 테스트 ${stamp}`;
const KO_BODY = "한국어로 쓴 본문입니다.";
const EN_TITLE = `Translation test ${stamp}`;
const EN_BODY = "This body was written in Korean.";

try {
  // ---- Composer (Korean UI) -------------------------------------------------------------------
  const ko = await context("ko", true);
  const kp = ko.page;
  await kp.goto(`${WEB}/write`);
  await kp.waitForSelector(".translate-options .lang-select");
  check("composer: language defaults to the UI language", (await kp.locator(".lang-select .select-value").innerText()) === "한국어");
  check("composer: no target pills while auto-translate is off", await kp.locator(".translate-targets").count() === 0);
  await kp.locator(".translate-options label.check", { hasText: "자동 번역" }).click();
  const pills = await kp.locator(".translate-targets label").allInnerTexts();
  check("composer: targets are the other two languages", pills.join(",") === "English,日本語", pills.join(","));
  check("composer: all targets on by default", await kp.locator(".translate-targets label.selected").count() === 2);
  await kp.locator(".visibility-picker label", { hasText: "보호됨" }).click();
  check("composer: protected posts hide auto-translate", await kp.locator(".translate-options label.check").count() === 0);
  await kp.locator(".visibility-picker label", { hasText: /^\s*공개\s*$/ }).click();
  check("composer: auto-translate back for public posts", await kp.locator(".translate-targets label.selected").count() === 2);
  // Switching the language moves the targets along.
  await kp.click(".lang-select .select-trigger");
  await kp.locator(".lang-select [role=option]", { hasText: "English" }).click();
  const pillsEn = await kp.locator(".translate-targets label").allInnerTexts();
  check("composer: targets follow the language", pillsEn.join(",") === "한국어,日本語", pillsEn.join(","));
  await kp.click(".lang-select .select-trigger");
  await kp.locator(".lang-select [role=option]", { hasText: "한국어" }).click();
  await shot(kp, "composer-ko");
  await kp.fill(".title-input", KO_TITLE);
  // The body is written in the block editor.
  await kp.waitForSelector(".ed-content");
  await kp.click(".ed-content");
  await kp.keyboard.insertText(KO_BODY);
  await kp.click(".composer button[type=submit]");
  await kp.waitForURL(/\/e\/[A-Za-z0-9_-]+$/, { timeout: 20000 });
  postId = kp.url().split("/e/")[1];
  const created = (await call(`/api/entries/${postId}`)).body?.entry;
  check("api: post saved with its language", created?.lang === "ko", JSON.stringify(created?.lang));
  check("api: post saved with its targets", JSON.stringify(created?.translateTo) === '["en","ja"]', JSON.stringify(created?.translateTo));
  check("api: translations queued", created?.translations?.length === 2 && created.translations.every((t) => t.status === "pending"),
    JSON.stringify(created?.translations));
  await kp.waitForSelector(".translation-bar .translation-status");
  const statuses = await kp.locator(".translation-status").allInnerTexts();
  check("post: the author sees pending translations", statuses.length === 2 && statuses.every((s) => s.includes("번역 중")), statuses.join(" | "));
  check("post: no language switch before a translation is done", await kp.locator(".lang-switch").count() === 0);
  await shot(kp, "post-pending-ko");

  // ---- A finished English translation, a failed Japanese one -------------------------------------
  // A post written as a document is translated as a document.
  const EN_DOC = JSON.stringify({ v: 1, rows: [{ id: "tr1", blocks: [{ id: "tb1", type: "paragraph", text: [{ t: EN_BODY }] }] }], refs: [] });
  sql(`UPDATE entry_translations SET status='done', title=${quote(EN_TITLE)}, body=${quote(EN_DOC)}, format='doc', body_text=${quote(EN_BODY)}, error=NULL
       WHERE lang='en' AND entry_id=(SELECT id FROM entries WHERE public_id=${quote(postId)})`);
  sql(`UPDATE entry_translations SET status='failed', error='llm.auth'
       WHERE lang='ja' AND entry_id=(SELECT id FROM entries WHERE public_id=${quote(postId)})`);

  // Korean UI: the original first, English a click away.
  await kp.reload();
  await kp.waitForSelector(".lang-switch");
  check("post (ko): original shown by default", (await kp.locator(".entry-page .entry-title").innerText()) === KO_TITLE);
  const switchText = await kp.locator(".lang-switch").innerText();
  check("post (ko): switch lists the original and English", /한국어\s*원문/.test(switchText) && switchText.includes("English") && !switchText.includes("日本語"), switchText);
  await kp.evaluate(() => { window.__stay = true; });
  await kp.locator(".lang-switch button", { hasText: "English" }).click();
  check("post (ko): switching shows the translation", (await kp.locator(".entry-page .entry-title").innerText()) === EN_TITLE
    && (await kp.locator(".entry-page .doc").innerText()).trim() === EN_BODY);
  check("post (ko): switching doesn't navigate", await kp.evaluate(() => window.__stay === true));
  check("post (ko): translated text is marked with its language", await kp.locator(".entry-page .entry-title").getAttribute("lang") === "en");
  const failed = await kp.locator(".translation-status.failed").innerText();
  check("post (ko): the author sees the failed translation", failed.includes("日本語") && failed.includes("번역 실패"), failed);
  await shot(kp, "post-switch-ko");
  await kp.locator(".translation-bar button", { hasText: "다시 시도" }).click();
  await kp.waitForFunction(() => !document.querySelector(".translation-status.failed"), null, { timeout: 15000 }).catch(() => {});
  const jaRow = sql(`SELECT status FROM entry_translations WHERE lang='ja' AND entry_id=(SELECT id FROM entries WHERE public_id=${quote(postId)})`);
  check("post: retry queues the failed translation again", jaRow === "pending", jaRow);
  check("post: retry shows it as pending", (await kp.locator(".translation-status").allInnerTexts()).some((s) => s.includes("日本語") && s.includes("번역 중")));
  await ko.ctx.close();

  // English UI, signed out: the translation first, the original a click away, no status.
  const en = await context("en", false);
  const ep = en.page;
  await ep.goto(`${WEB}/e/${postId}`);
  await ep.waitForSelector(".lang-switch");
  check("post (en): translation in the UI language shown by default", (await ep.locator(".entry-page .entry-title").innerText()) === EN_TITLE);
  check("post (en): English selected", (await ep.locator(".lang-switch button.selected").innerText()) === "English");
  check("post (en): readers see no translation status", await ep.locator(".translation-status").count() === 0);
  check("post (en): original marked in English", /한국어\s*Original/.test(await ep.locator(".lang-switch").innerText()));
  await shot(ep, "post-en");
  await ep.locator(".lang-switch button", { hasText: "한국어" }).click();
  check("post (en): switching back shows the original", (await ep.locator(".entry-page .entry-title").innerText()) === KO_TITLE
    && (await ep.locator(".entry-page .doc").innerText()).trim() === KO_BODY);

  // Lists: translated titles in English, the original in Korean.
  await ep.goto(`${WEB}/`);
  await ep.waitForSelector(".entry-list");
  const card = ep.locator(".entry-card", { has: ep.locator(`a[href="/e/${postId}"]`) });
  check("list (en): translated title", (await card.locator(".entry-card-title a").innerText()) === EN_TITLE);
  check("list (en): translated mark", await card.locator(".translated-mark").getAttribute("aria-label") === "Translated from Korean");
  await shot(ep, "list-en");
  await en.ctx.close();
  const ko2 = await context("ko", false);
  await ko2.page.goto(`${WEB}/`);
  await ko2.page.waitForSelector(".entry-list");
  const koCard = ko2.page.locator(".entry-card", { has: ko2.page.locator(`a[href="/e/${postId}"]`) });
  check("list (ko): original title", (await koCard.locator(".entry-card-title a").innerText()) === KO_TITLE);
  check("list (ko): no translated mark", await koCard.locator(".translated-mark").count() === 0);
  await ko2.ctx.close();

  // Japanese UI: Japanese isn't done, so the original.
  const ja = await context("ja", false);
  await ja.page.goto(`${WEB}/e/${postId}`);
  await ja.page.waitForSelector(".lang-switch");
  check("post (ja): no Japanese translation, so the original", (await ja.page.locator(".entry-page .entry-title").innerText()) === KO_TITLE);
  await ja.ctx.close();

  // ---- Editing keeps the language options --------------------------------------------------------
  const ed = await context("ko", true);
  await ed.page.goto(`${WEB}/e/${postId}/edit`);
  await ed.page.waitForSelector(".translate-targets");
  check("edit: the post's language", (await ed.page.locator(".lang-select .select-value").innerText()) === "한국어");
  check("edit: the post's targets", await ed.page.locator(".translate-targets label.selected").count() === 2);
  await ed.page.locator(".translate-targets label", { hasText: "日本語" }).click();
  await ed.page.click(".composer button[type=submit]");
  await ed.page.waitForURL(new RegExp(`/e/${postId}$`), { timeout: 20000 });
  const edited = (await call(`/api/entries/${postId}`)).body?.entry;
  check("edit: targets saved", JSON.stringify(edited?.translateTo) === '["en"]', JSON.stringify(edited?.translateTo));
  await ed.ctx.close();

  // ---- Admin LLM settings ------------------------------------------------------------------------
  // Translation stays switched off whenever a key is set, so nothing waiting is sent anywhere, and the
  // connection test is never run against a server agent (that would run a real CLI).
  if (anyKeyBefore) {
    console.log("SKIP admin key checks: a real API key is set");
  } else {
    const ad = await context("ko", true);
    const ap = ad.page;
    const get = async () => (await call("/api/admin/settings/llm")).body;
    // Provider and agent are dropdowns (the site's Select): open the list, then pick an entry.
    const openList = async (sel) => { await ap.click(`${sel} .select-trigger`); await ap.waitForSelector(`${sel} .select-list`); };
    const closeList = async () => { await ap.keyboard.press("Escape"); };
    const choose = async (key) => { await openList(".provider-select"); await ap.click(`.provider-select li:has([data-provider="${key}"])`); };
    const save = async () => {
      await ap.click(".llm-settings button[type=submit]");
      await ap.waitForFunction(() => !document.querySelector(".llm-settings button[type=submit] .fa-spin"));
    };
    await ap.goto(`${WEB}/admin/llm`);
    await ap.waitForSelector(".llm-settings .provider-select");
    check("admin: page title", (await ap.title()).startsWith("번역"), await ap.title());
    await openList(".provider-select");
    const names = (await ap.locator(".provider-select .select-list li").allInnerTexts()).map((x) => x.trim());
    await closeList();
    check("admin: every provider offered", JSON.stringify(names) === JSON.stringify(
      ["Anthropic (Claude)", "OpenAI", "Google Gemini", "DeepSeek", "GLM (Zhipu)", "OpenAI 호환", "서버 에이전트"]), names.join(","));
    check("admin: Anthropic chosen", (await ap.locator(".provider-select .select-value").innerText()).includes("Anthropic"));
    check("admin: current model shown", (await ap.locator(".current-model").innerText()).includes("claude-opus-5-5"));
    check("admin: model id in the input", (await ap.inputValue(".llm-settings input[name=model]")) === "claude-opus-5-5");
    check("admin: key not set", (await ap.locator(".key-state").innerText()).includes("없음"));
    check("admin: no address or region for Anthropic", await ap.locator("input[name=baseUrl]").count() === 0 && await ap.locator(".region-select").count() === 0);
    check("admin: test needs a key", await ap.locator("button", { hasText: "연결 테스트" }).isDisabled());
    await shot(ap, "admin-llm-anthropic");

    // Switching on without a key: saved, but not configured.
    await ap.locator(".llm-settings label.check").click();
    await save();
    let s = await get();
    check("admin: enabled saved, not configured without a key", s.enabled === true && s.configured === false, JSON.stringify(s));
    await ap.locator(".llm-settings label.check").click();
    await save();
    check("admin: switched off again", (await get()).enabled === false);

    // OpenAI with a made-up key: the model list fails with a readable error; a typed model saves.
    const FAKE = `sk-fake-${stamp}`;
    await choose("openai");
    check("admin: OpenAI chosen", (await ap.locator(".provider-select .select-value").innerText()).trim() === "OpenAI");
    check("admin: no address or region for OpenAI", await ap.locator("input[name=baseUrl]").count() === 0 && await ap.locator(".region-select").count() === 0);
    check("admin: OpenAI's own model (none, or the one it last had)",
      (await ap.inputValue(".llm-settings input[name=model]")) === (llmBefore.providers.openai.model ?? ""));
    await ap.fill('.llm-settings input[name="apiKey"]', FAKE);
    await ap.click("button.load-models");
    await ap.waitForSelector(".model-list .list-error", { timeout: 40000 });
    const listErr = await ap.locator(".model-list .list-error").innerText();
    check("admin: model list with a fake key shows an error", /API 키가 거부|모델 목록을 불러오지 못했/.test(listErr) && !listErr.includes("llm.") && !listErr.includes(FAKE), listErr);
    await shot(ap, "admin-llm-openai-list-error");
    await ap.fill(".llm-settings input[name=model]", "gpt-5-mini");
    await save();
    s = await get();
    check("admin: OpenAI, typed model and key saved", s.provider === "openai" && s.model === "gpt-5-mini" && s.providers.openai.apiKeySet && !s.enabled, JSON.stringify(s));
    check("admin: key never echoed", !JSON.stringify(s).includes(FAKE) && !(await ap.content()).includes(FAKE));
    check("admin: key input cleared", (await ap.inputValue('.llm-settings input[name="apiKey"]')) === "");
    check("admin: key state set", (await ap.locator(".key-state").innerText()).includes("설정됨"));

    // GLM: a region, its own (unset) key; OpenAI's key stays.
    await choose("glm");
    await ap.waitForSelector(".region-select");
    check("admin: GLM has a region and no address", await ap.locator("input[name=baseUrl]").count() === 0);
    check("admin: GLM's key state is its own", (await ap.locator(".key-state").innerText()).includes("없음"));
    await openList(".provider-select");
    check("admin: OpenAI marked as having a key", await ap.locator('.provider-select li [data-provider="openai"] .provider-key').count() === 1);
    await closeList();
    await ap.click(".region-select .select-trigger");
    await ap.locator(".region-select [role=option]", { hasText: "중국 (BigModel)" }).click();
    await ap.fill(".llm-settings input[name=model]", "glm-4.6");
    await shot(ap, "admin-llm-glm");
    await save();
    s = await get();
    check("admin: GLM saved with its region", s.provider === "glm" && s.region === "china" && s.model === "glm-4.6", JSON.stringify(s));
    check("admin: switching providers kept OpenAI's key", s.providers.openai.apiKeySet === true && s.providers.glm.apiKeySet === false, JSON.stringify(s.providers));

    // OpenAI-compatible: an address (checked), an optional key, no region.
    await choose("openai_compatible");
    await ap.waitForSelector("input[name=baseUrl]");
    check("admin: compatible has an address and no region", await ap.locator(".region-select").count() === 0);
    check("admin: compatible key is optional", (await ap.locator(".llm-settings .setting-field > span:first-child", { hasText: "API 키 (선택)" }).count()) === 1);
    await ap.fill("input[name=baseUrl]", "ftp://example.com/v1");
    await ap.fill(".llm-settings input[name=model]", "llama3.3");
    await ap.click(".llm-settings button[type=submit]");
    await ap.waitForSelector(".llm-settings > p.error");
    const urlErr = await ap.locator(".llm-settings > p.error").innerText();
    check("admin: a bad address is refused", urlErr.includes("http:// 또는 https://"), urlErr);
    await ap.fill("input[name=baseUrl]", "http://127.0.0.1:9/v1");
    await ap.click("button.load-models");
    await ap.waitForSelector(".model-list .list-error", { timeout: 40000 });
    check("admin: no server at the address: list unavailable", (await ap.locator(".model-list .list-error").innerText()).includes("모델 목록을 불러오지 못했"));
    await save();
    s = await get();
    check("admin: compatible saved with its address", s.provider === "openai_compatible" && s.baseUrl === "http://127.0.0.1:9/v1" && s.model === "llama3.3", JSON.stringify(s));
    check("admin: test allowed without a key for a self-hosted server", await ap.locator("button", { hasText: "연결 테스트" }).isEnabled());
    await shot(ap, "admin-llm-compatible");

    // Server agent: a picker of configured agents, no key, no model list, model optional. Not tested (real CLI).
    await choose("agent");
    await ap.waitForSelector(".agent-select, .no-agents");
    check("admin: agent has no key, address, region or model list",
      await ap.locator(".key-state").count() === 0 && await ap.locator("input[name=baseUrl]").count() === 0
      && await ap.locator(".region-select").count() === 0 && await ap.locator("button.load-models").count() === 0);
    check("admin: agent model is optional", (await ap.locator(".llm-settings .setting-field > span:first-child", { hasText: "모델 ID (선택)" }).count()) === 1);
    const agents = s.agents ?? [];
    let agentLabels = [];
    if (agents.length > 0) {
      await openList(".agent-select");
      agentLabels = await ap.locator(".agent-select li .agent-option").allInnerTexts();
      await closeList();
    }
    check("admin: configured agents listed", agentLabels.length === agents.length
      && agents.every((a, i) => agentLabels[i].includes(a.id)), agentLabels.join(" | "));
    const usable = agents.find((a) => a.available);
    if (usable) {
      await openList(".agent-select");
      await ap.click(`.agent-select li:has([data-agent="${usable.id}"])`);
      await ap.fill(".llm-settings input[name=model]", "");
      await shot(ap, "admin-llm-agent");
      await save();
      s = await get();
      check("admin: agent saved by id, switched off", s.provider === "agent" && s.agent === usable.id && s.model === "" && !s.enabled, JSON.stringify(s));
      check("admin: current model shows the agent", (await ap.locator(".current-model").innerText()).includes(usable.id));
    } else {
      console.log("SKIP agent save: no agent installed");
    }
    for (const a of agents.filter((x) => !x.available)) {
      await openList(".agent-select");
      const item = ap.locator(`.agent-select li:has([data-agent="${a.id}"])`);
      check(`admin: missing agent ${a.id} can't be picked`, (await item.getAttribute("aria-disabled")) === "true");
      await item.click();
      check(`admin: picking missing agent ${a.id} does nothing`, !(await ap.locator(".agent-select .select-value").innerText()).includes(a.id) || a.id === s.agent);
      await closeList();
    }

    // Back to OpenAI: its key is still there; remove it.
    await choose("openai");
    check("admin: OpenAI's model remembered", (await ap.inputValue(".llm-settings input[name=model]")) === "gpt-5-mini");
    check("admin: OpenAI's key still set", (await ap.locator(".key-state").innerText()).includes("설정됨"));
    await ap.locator("button", { hasText: "키 삭제" }).click();
    await ap.locator(".confirm-dialog button.danger").click();
    await ap.waitForSelector(".key-state:not(.set)");
    s = await get();
    check("admin: key removed", s.provider === "openai" && s.providers.openai.apiKeySet === false, JSON.stringify(s));
    await ad.ctx.close();
  }
} finally {
  // ---- Put everything back --------------------------------------------------------------------
  if (postId) {
    sql(`DELETE FROM drafts WHERE target = ${quote(`edit:${postId}`)}`);
    sql(`DELETE FROM entries WHERE public_id = ${quote(postId)}`);
  }
  if (!anyKeyBefore) {
    const put = (body) => call("/api/admin/settings/llm", { method: "PUT", body: JSON.stringify({ enabled: false, apiKey: "", ...body }) });
    for (const [provider, model] of [["openai", "gpt-5-mini"], ["gemini", "x"], ["deepseek", "x"], ["glm", "glm-4.6"], ["openai_compatible", "llama3.3"]])
      await put({ provider, model, baseUrl: provider === "openai_compatible" ? "http://127.0.0.1:9/v1" : null });
    await put({ provider: "anthropic", model: "claude-opus-5-5" });
  }
  const after = (await call("/api/admin/settings/llm")).body;
  check("restore: LLM settings back (off, no keys)", anyKeyBefore
    || (after.enabled === false && after.provider === "anthropic" && after.model === "claude-opus-5-5"
      && Object.values(after.providers).every((p) => !p.apiKeySet)), JSON.stringify(after));
  if (postId) check("restore: test post removed", (await call(`/api/entries/${postId}`)).status === 404);
  await browser.close();
}

check("no console errors", consoleErrors.length === 0, consoleErrors.join(" | "));
console.log(`\n${fails === 0 ? "ALL PASSED" : `${fails} FAILED`}`);
process.exit(fails ? 1 : 0);
