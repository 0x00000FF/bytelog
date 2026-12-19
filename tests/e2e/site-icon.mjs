// Admin: the site icon. Uploads a wide picture in Admin → 설정 → 사이트 (button and drag-and-drop),
// checks the cropped preview, saves it, and follows it into the page head, /favicon.ico and the web
// app manifest; then goes back to the default icon. The icon is put back as it was at the end.
// Usage: node site-icon.mjs [screenshot dir]
import { mkdirSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};
const shot = (target, name) => SHOTS && target.screenshot({ path: `${SHOTS}/${name}.png` });

// ---- helpers ---------------------------------------------------------------------------------

const H = { "X-Bytelog-Request": "1" };
const login = await fetch(`${WEB}/api/auth/login`, {
  method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ username: USER, password: PASSWORD }),
});
const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("bytelog.auth="));
if (!login.ok || !cookie) {
  console.log(`FAIL could not sign in as ${USER} (${login.status})`);
  process.exit(1);
}
const siteInfo = async () => (await fetch(`${WEB}/api/site`)).json();
const bytes = async (path) => Buffer.from(await (await fetch(`${WEB}${path}`)).arrayBuffer());
const putIcon = async (buffer) => {
  const form = new FormData();
  form.append("file", new Blob([buffer], { type: "image/png" }), "icon.png");
  return fetch(`${WEB}/api/admin/settings/site/icon`, { method: "PUT", headers: { ...H, cookie }, body: form });
};
const resetIcon = () => fetch(`${WEB}/api/admin/settings/site/icon`, { method: "DELETE", headers: { ...H, cookie } });

/** An RGBA PNG whose pixels come from `paint(x, y)`. */
function png(w, h, paint) {
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "ascii");
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) Buffer.from(paint(x, y)).copy(raw, y * (w * 4 + 1) + 1 + x * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
// 480 × 240: red and blue bands left and right, the centred square teal with an amber disc.
const WIDE = png(480, 240, (x, y) => {
  if (x < 120) return [220, 40, 40, 255];
  if (x >= 360) return [40, 70, 220, 255];
  return (x - 240) ** 2 + (y - 120) ** 2 < 80 ** 2 ? [245, 170, 20, 255] : [20, 130, 120, 255];
});
const TALL = png(160, 320, (x, y) => (y < 80 || y >= 240 ? [0, 0, 0, 0] : [120, 60, 200, 255])); // transparent bands
const TINY = png(24, 24, () => [0, 0, 0, 255]);

/** RGB of a few points of what the page shows inside `locator` (a screenshot read back by the browser). */
async function pixelsOf(page, locator, points) {
  const b64 = (await locator.screenshot()).toString("base64");
  return page.evaluate(async ({ b64, points }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    return points.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)]);
  }, { b64, points });
}

const headIcons = (page) => page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"], link[rel="shortcut icon"], link[rel="manifest"]')]
    .map((l) => [`${l.rel}${l.sizes?.value ? ` ${l.sizes.value}` : ""}`, l.getAttribute("href")])));

// ---- run ---------------------------------------------------------------------------------------

