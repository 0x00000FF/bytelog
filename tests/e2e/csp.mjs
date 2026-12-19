// Content-Security-Policy: the admin page (/admin/csp) and what the site sends. Adds and removes an
// origin, shows a validation error inline, checks that the header (on the admin page and on a real
// page) follows, switches to report-only and back, makes a page report a violation, and allows the
// blocked origin from the report list with one click. Leaves the settings and reports as it found
// them (reports: cleared).
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2] ?? "screenshots";
const H = { "X-Bytelog-Request": "1" };
/** The proxy keeps the policy this long before asking the API again. */
const PROXY_CACHE_MS = 11_000;
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1200, height: 1000 } });
await ctx.addInitScript(() => {
  window.__csp = [];
  document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.effectiveDirective} ${e.blockedURI}`));
});
const page = await ctx.newPage();
const consoleErrors = [];
const nativeDialogs = [];
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
page.on("pageerror", (e) => consoleErrors.push(String(e)));
page.on("dialog", (d) => { nativeDialogs.push(d.message()); void d.dismiss(); });

const api = (path) => page.request.get(`${WEB}${path}`).then((r) => r.json());
const reports = () => api("/api/admin/csp/reports");
const pageHeaders = async (path = "/") => (await page.request.get(`${WEB}${path}`)).headers();
/** The header text the policy tab shows (same data, read from the API so any tab can ask). */
const headerBlock = async () => (await api("/api/admin/settings/csp")).headers.map((h) => `${h.name}: ${h.value}`).join("\n");
const tab = async (path) => { await page.click(`.page-tabs a[href="${path}"]`); await page.waitForURL((u) => u.pathname === path); };
const directive = (d) => page.locator(`.csp-directive[data-directive="${d}"]`);
async function save() {
  await page.click('.csp-settings button[type="submit"]');
  await page.waitForFunction(() => !document.querySelector('.csp-settings button[type="submit"] .fa-spin'));
}

// ---- log in -----------------------------------------------------------------------------------
await page.goto(`${WEB}/login`);
await page.fill('input[name="username"]', USER);
await page.fill('input[type="password"]', PASSWORD);
await page.click('.auth-form button[type="submit"]');
await page.waitForURL(`${WEB}/`);
check("login", await page.waitForSelector("header .nav-me").then(() => true, () => false));

const original = await api("/api/admin/settings/csp");
await page.request.delete(`${WEB}/api/admin/csp/reports`, { headers: H });

try {
  // ---- what pages get ---------------------------------------------------------------------------
  const h0 = await pageHeaders("/");
  const nonce = /'nonce-([^']+)'/.exec(h0["content-security-policy"] ?? "")?.[1];
  check("pages carry a nonce-based policy", !!nonce && /script-src 'self' 'nonce-[^']+' 'strict-dynamic'/.test(h0["content-security-policy"])
    && !/script-src[^;]*'unsafe-inline'/.test(h0["content-security-policy"]), h0["content-security-policy"]);
  check("…with a fresh nonce per request", /'nonce-([^']+)'/.exec((await pageHeaders("/"))["content-security-policy"])?.[1] !== nonce);
  const html = await (await page.request.get(`${WEB}/`)).text();
  const n = /'nonce-([^']+)'/.exec((await pageHeaders("/"))["content-security-policy"])?.[1];
  const tags = html.match(/<script\b[^>]*>/g) ?? [];
  check("every script tag carries the page's nonce", tags.length > 0 && tags.every((t) => /nonce="[^"]+"/.test(t)), String(n));
  const feed = (await page.request.get(`${WEB}/rss.xml`)).headers();
  check("feeds get the fixed strict policy", feed["content-security-policy"] === "default-src 'none'; frame-ancestors 'none'", feed["content-security-policy"]);
  const apiRes = (await page.request.get(`${WEB}/api/site`)).headers();
  check("API JSON gets default-src 'none'", apiRes["content-security-policy"] === "default-src 'none'; frame-ancestors 'none'", apiRes["content-security-policy"]);

  // ---- admin page -------------------------------------------------------------------------------
  await page.goto(`${WEB}/admin/csp`);
  await page.waitForSelector(".csp-mode");
  // (the nav's Suspense fallback can still be in the DOM next to the real tabs for a moment)
  const shape = [await page.locator("h1.admin-title").innerText(), Math.min(1, await page.locator('.admin-nav a[href="/admin/csp"]').count()),
    await page.locator(".page-tabs a").allInnerTexts(), await page.locator(".csp-mode label").count(), await page.locator(".csp-directive").count()];
  check("policy tab: heading, nav entry, three tabs, mode only", JSON.stringify(shape) === JSON.stringify(["보안 정책", 1, ["정책", "허용 출처", "위반 보고"], 2, 0]), JSON.stringify(shape));
  check("policy tab: header block shows the policy",
    /^Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-\{nonce\}'/.test(await page.locator(".csp-header").innerText()));
  check("no CSP violations on the admin page", (await page.evaluate(() => window.__csp)).length === 0, (await page.evaluate(() => window.__csp)).join(" | "));
  await tab("/admin/csp/sources");
  await page.waitForSelector(".csp-directive");
  check("sources tab: seven directives and the presets, no mode",
    (await page.locator(".csp-directive").count()) === 7 && (await page.locator(".csp-preset").count()) >= 15 && (await page.locator(".csp-mode:visible").count()) === 0
    && (await page.locator(".page-tabs a.active").allInnerTexts()).includes("허용 출처"),
    JSON.stringify([await page.locator(".csp-directive").count(), await page.locator(".csp-preset").count(), await page.locator(".csp-mode:visible").count(),
      await page.locator(".page-tabs a.active").allInnerTexts()]));
  check("nothing is there unless the admin put it there", (await page.locator(".csp-chip").count()) === 0
    && !(await headerBlock()).includes("pstatic"), await headerBlock());

  // presets: turning one on fills the lists (unsaved), removing one origin makes it partial
  const yt = page.locator('.csp-preset[data-preset="youtube"]');
  await yt.locator("input").check();
  check("preset on: its origins appear under their directives",
    (await directive("frame-src").locator(".csp-chip").allInnerTexts()).map((x) => x.trim()).join() === "https://www.youtube-nocookie.com,https://www.youtube.com"
    && (await directive("img-src").locator(".csp-chip").innerText()).trim() === "https://i.ytimg.com");
  check("preset on: nothing stored before saving", !(await headerBlock()).includes("youtube"));
  await directive("img-src").getByRole("button", { name: "https://i.ytimg.com 제거" }).click();
  check("one origin removed: the preset shows as partial", (await yt.getAttribute("class")).includes("partial")
    && await yt.locator("input").evaluate((el) => el.indeterminate));
  await yt.locator("input").click();
  check("partial preset clicked: all its origins go", (await page.locator(".csp-chip").count()) === 0);
  await yt.locator("input").check();
  await save();
  await page.waitForSelector(".saved-note");
  check("preset saved: header has its origins", (await headerBlock()).includes("frame-src https://www.youtube-nocookie.com https://www.youtube.com;")
    && (await headerBlock()).includes("https://i.ytimg.com"), await headerBlock());
  await yt.locator("input").uncheck();
  await save();
  check("preset off and saved: origins gone", !(await headerBlock()).includes("youtube") && (await headerBlock()).includes("frame-src 'none';"), await headerBlock());

  // add an origin
  const YT = "https://www.youtube-nocookie.com";
  await directive("frame-src").locator("input").fill(`  ${YT}  `);
  await directive("frame-src").locator("button", { hasText: "추가" }).click();
  check("added origin shows as a chip (trimmed)", (await directive("frame-src").locator(".csp-chip").innerText()).trim() === YT);
  await save();
  await page.waitForSelector(".saved-note");
  check("saved: header block reflects it", (await headerBlock()).includes(`frame-src ${YT};`), await headerBlock());
  await page.screenshot({ path: `${SHOTS}/csp-admin-added.png`, fullPage: true });

  // validation errors show inline under their directive
  await directive("script-src").locator("input").fill("javascript:alert(1)");
  await directive("script-src").locator("input").press("Enter");
  await directive("img-src").locator("input").fill("http://images.example.com");
  await directive("img-src").locator("button", { hasText: "추가" }).click();
  await save();
  await directive("script-src").locator(".error").waitFor();
  check("invalid source: error under script-src", (await directive("script-src").locator(".error").innerText()).includes("올바른 출처가 아닙니다: javascript:alert(1)"));
  check("plain http: error under img-src", (await directive("img-src").locator(".error").innerText()).includes("localhost"));
  check("nothing saved", !(await headerBlock()).includes("javascript") && !(await api("/api/admin/settings/csp")).sources["script-src"].length);
  await page.screenshot({ path: `${SHOTS}/csp-admin-errors.png`, fullPage: true });
  await directive("script-src").getByRole("button", { name: "javascript:alert(1) 제거" }).click();
  await directive("img-src").getByRole("button", { name: "http://images.example.com 제거" }).click();
  check("removing the entry clears its error", (await directive("script-src").locator(".error").count()) === 0);

  // the site follows the saved policy
  await sleep(PROXY_CACHE_MS);
  check("pages get the added origin", (await pageHeaders("/"))["content-security-policy"]?.includes(`frame-src ${YT};`));

  // remove it again
  await directive("frame-src").getByRole("button", { name: `${YT} 제거` }).click();
  await save();
  check("removed: frame-src back to 'none'", (await headerBlock()).includes("frame-src 'none';"));

  // report-only mode (the policy tab)
  await tab("/admin/csp");
  await page.waitForSelector(".csp-mode");
  await page.click('.csp-mode label:has-text("보고만")');
  await save();
  await page.waitForSelector(".saved-note");
  check("report-only: header block switches the header name", (await page.locator(".csp-header").innerText()).startsWith("Content-Security-Policy-Report-Only: "));
  await sleep(PROXY_CACHE_MS);
  const ro = await pageHeaders("/");
  check("report-only: pages send Content-Security-Policy-Report-Only (and still block framing)",
    /'nonce-/.test(ro["content-security-policy-report-only"] ?? "") && !ro["content-security-policy"] && ro["x-frame-options"] === "DENY",
    JSON.stringify(ro));
  await page.click('.csp-mode label:has-text("차단")');
  await save();
  check("back to enforce", (await headerBlock()).startsWith("Content-Security-Policy: "));
  await sleep(PROXY_CACHE_MS);

  // a page reports a blocked image and an inline handler
  await page.goto(`${WEB}/`);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => {
    const box = document.createElement("div");
    box.innerHTML = '<img src="https://tracker.example.net/pixel.gif?uid=42" alt=""><img src="/nope.png" onerror="window.__pwned = 1" alt="">';
    document.body.append(box);
  });
  await sleep(1000);
  check("blocked in the page", await page.evaluate(() => window.__pwned === undefined
    && window.__csp.includes("img-src https://tracker.example.net/pixel.gif?uid=42")));
  let got = [];
  for (let i = 0; i < 20 && got.length < 2; i++) { await sleep(500); got = await reports(); }
  const tracker = got.find((r) => r.blocked === "https://tracker.example.net");
  check("reports arrive, origin only, page path only", tracker?.directive === "img-src" && tracker.documentPath === "/" && tracker.target === "img-src"
    && got.some((r) => r.blocked === "inline" && r.target === null), JSON.stringify(got));

  await page.goto(`${WEB}/admin/csp/reports`);
  const row = page.locator('.csp-report-table tr[data-blocked="https://tracker.example.net"]');
  await row.waitFor();
  check("report list: the blocked origin with 허용, inline without", (await row.locator("button", { hasText: "허용" }).count()) === 1
    && (await page.locator('.csp-report-table tr[data-blocked="inline"] button', { hasText: "허용" }).count()) === 0);
  await page.screenshot({ path: `${SHOTS}/csp-admin-reports.png`, fullPage: true });
  await row.locator("button", { hasText: "허용" }).click();
  await row.waitFor({ state: "detached" });
  await tab("/admin/csp/sources");
  await page.waitForSelector(".csp-directive");
  const chips = (await directive("img-src").locator(".csp-chip").allInnerTexts()).map((t) => t.trim());
  check("허용: origin added to img-src, report gone",
    chips.includes("https://tracker.example.net") && /img-src 'self' data: blob:[^;]* https:\/\/tracker\.example\.net[;\s]/.test(await headerBlock()),
    JSON.stringify([chips, await headerBlock()]));
  check("…and stored", (await api("/api/admin/settings/csp")).sources["img-src"].includes("https://tracker.example.net"));

  // delete all, through the site's confirm dialog
  await tab("/admin/csp/reports");
  await page.waitForSelector(".csp-report-table tbody tr");
  await page.click('.csp-reports-head button:has-text("모두 삭제")');
  await page.waitForSelector("dialog[open]");
  await page.click('dialog[open] button:has-text("모두 삭제")');
  await page.waitForSelector(".csp-report-table td.center");
  check("모두 삭제 empties the list", (await reports()).length === 0);
  check("no native dialogs", nativeDialogs.length === 0, nativeDialogs.join(" | "));
} finally {
  // ---- restore ----------------------------------------------------------------------------------
  await page.request.put(`${WEB}/api/admin/settings/csp`, { headers: H, data: { mode: original.mode, sources: original.sources } });
  await page.request.delete(`${WEB}/api/admin/csp/reports`, { headers: H });
}
const after = await api("/api/admin/settings/csp");
check("settings restored", after.mode === original.mode && JSON.stringify(after.sources) === JSON.stringify(original.sources));
// Expected: the two violations made on purpose above (Chrome logs them as errors).
// So is the 400 of the save with invalid entries.
const unexpected = consoleErrors.filter((e) => !/tracker\.example\.net|script-src-attr|inline event handler|nope\.png|status of 400/.test(e));
check("no unexpected console errors", unexpected.length === 0, unexpected.join(" | "));

await browser.close();
console.log(`\n${fails === 0 ? "ALL PASSED" : `${fails} FAILED`}`);
process.exit(fails === 0 ? 0 : 1);
