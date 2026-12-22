// Themes and editor plugins, end to end: the install overlay (who made it, who signed it, the
// warning), signed/unsigned/tampered packages, applying a theme with templates, widgets and
// variables, customizing it, safe mode, a hostile theme (scripts, handlers, javascript: links, raw
// output, forged slots, missing required slots), and a plugin block written in the editor, shown
// on the page, refused with bad data and falling back to its text when the plugin is off.
// Everything it installs, trusts and writes is removed at the end; ByteDefault is in use again.
// Usage: node extensions.mjs   (dev site on :3000, API on :5080; examples/extensions has npm install run)
import { chromium } from "playwright-core";
import { pack, signingKey, zip } from "../../examples/extensions/pack.mjs";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const EX = new URL("../../examples/extensions/", import.meta.url).pathname;
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${JSON.stringify(extra)}]` : ""}`);
  if (!cond) fails++;
};
const H = { "X-Bytelog-Request": "1" };
const S = Date.now().toString(36).slice(-5);

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctxOf = async () => {
  const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 }, colorScheme: "light" });
  await ctx.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
  return ctx;
};
const page = await (await ctxOf()).newPage();
const anon = await (await ctxOf()).newPage();
const errors = [];
const dialogs = [];
for (const p of [page, anon]) {
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("dialog", (d) => { dialogs.push(d.message()); void d.dismiss(); });
}
const posts = [];
const buf = (parts) => zip(parts);

const upload = async (bytes, name = "pkg.zip") => {
  await page.goto(`${WEB}/admin/extensions`);
  await page.waitForSelector(".extensions-admin");
  await page.setInputFiles('.extensions-admin input[type="file"]', { name, mimeType: "application/zip", buffer: bytes });
};
const dialog = () => page.locator("dialog.install-dialog");
const card = (name) => page.locator(".ext-card", { has: page.locator(".ext-name", { hasText: name }) });
const api = async (method, path, data) => {
  const r = await page.request.fetch(`${WEB}${path}`, { method, headers: H, ...(data ? { data } : {}) });
  let body = null;
  try { body = await r.json(); } catch { /* none */ }
  return { status: r.status(), body };
};
const cssVar = (p, name) => p.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const settle = (p) => p.waitForLoadState("networkidle").catch(() => {});
const safeBox = () => page.locator(".extensions-admin input[type='checkbox']").first();
/** Does something on the admin page and waits for its list to load again (after the change and the cache expiry). */
const settled = async (action) => {
  let acted = false;
  const changed = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/admin/extensions"), { timeout: 30000 })
    .then(() => { acted = true; });
  const reloaded = page.waitForResponse((r) => acted && r.request().method() === "GET" && /\/api\/admin\/extensions$/.test(r.url()), { timeout: 30000 });
  await action();
  await changed;
  await reloaded;
};
const toggleSafe = async (on) => {
  await page.goto(`${WEB}/admin/extensions`);
  await page.waitForSelector(".extensions-admin");
  if ((await safeBox().isChecked()) === on) return;
  // The page loads itself again once safe mode changes (nothing of a theme or plugin stays in it).
  await Promise.all([page.waitForNavigation({ waitUntil: "load", timeout: 30000 }), on ? safeBox().check() : safeBox().uncheck()]);
  await page.waitForSelector(".extensions-admin");
};
/** Changes made through the API directly reach pages within half a minute; the admin page's own expire the cache at once. */
async function expire() {
  await toggleSafe(true);
  await toggleSafe(false);
}