const original = (await siteInfo()).iconVersion ?? null;
// A custom icon in place before the test comes back from its largest file.
const originalPicture = original ? await bytes(`/api/site/icon/icon-512.png?v=${original}`) : null;
const originalFavicon = await bytes("/favicon.ico");

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const errors = [];
try {
  const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1280, height: 1000 } });
  const [name, value] = cookie.split(/=(.*)/s);
  await ctx.addCookies([{ name, value, domain: "localhost", path: "/", httpOnly: true, sameSite: "Strict" }]);
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));

  if (original) {
    await resetIcon();
  }
  await page.goto(`${WEB}/admin/site`);
  const section = page.locator('[data-testid="site-icon"]');
  await section.waitFor();
  await page.waitForSelector('[data-testid="icon-preview-180"]');
  const before = await headIcons(page);
  check("head: built-in icon links (no ?v=)", before["icon 32x32"] === "/api/site/icon/icon-32.png"
    && before["apple-touch-icon 180x180"] === "/api/site/icon/apple-touch-icon.png" && before["shortcut icon"] === "/api/site/icon/favicon.ico"
    && before.manifest === "/manifest.webmanifest", JSON.stringify(before));
  check("admin: the default icon is marked", (await section.innerText()).includes("기본 아이콘"));
  check("admin: no native select", (await page.locator("select").count()) === 0);
  const imagesLoaded = (pg) => pg.waitForFunction(() => [...document.querySelectorAll('[data-testid="site-icon"] img')].every((i) => i.complete && i.naturalWidth > 0));
  await imagesLoaded(page);
  const corner = await pixelsOf(page, page.locator('[data-testid="icon-preview-180"]'), [[90, 3]]);
  check("default: the feather on the accent square", corner[0].every((c, i) => Math.abs(c - [0x8a, 0x4b, 0x2a][i]) < 16), JSON.stringify(corner));
  await shot(section, "01-default");
  await shot(section.locator(".icon-tabs"), "00-default-tabs");
  if (SHOTS) {
    const dark = await browser.newContext({ locale: "ko-KR", colorScheme: "dark", viewport: { width: 1280, height: 1000 } });
    await dark.addCookies([{ name, value, domain: "localhost", path: "/", httpOnly: true, sameSite: "Strict" }]);
    const dp = await dark.newPage();
    await dp.goto(`${WEB}/admin/site`);
    await dp.waitForSelector('[data-testid="icon-preview-180"]');
    await imagesLoaded(dp);
    await shot(dp.locator('[data-testid="site-icon"]'), "00-default-dark");
    await dark.close();
  }

  // Too small: refused at once, inline.
  await page.setInputFiles('[data-testid="icon-file"]', { name: "tiny.png", mimeType: "image/png", buffer: TINY });
  await section.locator(".error").waitFor();
  check("admin: a 24 px picture is refused inline", (await section.locator(".error").innerText()).includes("48"));
  await shot(section, "02-too-small");

  // Wide picture by button: the preview shows its centred square before saving.
  await page.setInputFiles('[data-testid="icon-file"]', { name: "wide.png", mimeType: "image/png", buffer: WIDE });
  await page.waitForFunction(() => document.querySelector('[data-testid="icon-preview-180"]')?.getAttribute("src")?.startsWith("blob:"));
  check("admin: chosen picture previewed (not saved yet)", (await section.innerText()).includes("저장 전") && (await section.locator(".error").count()) === 0);
  const crop = await page.evaluate(() => {
    const img = document.querySelector('[data-testid="icon-preview-180"]');
    const style = getComputedStyle(img);
    return { fit: style.objectFit, position: style.objectPosition, w: img.naturalWidth, h: img.naturalHeight };
  });
  check("admin: preview crops the centred square", crop.fit === "cover" && crop.position === "50% 50%" && crop.w === 480 && crop.h === 240, JSON.stringify(crop));
  // What the browser draws in the 180 px slot: teal at the left and right edges (the centre), not the bands.
  const drawn = await pixelsOf(page, page.locator('[data-testid="icon-preview-180"]'), [[4, 90], [175, 90], [90, 90]]);
  const near = (a, b) => a.every((c, i) => Math.abs(c - b[i]) < 24);
  check("admin: preview shows the centred square, not the bands", near(drawn[0], [20, 130, 120]) && near(drawn[1], [20, 130, 120])
    && near(drawn[2], [245, 170, 20]), JSON.stringify(drawn));
  await shot(section, "03-wide-preview");

  await section.getByRole("button", { name: "아이콘 저장" }).click();
  await section.locator(".saved-note").waitFor();
  const v1 = (await siteInfo()).iconVersion;
  check("save: new version", /^[0-9a-f]{16}$/.test(v1 ?? ""), String(v1));
  await page.waitForFunction((v) => document.querySelector('[data-testid="icon-preview-180"]')?.getAttribute("src")?.endsWith(`?v=${v}`), v1);
  check("save: previews show the saved icon", true);
  await shot(section, "04-saved");

  // The page head links the new icon.
  await page.reload();
  await section.waitFor();
  const after = await headIcons(page);
  check("head: icons carry ?v= of the new version", after["icon 32x32"] === `/api/site/icon/icon-32.png?v=${v1}`
    && after["icon 192x192"] === `/api/site/icon/icon-192.png?v=${v1}` && after["apple-touch-icon 180x180"] === `/api/site/icon/apple-touch-icon.png?v=${v1}`
    && after["shortcut icon"] === `/api/site/icon/favicon.ico?v=${v1}` && after.manifest === `/manifest.webmanifest?v=${v1}`, JSON.stringify(after));
  const linked = await page.evaluate(async (href) => {
    const r = await fetch(href);
    return { status: r.status, type: r.headers.get("content-type"), cache: r.headers.get("cache-control") };
  }, after["icon 32x32"]);
  check("head: the linked icon loads, cached for good", linked.status === 200 && linked.type === "image/png" && linked.cache.includes("immutable"), JSON.stringify(linked));
  check("admin: a custom icon offers the reset", await section.getByRole("button", { name: "기본 아이콘으로" }).isVisible());

  // /favicon.ico gives the new bytes.
  const fav = await bytes("/favicon.ico");
  const apiFav = await bytes(`/api/site/icon/favicon.ico?v=${v1}`);
  check("/favicon.ico: the new icon", fav.equals(apiFav) && !fav.equals(originalFavicon) && fav.readUInt16LE(2) === 1 && fav.readUInt16LE(4) === 3);
  const favRes = await fetch(`${WEB}/favicon.ico`);
  check("/favicon.ico: image/x-icon, short cache", favRes.headers.get("content-type") === "image/x-icon" && favRes.headers.get("cache-control") === "public, max-age=300",
    `${favRes.headers.get("content-type")} ${favRes.headers.get("cache-control")}`);

  // The manifest lists the icons.
  const manRes = await fetch(`${WEB}${after.manifest}`);
  const manifest = await manRes.json();
  check("manifest: served as a manifest", manRes.ok && manRes.headers.get("content-type")?.startsWith("application/manifest+json"));
  check("manifest: name and 192/512 icons of the new version", manifest.name === (await siteInfo()).name
    && JSON.stringify(manifest.icons.map((i) => [i.src, i.sizes])) === JSON.stringify([[`/api/site/icon/icon-192.png?v=${v1}`, "192x192"], [`/api/site/icon/icon-512.png?v=${v1}`, "512x512"]])
    && /^#[0-9a-f]{6}$/i.test(manifest.theme_color) && /^#[0-9a-f]{6}$/i.test(manifest.background_color), JSON.stringify(manifest));

  // Drag and drop: a tall picture with transparent bands; then cancel.
  await page.evaluate((b64) => {
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([data], "tall.png", { type: "image/png" }));
    const zone = document.querySelector('[data-testid="site-icon"]');
    zone.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
    zone.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, TALL.toString("base64"));
  await page.waitForFunction(() => document.querySelector('[data-testid="icon-preview-180"]')?.getAttribute("src")?.startsWith("blob:"));
  check("drop: a dropped picture is previewed", (await section.innerText()).includes("저장 전"));
  await shot(section, "05-dropped");
  await section.getByRole("button", { name: "취소" }).click();
  await page.waitForFunction((v) => document.querySelector('[data-testid="icon-preview-180"]')?.getAttribute("src")?.endsWith(`?v=${v}`), v1);
  check("drop: cancel keeps the saved icon", (await siteInfo()).iconVersion === v1);

  // Dark scheme of the admin, for the screenshots.
  if (SHOTS) {
    const dark = await browser.newContext({ locale: "ko-KR", colorScheme: "dark", viewport: { width: 1280, height: 1000 } });
    await dark.addCookies([{ name, value, domain: "localhost", path: "/", httpOnly: true, sameSite: "Strict" }]);
    const dp = await dark.newPage();
    await dp.goto(`${WEB}/admin/site`);
    await dp.waitForSelector('[data-testid="icon-preview-180"]');
    await dp.waitForFunction(() => [...document.querySelectorAll('[data-testid="site-icon"] img')].every((i) => i.complete && i.naturalWidth > 0));
    await shot(dp.locator('[data-testid="site-icon"]'), "06-saved-dark");
    await dark.close();
  }

  // Back to the default icon, behind the confirm dialog.
  await section.getByRole("button", { name: "기본 아이콘으로" }).click();
  await page.waitForSelector("dialog.confirm-dialog[open]");
  await shot(page, "07-reset-confirm");
  await page.click('dialog.confirm-dialog[open] button[type="submit"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="icon-preview-180"]')?.getAttribute("src") === "/api/site/icon/apple-touch-icon.png");
  check("reset: back to the default", (await siteInfo()).iconVersion === null && (await section.innerText()).includes("기본 아이콘"));
  await page.reload();
  await section.waitFor();
  const reset = await headIcons(page);
  check("reset: head links the built-in icon again", reset["icon 32x32"] === "/api/site/icon/icon-32.png" && reset.manifest === "/manifest.webmanifest", JSON.stringify(reset));
  check("reset: /favicon.ico is the built-in one again", (await bytes("/favicon.ico")).equals(original ? await bytes("/api/site/icon/favicon.ico") : originalFavicon));
  await shot(section, "08-reset");

  check("no console errors (CSP included)", errors.length === 0, errors.join(" | "));
} finally {
  // Put the icon back as it was.
  if (original && originalPicture) await putIcon(originalPicture);
  else if ((await siteInfo()).iconVersion) await resetIcon();
  await browser.close();
}
check("icon as it was before the test", ((await siteInfo()).iconVersion ?? null) === null ? original === null : !!original);

console.log(`\n${fails === 0 ? "ALL PASSED" : `${fails} FAILED`}`);
process.exit(fails ? 1 : 0);
