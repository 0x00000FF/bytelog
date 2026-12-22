// Apple, Microsoft, LINE, Discord, Reddit, Twitch, Slack and Yahoo! JAPAN sign-in: the admin's settings (Apple's own form and checks,
// the private key never shown back), each provider's authorize redirect (callback, PKCE/state,
// Apple's form_post), Apple's SameSite=None correlation cookie, and Apple's POST callback getting
// reaching the sign-in handler. No one signs in anywhere; Slack's and Yahoo! JAPAN's public discovery
// documents are fetched by the API to build their redirects.
// The credentials and toggles are removed at the end.
// Usage: node sso-providers.mjs   (dev site on :3000, API on :5080)
import { generateKeyPairSync } from "node:crypto";
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== "" ? `  [${JSON.stringify(extra)}]` : ""}`);
  if (!cond) fails++;
};
const H = { "X-Bytelog-Request": "1" };
const p256 = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
const p384 = generateKeyPairSync("ec", { namedCurve: "P-384" }).privateKey.export({ type: "pkcs8", format: "pem" });

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 900 } });
await ctx.addCookies([{ name: "bytelog-lang", value: "ko", domain: "localhost", path: "/", sameSite: "Lax" }]);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const api = async (method, path, data) => {
  const r = await page.request.fetch(`${WEB}${path}`, { method, headers: H, ...(data ? { data } : {}) });
  let body = null;
  try { body = await r.json(); } catch { /* none */ }
  return { status: r.status(), body };
};
let before = null;

try {
  await page.goto(`${WEB}/login`, { waitUntil: "networkidle" });
  await page.fill('input[name="username"]', process.env.BYTELOG_USER ?? "owner");
  await page.fill('input[type="password"]', process.env.BYTELOG_PASSWORD ?? "correct horse battery");
  await page.click('.auth-form button[type="submit"]');
  await page.waitForURL(`${WEB}/`, { timeout: 60000 });
  before = (await api("GET", "/api/admin/settings/comments")).body;

  // ---- the admin page ---------------------------------------------------------------------------
  await page.goto(`${WEB}/admin/settings`, { waitUntil: "networkidle" });
  for (const [key, name] of [["apple", "Apple"], ["microsoft", "Microsoft"], ["line", "LINE"], ["discord", "Discord"],
    ["reddit", "Reddit"], ["twitch", "Twitch"], ["slack", "Slack"], ["yahoojp", "Yahoo! JAPAN"]]) {
    const row = page.locator(`li[data-provider="${key}"]`);
    check(`${name} is listed with its mark`, (await row.count()) === 1 && (await row.locator(".provider-name").innerText()).includes(name)
      && (await row.locator(".brand-icon, .brand-mark").count()) === 1);
  }
  const apple = page.locator('li[data-provider="apple"]');
  await apple.locator("button.secondary.small").click();
  const form = apple.locator(".credential-editor");
  check("Apple has its own form: Services ID, Team ID, Key ID, private key, callback",
    (await form.locator("input").count()) >= 4 && (await form.locator("textarea").count()) === 1
    && (await form.locator('input[name="callbackUrl"]').inputValue()).endsWith("/api/auth/signin-apple"));
  await form.locator("input").nth(0).fill("com example");
  await form.locator("input").nth(1).fill("ABC");
  await form.locator("input").nth(2).fill("TOOLONGKEYID1");
  await form.locator("textarea").fill(p384);
  await form.locator('button[type="submit"]').click();
  await form.locator(".error").waitFor();
  const err = await form.locator(".error").innerText();
  check("bad values are refused, a P-384 key too", err.includes("Services ID") && err.includes("Team ID") && err.includes("P-256"), err);
  await form.locator("input").nth(0).fill("com.example.blog.signin");
  await form.locator("input").nth(1).fill("ABCDE12345");
  await form.locator("input").nth(2).fill("AB12CD34EF");
  await form.locator("textarea").fill(p256);
  await form.locator('button[type="submit"]').click();
  await apple.locator(".client-id").waitFor();
  const saved = (await api("GET", "/api/admin/settings/comments")).body;
  const ap = saved.providers.find((x) => x.key === "apple");
  check("saved: configured, ids shown back", ap.configured && ap.clientId === "com.example.blog.signin"
    && saved.apple?.teamId === "ABCDE12345" && saved.apple?.keyId === "AB12CD34EF");
  check("the private key never comes back", !JSON.stringify(saved).includes("PRIVATE KEY") && !JSON.stringify(saved).includes(p256.split("\n")[1]));
  const generic = await api("PUT", "/api/admin/settings/oauth/apple", { clientId: "x", clientSecret: "y" });
  check("Apple can't be set through the generic client id/secret form", generic.status === 404, generic.status);
  const keep = await api("PUT", "/api/admin/settings/apple", { servicesId: "com.example.blog.signin", teamId: "ABCDE12345", keyId: "AB12CD34EF", privateKey: "" });
  check("an empty key keeps the stored one", keep.status === 200, keep.body);

  // ---- the other three: plain client id and secret ---------------------------------------------
  for (const key of ["microsoft", "line", "discord", "reddit", "twitch", "slack", "yahoojp"]) {
    const r = await api("PUT", `/api/admin/settings/oauth/${key}`, { clientId: `${key}-client-123`, clientSecret: "s3cret-value" });
    check(`${key}: credentials saved`, r.status === 200 && r.body.providers.find((x) => x.key === key)?.configured, r.status);
  }
  const all = ["apple", "microsoft", "line", "discord", "reddit", "twitch", "slack", "yahoojp"];
  const now = (await api("GET", "/api/admin/settings/comments")).body;
  const on = await api("PUT", "/api/admin/settings/comments", {
    allowMembers: now.allowMembers, allowGuests: now.allowGuests,
    providers: [...new Set([...now.providers.filter((x) => x.enabled).map((x) => x.key), ...all])],
    signIn: [...new Set([...now.providers.filter((x) => x.signIn).map((x) => x.key), ...all])],
  });
  check("offered for sign-in and comments", on.status === 200, on.body);

  // ---- the sign-in page and each provider's redirect ---------------------------------------------
  const anon = await (await browser.newContext({ locale: "ko-KR" })).newPage();
  await anon.goto(`${WEB}/login`, { waitUntil: "networkidle" });
  for (const key of all) check(`login page: ${key} button`, (await anon.locator(`a.sns-button.${key}`).count()) === 1);

  const expect = {
    microsoft: /^https:\/\/login\.microsoftonline\.com\/common\/oauth2\/v2\.0\/authorize\?/,
    line: /^https:\/\/access\.line\.me\/oauth2\/v2\.1\/authorize\?/,
    discord: /^https:\/\/discord\.com\/(api\/)?oauth2\/authorize\?/,
    apple: /^https:\/\/appleid\.apple\.com\/auth\/authorize\?/,
    reddit: /^https:\/\/www\.reddit\.com\/api\/v1\/authorize\?/,
    twitch: /^https:\/\/id\.twitch\.tv\/oauth2\/authorize\?/,
    slack: /^https:\/\/slack\.com\/openid\/connect\/authorize\?/,
    yahoojp: /^https:\/\/auth\.login\.yahoo\.co\.jp\/yconnect\/v2\/authorization\?/,
  };
  for (const key of all) {
    const r = await anon.request.get(`${WEB}/api/auth/external/${key}?returnUrl=%2F`, { maxRedirects: 0 });
    const loc = r.headers().location ?? "";
    const q = new URL(loc.startsWith("http") ? loc : "https://x.invalid/").searchParams;
    check(`${key}: redirects to its authorize endpoint`, r.status() === 302 && expect[key].test(loc), loc.slice(0, 120));
    check(`${key}: our callback, our client, a state`, (q.get("redirect_uri") ?? "").endsWith(`/api/auth/signin-${key}`)
      && (q.get("client_id") ?? "").length > 0 && (q.get("state") ?? "").length > 20, [q.get("redirect_uri"), q.get("client_id")]);
    if (key === "apple") {
      check("apple: asks for name and email, answered by form_post", q.get("response_mode") === "form_post"
        && (q.get("scope") ?? "").includes("name") && (q.get("scope") ?? "").includes("email"), [q.get("response_mode"), q.get("scope")]);
      const cookie = (r.headersArray().filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value)).find((c) => /Correlation/i.test(c)) ?? "";
      check("apple: the correlation cookie survives a cross-site POST (SameSite=None; Secure; HttpOnly)",
        /samesite=none/i.test(cookie) && /secure/i.test(cookie) && /httponly/i.test(cookie), cookie);
    } else {
      check(`${key}: client id is the one stored`, q.get("client_id") === `${key}-client-123`);
    }
    if (key === "slack" || key === "yahoojp") {
      check(`${key}: OpenID Connect with PKCE and a nonce`, (q.get("scope") ?? "").split(" ").includes("openid")
        && q.get("code_challenge_method") === "S256" && (q.get("nonce") ?? "").length > 20, [q.get("scope"), q.get("code_challenge_method")]);
    }
  }

  // Apple answers with a POST without our header: sign-in handlers take their callbacks before the
  // CSRF header guard, so it reaches Apple's handler, which refuses a forged one (no correlation/state).
  const forged = await anon.request.post(`${WEB}/api/auth/signin-apple`, { form: { state: "forged", code: "x" }, maxRedirects: 0 });
  check("apple: its callback gets past the header guard, and a forged answer fails sign-in",
    forged.status() === 302 && (forged.headers().location ?? "").includes("/login?error=external"), [forged.status(), forged.headers().location]);
  const guarded = await anon.request.post(`${WEB}/api/auth/comments`, { data: {}, maxRedirects: 0 });
  check("other POSTs without the header are still refused by the guard", guarded.status() === 403, guarded.status());
  check("no page errors", errors.length === 0, errors);
} catch (e) {
  console.log("FAIL thrown", e);
  fails++;
} finally {
  for (const key of ["apple", "microsoft", "line", "discord", "reddit", "twitch", "slack", "yahoojp"]) await api("DELETE", `/api/admin/settings/oauth/${key}`).catch(() => {});
  if (before) {
    await api("PUT", "/api/admin/settings/comments", {
      allowMembers: before.allowMembers, allowGuests: before.allowGuests,
      providers: before.providers.filter((x) => x.enabled).map((x) => x.key), signIn: before.providers.filter((x) => x.signIn).map((x) => x.key),
    }).catch(() => {});
  }
  await browser.close();
}
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