try {
  await page.goto(`${WEB}/login`);
  await page.fill('input[name="username"]', process.env.BYTELOG_USER ?? "owner");
  await page.fill('input[type="password"]', process.env.BYTELOG_PASSWORD ?? "correct horse battery");
  await page.click('.auth-form button[type="submit"]');
  await page.waitForURL(`${WEB}/`, { timeout: 60000 });
  await api("PUT", "/api/admin/extensions/safe-mode", { enabled: false });
  await expire();

  // ---- the admin page --------------------------------------------------------------------------
  await page.goto(`${WEB}/admin/extensions`);
  await page.waitForSelector(".extensions-admin");
  check("ByteDefault is listed, built in and in use", await card("ByteDefault").locator(".badge-active").count() === 1
    && await card("ByteDefault").getByText("기본 제공").count() === 1);
  check("the admin menu has the page", await page.locator(".admin-nav a[href$='/admin/extensions']").count() >= 1);

  // ---- a signed theme: the overlay --------------------------------------------------------------
  const key = await signingKey();
  const paperZip = buf(await pack({ dir: `${EX}paper-theme`, sign: true, key }));
  await upload(paperZip, "paper.zip");
  await dialog().waitFor();
  const dtext = await dialog().innerText();
  check("overlay: name, kind and version", dtext.includes("Paper") && dtext.includes("테마") && dtext.includes("1.0.0"), dtext);
  check("overlay: who made it", dtext.includes("ByteLog Examples") && dtext.includes("github.com/0x00000FF/bytelog"));
  check("overlay: who signed it, with the key's fingerprint", dtext.includes("examples@bytelog.invalid") && /([0-9A-F]{4} ){9}[0-9A-F]{4}/.test(dtext), dtext);
  check("overlay: verified but untrusted key", dtext.includes("서명 확인됨 · 신뢰하지 않은 키"));
  check("overlay: warns about code ByteLog doesn't provide (the theme has a script)",
    dtext.includes("ByteLog가 제공하지 않은 코드") && await dialog().locator(".install-warning.code").count() === 1);
  check("overlay: says the maker isn't confirmed by a trusted signature", dtext.includes("서명으로 확인되지 않았습니다"));
  await page.screenshot({ path: `${process.env.SHOTS ?? "/tmp"}/ext-install.png` }).catch(() => {});
  await dialog().locator(".install-trust input").check();
  await dialog().locator('button[type="submit"]').click();
  await dialog().waitFor({ state: "detached" });
  await card("Paper").waitFor();
  check("installed, not yet applied, signed by a key now trusted",
    await card("Paper").locator(".badge-active").count() === 0 && (await card("Paper").locator(".sig-badge").innerText()).includes("신뢰하는 키"));
  check("the key is in the trusted list", (await page.locator(".ext-keys").innerText()).includes("ByteLog Examples"));

  // ---- applying it: templates, style, widgets, variables -----------------------------------------
  await card("Paper").getByRole("button", { name: "적용" }).click();
  await card("Paper").locator(".badge-active").waitFor();
  await anon.goto(`${WEB}/`);
  await settle(anon);
  check("pages carry the theme and its layout", await anon.locator("html").getAttribute("data-site-theme") === "paper"
    && await anon.locator("html").getAttribute("data-layout-header") === "centered");
  check("tokens: the theme's accent", (await cssVar(anon, "--accent")).includes("#2f5d50"));
  check("header template: the theme's brand, the core's search, menus and sign-in",
    await anon.locator(".site-header.themed .paper-brand").count() === 1 && await anon.locator(".site-header .search-box, .site-header form[role='search'], .site-header input[type='search']").count() >= 1
    && await anon.locator(".site-header .nav").count() >= 1 && await anon.locator(".site-header .theme-menu").count() === 1);
  check("theme.css applies", await anon.locator(".paper-brand").evaluate((e) => getComputedStyle(e).fontSize) === "32px");
  check("card template with the core's badges slot", await anon.locator(".entry-card.themed .paper-card").count() > 0);
  check("footer template with a variable", await anon.locator(".site-footer.themed .paper-foot").count() === 1);
  check("boolean variable as an attribute", await anon.locator("html").getAttribute("data-t-show-excerpt") === "true");

  // A post whose title and tag try to break out of the template.
  const evil = `<img src=x onerror="alert('t')"> "제목" ${S}`;
  const r = await api("POST", "/api/entries", {
    title: evil, format: "doc", visibility: "public", tags: [`tag${S}`],
    body: { v: 1, rows: [{ id: "r1", blocks: [{ id: "p1", type: "paragraph", text: [{ t: "본문 내용" }] }] }] },
  });
  check("hostile-title post created", r.status === 201, r.body);
  posts.push(r.body?.id);
  await anon.goto(`${WEB}/e/${r.body.id}`);
  await settle(anon);
  check("entry template: head, body and actions slots", await anon.locator(".entry-page.themed .paper-entry-head .entry-title").count() === 1
    && (await anon.locator(".entry-page.themed").innerText()).includes("본문 내용") && await anon.locator(".entry-page.themed .entry-actions").count() === 1);
  check("the title stays text", (await anon.locator(".entry-page.themed .entry-title").innerText()).includes("<img src=x")
    && await anon.locator(".entry-page img[onerror], img[src='x']").count() === 0);
  check("widget: <paper-progress> upgraded with its shadow root",
    await anon.locator("paper-progress").evaluate((e) => !!e.shadowRoot && !!customElements.get("paper-progress")).catch(() => false));
  await anon.goto(`${WEB}/`);
  check("list: the hostile title as text, no image", (await anon.locator(".paper-card").first().innerText()).length > 0
    && await anon.locator("img[src='x'], [onerror]").count() === 0);

  // ---- customizing it ----------------------------------------------------------------------------
  await page.goto(`${WEB}/admin/extensions/theme/paper`);
  await page.waitForSelector(".theme-settings");
  const accentRow = page.locator(".theme-colors tr", { hasText: "강조" }).first();
  await accentRow.locator("input").first().fill("#aa2200");
  await page.locator(".theme-settings").getByRole("button", { name: "저장" }).click();
  await page.locator(".saved-note").waitFor();
  await anon.goto(`${WEB}/`);
  check("saved accent shows on the site", (await cssVar(anon, "--accent")).includes("#aa2200"));
  await accentRow.locator("input").first().fill("#fff;}body{display:none");
  await page.locator(".theme-settings").getByRole("button", { name: "저장" }).click();
  await page.locator(".theme-settings .error").waitFor();
  check("a value that would break out of CSS is refused", (await page.locator(".theme-settings .error").innerText()).includes("설정 값이 올바르지 않습니다"));
  const inj = await api("PUT", "/api/admin/extensions/theme/paper", { settings: { variables: { footerText: "</style><script>alert(1)</script>" } } });
  check("text variables are stored as text", inj.status === 200, inj);
  await expire();
  await anon.goto(`${WEB}/`);
  check("…and printed as text, in CSS as an escaped string", (await anon.locator(".paper-foot").innerText()).includes("<script>alert(1)</script>")
    && await anon.locator("script:not([src]):not([nonce])", { hasText: "alert(1)" }).count() === 0);

  // ---- safe mode ----------------------------------------------------------------------------------
  await toggleSafe(true);
  await anon.goto(`${WEB}/`);
  check("safe mode: ByteDefault, no templates", await anon.locator("html").getAttribute("data-site-theme") === "bytedefault"
    && await anon.locator(".paper-brand").count() === 0);
  await toggleSafe(false);
  await anon.goto(`${WEB}/`);
  check("safe mode off: the theme is back", await anon.locator("html").getAttribute("data-site-theme") === "paper");

  // ---- a hostile, unsigned theme --------------------------------------------------------------------
  const bad = new Map([
    ["templates/header.liquid", `<div class="bad-head" onclick="alert(1)" style="display:none"><a href="javascript:alert(1)">js</a><a href="//evil.example/">pr</a>
      <script>alert(1)</script><img src="https://evil.example/t.gif"><iframe src="https://evil.example"></iframe>
      <form action="https://evil.example"><input name="x"></form>{{ site.name | raw }}<bytelog-slot data-name="nav" data-k="guess"></bytelog-slot>
      {% slot "search" %}{% slot "search" %}<svg onload="alert(1)"></svg></div>`],
    ["templates/card.liquid", `<div class="bad-card">{{ entry.title | raw }}{{ entry.constructor }}{{ entry.__proto__ }}</div>`],
  ]);
  const badZip = buf(await pack({ manifest: { bytelog: 1, kind: "theme", id: `evil${S}`, name: `Evil ${S}`, version: "0.0.1", author: { name: "Mallory" } }, files: bad }));
  await upload(badZip, "evil.zip");
  await dialog().waitFor();
  const btext = await dialog().innerText();
  check("unsigned: says so, and warns about styles from elsewhere", btext.includes("서명 없음") && btext.includes("ByteLog가 제공하지 않은 스타일") && btext.includes("Mallory"));
  check("unsigned: no trust checkbox", await dialog().locator(".install-trust").count() === 0);
  await dialog().locator('button[type="submit"]').click();
  await dialog().waitFor({ state: "detached" });
  await card(`Evil ${S}`).getByRole("button", { name: "적용" }).click();
  await card(`Evil ${S}`).locator(".badge-active").waitFor();
  dialogs.length = 0;
  await anon.goto(`${WEB}/`);
  await settle(anon);
  const head = anon.locator(".bad-head");
  check("hostile header rendered (minus what it may not do)", await head.count() === 1);
  check("no handlers, inline styles, scripts, frames, forms, svg or outside pictures",
    await anon.evaluate(() => {
      const h = document.querySelector(".bad-head");
      // The core's search slot is a form; nothing else of the kind may be there.
      const own = [...h.querySelectorAll("*")].filter((e) => !e.closest(".search-box"));
      return !h.getAttribute("onclick") && !h.getAttribute("style")
        && !own.some((e) => /^(script|iframe|form|input|svg|img)$/i.test(e.tagName) || [...e.attributes].some((a) => /^on|^style$/i.test(a.name)));
    }));
  check("no javascript: or protocol-relative links", await anon.evaluate(() =>
    [...document.querySelectorAll(".bad-head a")].every((a) => !a.getAttribute("href") || /^(\/[^/]|https?:)/.test(a.getAttribute("href")))));
  check("a forged slot marker does nothing; each slot once", await anon.locator(".site-header .search-box").count() === 1);
  check("required slots left out are added: sign-in menu, language and theme menus", await anon.locator(".site-header .nav").count() >= 1
    && await anon.locator(".site-header .theme-menu").count() === 1);
  check("raw output and prototypes still can't inject", await anon.locator("img[src='x'], [onerror]").count() === 0
    && !(await anon.locator(".bad-card").first().innerText()).includes("function"));
  check("no alert ran", dialogs.length === 0, dialogs);

  // ---- tampered package ----------------------------------------------------------------------------
  const parts = await pack({ dir: `${EX}paper-theme`, sign: true, key });
  const tampered = parts.map(([n, b]) => [n, n === "manifest.json" ? Buffer.from(b.toString().replace("A quiet", "A loud").replace('"version": "1.0.0"', '"version": "1.0.9"')) : b]);
  await upload(buf(tampered), "tampered.zip");
  await page.locator(".extensions-admin .error").waitFor();
  check("a changed manifest breaks the signature: refused", (await page.locator(".extensions-admin .error").innerText()).includes("서명이 올바르지 않아"));
  const hashBad = parts.map(([n, b]) => [n, n === "theme.css" ? Buffer.from(`${b}\nbody{}`) : b]);
  await upload(buf(hashBad), "hash.zip");
  await page.locator(".extensions-admin .error").waitFor();
  check("a changed file breaks its hash: refused", (await page.locator(".extensions-admin .error").innerText()).includes("해시"));

  // ---- the plugin ------------------------------------------------------------------------------------
  await upload(buf(await pack({ dir: `${EX}callout-plugin`, sign: true, key })), "callout.zip");
  await dialog().waitFor();
  const ptext = await dialog().innerText();
  check("plugin overlay: signed by the trusted key, still warns about code", ptext.includes("서명 확인됨 · 신뢰하는 키")
    && ptext.includes("방문자와 관리자의 브라우저에서") && ptext.includes("에디터 플러그인"));
  await dialog().locator('button[type="submit"]').click();
  await dialog().waitFor({ state: "detached" });
  check("installed switched off", !(await card("Callout").locator("input[type='checkbox']").isChecked()));
  await settled(() => card("Callout").locator("input[type='checkbox']").check());

  // Back to Paper (the evil theme goes later), then write a post with a callout in the editor.
  await card("Paper").getByRole("button", { name: "적용" }).click();
  await card("Paper").locator(".badge-active").waitFor();
  await page.goto(`${WEB}/write`);
  await page.waitForSelector(".ed-content", { timeout: 60000 });
  await page.fill(".title-input", `콜아웃 ${S}`);
  await page.locator(".ed-content").click();
  check("the page knows the plugin", (await page.content()).includes("/api/extensions/plugin/callout/"), await (await page.request.get(`${WEB}/api/plugins`)).text());
  await page.keyboard.type("/callout");
  await page.waitForSelector(".ed-slash");
  check("the plugin's block is in the slash menu", (await page.locator(".ed-slash").innerText()).includes("콜아웃"));
  await page.keyboard.press("Enter");
  const area = page.locator(".ed-plugin-frame textarea");
  await area.waitFor({ timeout: 15000 });
  check("its editor runs in the block (shadow root, plugin style)", await page.locator(".ed-plugin-frame").evaluate((e) => !!e.shadowRoot?.querySelector("link[rel=stylesheet][integrity]")));
  await area.fill(`조심하세요 ${S}`);
  await page.locator(".ed-plugin-frame button", { hasText: "주의" }).click();
  await page.click('.composer button[type="submit"]');
  await page.waitForURL(/\/e\/[A-Za-z0-9]{12}$/, { timeout: 60000 });
  const pid = page.url().split("/").pop();
  posts.push(pid);
  const saved = (await api("GET", `/api/entries/${pid}`)).body.entry;
  const doc = typeof saved.body === "string" ? JSON.parse(saved.body) : saved.body;
  const pb = doc.rows.flatMap((x) => x.blocks).find((b) => b.type === "plugin");
  check("saved as a plugin block with its data and text", pb?.plugin === "callout" && pb.data.tone === "warn" && pb.data.text === `조심하세요 ${S}` && pb.fallback === `조심하세요 ${S}`, pb);

  await anon.goto(`${WEB}/e/${pid}`);
  await settle(anon);
  await anon.locator("bytelog-plugin:state(running)").waitFor({ timeout: 15000 });
  check("on the page: the plugin's view in a shadow root", await anon.locator("bytelog-plugin .callout[data-tone='warn']").count() === 1
    && (await anon.locator("bytelog-plugin .callout-text").innerText()) === `조심하세요 ${S}`);
  check("the module was loaded with its hash", await anon.evaluate(() => !!document.querySelector("script[data-plugin='callout'][integrity^='sha384-']")));
  check("the fallback is in the HTML for no-script readers and feeds", (await (await anon.request.get(`${WEB}/e/${pid}`)).text()).includes(`조심하세요 ${S}`));

  const badData = await api("POST", "/api/entries", { title: `x ${S}`, format: "doc", visibility: "private",
    body: { v: 1, rows: [{ id: "r", blocks: [{ id: "b", type: "plugin", plugin: "callout", block: "box", v: 1, data: { tone: "evil", text: "x" }, fallback: "x" }] }] } });
  check("data its schema refuses is refused", badData.status === 400 && JSON.stringify(badData.body).includes("doc.plugin_data"), badData.body);
  const badBlock = await api("POST", "/api/entries", { title: `x ${S}`, format: "doc", visibility: "private",
    body: { v: 1, rows: [{ id: "r", blocks: [{ id: "b", type: "plugin", plugin: "callout", block: "nope", v: 1, data: {}, fallback: "x" }] }] } });
  check("a block the plugin doesn't have is refused", badBlock.status === 400 && JSON.stringify(badBlock.body).includes("doc.plugin_block"), badBlock.body);

  await page.goto(`${WEB}/admin/extensions`);
  await settled(() => card("Callout").locator("input[type='checkbox']").uncheck());
  await anon.goto(`${WEB}/e/${pid}`);
  await settle(anon);
  await anon.waitForTimeout(800);
  const off = { text: await anon.locator("bytelog-plugin").innerText(), running: await anon.locator("bytelog-plugin:state(running)").count(),
    script: await anon.evaluate(() => !!document.querySelector("script[data-plugin]")), list: await (await anon.request.get(`${WEB}/api/plugins`)).text() };
  check("plugin off: its text shows instead", off.text.includes(`조심하세요 ${S}`) && off.running === 0 && !off.script, off);

  check("no page errors", errors.length === 0, errors);
} catch (e) {
  console.log("FAIL thrown", e);
  fails++;
} finally {
  // Clean up: ByteDefault in use, everything installed here removed, the key untrusted, posts gone.
  await api("PUT", "/api/admin/extensions/safe-mode", { enabled: false }).catch(() => {});
  await api("PUT", "/api/admin/extensions/theme/bytedefault", { enabled: true }).catch(() => {});
  const list = (await api("GET", "/api/admin/extensions").catch(() => ({ body: null }))).body;
  for (const x of [...(list?.themes ?? []), ...(list?.plugins ?? [])]) {
    if (!x.builtin && (x.id === "paper" || x.id === "callout" || x.id.startsWith("evil"))) await api("DELETE", `/api/admin/extensions/${x.kind}/${x.id}`);
  }
  for (const k of list?.trustedKeys ?? []) if (k.userIds.some((u) => u.includes("examples@bytelog.invalid"))) await api("DELETE", `/api/admin/extensions/keys/${k.fingerprint}`);
  for (const id of posts) if (id) await api("DELETE", `/api/entries/${id}`);
  try { await expire(); } catch { /* best effort */ }
  await browser.close();
}
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
