// Post documents on the published page: every block type, side-by-side rows and a block spanning
// two rows (desktop grid, mobile stack), citations ↔ references (scrolling + highlight, #ref-n deep
// links), code highlighting with the Visual Studio colours in light and dark, the image lightbox
// (wheel zoom, drag, double-click, Esc, focus), a zip FileRef with SHA-256 and archive tree,
// tables with formulas, KaTeX equations, the YouTube iframe, and no CSP violations. Then a
// protected document: unlock → it renders, and its file downloads only after its SHA-256 checks.
// Then the table of contents: sidebar (scrollspy, jumps, #h- deep links, heading links), the sticky
// bar's sheet on phones and dropdown on tablets, a translation's headings, a protected post's only
// once it is open. A finished translation is written straight into the database (docker compose).
// Posts are created through the API and removed at the end; the CSP settings are put back.
// Usage: node doc-view.mjs [screenshot dir]
import { execFileSync } from "node:child_process";
import { createHash, webcrypto } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, name, full = true) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: full, caret: "initial" });
const subtle = webcrypto.subtle;
const b64 = (buf) => Buffer.from(buf).toString("base64");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
/** Runs SQL in the compose database (a finished translation without an LLM). */
const sql = (query) => execFileSync("docker", ["compose", "exec", "-T", "postgres", "psql", "-U", "bytelog", "-d", process.env.BYTELOG_DB ?? "bytelog", "-v", "ON_ERROR_STOP=1", "-tAc", query],
  { cwd: ROOT, encoding: "utf8" }).trim();
const quote = (s) => `'${String(s).replaceAll("'", "''")}'`;

// ---- API ---------------------------------------------------------------------------------------

const H = { "Content-Type": "application/json", "X-Bytelog-Request": "1" };
async function login() {
  for (let i = 0; ; i++) {
    const res = await fetch(`${WEB}/api/auth/login`, { method: "POST", headers: H, body: JSON.stringify({ username: USER, password: PASSWORD }) });
    const body = await res.json().catch(() => ({}));
    if (res.ok && !body.twoFactorRequired) return res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("bytelog.auth="));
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
async function upload(name, bytes, encrypted = false) {
  const form = new FormData();
  form.append("file", new Blob([bytes]), name);
  const res = await fetch(`${WEB}/api/files${encrypted ? "?encrypted=true" : ""}`, {
    method: "POST", headers: { "X-Bytelog-Request": "1", cookie }, body: form,
  });
  if (!res.ok) throw new Error(`upload ${name}: ${res.status} ${await res.text()}`);
  return res.json();
}

// ---- test files: PNGs and a zip, made here ----------------------------------------------------

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function png(w, h, hue) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      const check = ((x >> 5) + (y >> 5)) % 2;
      raw[i] = (x * 255 / w + hue) & 255; raw[i + 1] = (y * 255 / h) & 255; raw[i + 2] = check ? 220 : 60;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function zip(files) {
  const locals = []; const centrals = []; let offset = 0;
  for (const [name, content] of files) {
    const n = Buffer.from(name); const data = Buffer.from(content); const crc = crc32(data);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(10, 4); l.writeUInt32LE(crc, 14);
    l.writeUInt32LE(data.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(n.length, 26);
    locals.push(l, n, data);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(10, 6); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    centrals.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const ZIP_FILES = [["src/", ""], ["src/main.cs", "class A {}\n"], ["src/util/helper.py", "print('hi')\n"], ["README.md", "# Demo\n"]];
const LISTING = {
  format: "zip",
  entries: [{ path: "src", size: 0, dir: true }, { path: "src/main.cs", size: 11 }, { path: "src/util", size: 0, dir: true },
    { path: "src/util/helper.py", size: 12 }, { path: "README.md", size: 7 }],
  totalEntries: 5, totalSize: 30,
};
const fileRef = (up, bytes, type) => ({ id: up.id, name: up.name, type, size: bytes.length, sha256: sha256(bytes) });

// ---- the document ------------------------------------------------------------------------------

const stamp = Date.now().toString(36);
/** A tag of this run only: feeds are cached for minutes, so an earlier run's posts must not answer. */
const TAG = `doc-e2e-${stamp}`;
const YT = "dQw4w9WgXcQ";
const p = (id, ...runs) => ({ id, type: "paragraph", text: runs });
function publicDoc(img1, img2, zipRef) {
  return {
    v: 1,
    rows: [
      { id: "r1", blocks: [{ id: "h1", type: "heading", level: 2, text: [{ t: "문서 렌더링" }] }] },
      { id: "r2", blocks: [p("p1", { t: "굵게", b: true }, { t: " · " }, { t: "기울임", i: true }, { t: " · " }, { t: "밑줄", u: true },
        { t: " · " }, { t: "취소", s: true }, { t: " · " }, { t: "npm run build", code: true }, { t: " · " },
        { t: "외부 링크", href: "https://example.com/docs" }, { ref: "x1" }, { br: true }, { t: "둘째 줄 인용" }, { ref: "x2" }, { t: " 다시" }, { ref: "x1" })] },
      // A photo two rows tall with a paragraph beside it on each row.
      { id: "r3", spans: [2, 1], widths: [0.55, 0.45], blocks: [
        { id: "img1", type: "image", file: img1, alt: "격자 무늬", width: 1200, height: 800, caption: [{ t: "격자 무늬 사진" }],
          exif: { make: "Canon", model: "Canon EOS R5", lens: "RF 50mm F1.2 L", focalLength: 50, fNumber: 2.8, exposureTime: 0.004, iso: 200, takenAt: "2026-05-01T09:30:00" } },
        p("beside1", { t: "사진 옆 첫째 문단." })] },
      { id: "r3b", blocks: [p("beside2", { t: "사진 옆 둘째 문단." })] },
      { id: "r4", blocks: [
        { id: "list1", type: "list", ordered: true, items: [[{ t: "하나" }], [{ t: "둘" }, { ref: "x2" }]] },
        { id: "quote1", type: "quote", text: [{ t: "인용문입니다." }] }] },
      { id: "r5", blocks: [{ id: "tbl", type: "table", headerRows: 1, caption: [{ t: "가격표" }], style: { striped: true },
        cells: [
          [{ text: [{ t: "품목" }] }, { text: [{ t: "가격" }] }, { text: [{ t: "비고" }] }],
          [{ text: [{ t: "차" }] }, { text: [{ t: "3000" }], format: { kind: "currency", currency: "KRW" } }, { text: [{ t: "따뜻함" }], rowSpan: 2, bg: "yellow" }],
          [{ text: [{ t: "커피" }] }, { text: [{ t: "4500" }], format: { kind: "currency", currency: "KRW" } }, null],
          [{ text: [{ t: "합계" }], colSpan: 1, bg: "#1f3a93" }, { text: [], formula: "=SUM(B2:B3)", format: { kind: "currency", currency: "KRW" } }, { text: [{ t: "-" }] }],
        ] }] },
      { id: "r6", blocks: [{ id: "code1", type: "code", language: "csharp", filename: "Program.cs", caption: [{ t: "진입점" }],
        code: "public static class Program\n{\n    // entry point\n    public static void Main() => System.Console.WriteLine(\"hi\");\n}" }] },
      { id: "r7", blocks: [
        { id: "code2", type: "code", language: "python", code: "def add(a, b):\n    return a + b  # sum\n" },
        { id: "code3", type: "code", language: "javascript", code: "const x = await fetch('/api');\nexport default x;" }] },
      { id: "r8", blocks: [{ id: "vid", type: "video", source: { embed: { provider: "youtube", id: YT } }, caption: [{ t: "예시 영상" }] }] },
      { id: "r9", blocks: [{ id: "zip", type: "file", file: zipRef, archive: LISTING }] },
      { id: "r10", blocks: [{ id: "eq1", type: "math", tex: "e^{i\\pi} + 1 = 0", numbered: true }] },
      { id: "r11", blocks: [{ id: "eq2", type: "math", tex: "\\int_0^1 x^2\\,dx = \\frac{1}{3}" }] },
      { id: "r12", blocks: [{ id: "lnk", type: "link", url: "https://example.org/article", title: "예시 기사", description: "링크 카드 설명", siteName: "Example" }] },
      { id: "r13", blocks: [{ id: "hr", type: "divider" }] },
      { id: "r14", blocks: [{ id: "img2", type: "image", file: img2, alt: "두 번째", width: 600, height: 900 }, p("after", { t: "마지막 문단." })] },
    ],
    refs: [
      { id: "x1", title: "첫째 출처", url: "https://example.net/one" },
      { id: "x2", title: "둘째 출처", note: "12쪽" },
      { id: "x3", title: "인용 안 한 출처", url: "https://example.net/three" },
    ],
  };
}

// ---- protected posts: the browser's encryption, done here ---------------------------------------

const enc = new TextEncoder();
async function deriveBits(password, salt, iterations) {
  const material = await subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, 256));
}
async function encryptFileBytes(bytes) {
  const raw = webcrypto.getRandomValues(new Uint8Array(32));
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode("bytelog:file:v1") }, key, bytes);
  return { blob: Buffer.from(ct), key: b64(raw), iv: b64(iv) };
}
async function sealPost(password, payload) {
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const iterations = 600_000;
  const bits = await deriveBits(password, salt, iterations);
  const key = await subtle.importKey("raw", bits, "AES-GCM", false, ["encrypt"]);
  const mac = await subtle.importKey("raw", bits, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode("bytelog:entry:v1") }, key, enc.encode(JSON.stringify(payload)));
  return {
    iterations, salt: b64(salt), iv: b64(iv), ciphertext: b64(ct),
    accessToken: b64(await subtle.sign("HMAC", mac, enc.encode("bytelog:access:v1"))),
  };
}

// ---- browser -------------------------------------------------------------------------------------

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const consoleErrors = [];
async function context({ lang = "ko", width = 1280, height = 900, scheme = "light", mobile = false } = {}) {
  const ctx = await browser.newContext({
    locale: "ko-KR", viewport: { width, height }, colorScheme: scheme, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1,
    acceptDownloads: true,
  });
  await ctx.addCookies([{ name: "bytelog-lang", value: lang, domain: "localhost", path: "/", sameSite: "Lax" }]);
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });
  // The player is not loaded from YouTube in a test: a blank page stands in.
  await ctx.route(/^https:\/\/(www\.youtube-nocookie\.com|player\.vimeo\.com)\//, (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>player</title>" }));
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(`${m.text()} @ ${m.location()?.url ?? ""}`));
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  return { ctx, page };
}
const cspOf = (page) => page.evaluate(() => window.__csp);

const created = [];
const cspBefore = (await call("/api/admin/settings/csp")).body;
const box = (page, sel) => page.locator(sel).first().boundingBox();

try {
  // The admin allows the YouTube player (the preset's frame origin) for this run.
  const frames = [...new Set([...(cspBefore.sources["frame-src"] ?? []), "https://www.youtube-nocookie.com"])];
  const put = await call("/api/admin/settings/csp", { method: "PUT", body: JSON.stringify({ mode: cspBefore.mode, sources: { ...cspBefore.sources, "frame-src": frames } }) });
  check("csp: YouTube frames allowed for the run", put.status === 204 || put.status === 200, put.text);

  const img1Bytes = png(1200, 800, 0);
  const img2Bytes = png(600, 900, 90);
  const zipBytes = zip(ZIP_FILES);
  const [u1, u2, uz] = await Promise.all([upload("grid.png", img1Bytes), upload("tall.png", img2Bytes), upload("demo.zip", zipBytes)]);
  const zipRef = fileRef(uz, zipBytes, "application/zip");
  const doc = publicDoc(fileRef(u1, img1Bytes, "image/png"), fileRef(u2, img2Bytes, "image/png"), zipRef);

  const res = await call("/api/entries", { method: "POST", body: JSON.stringify({ title: `문서 보기 ${stamp}`, format: "doc", body: doc, visibility: "public", tags: [TAG] }) });
  check("api: doc post created", res.status === 201, res.text);
  const id = res.body?.id;
  created.push(id);
  const bad = await call("/api/entries", { method: "POST", body: JSON.stringify({ title: "x", format: "doc", body: { ...doc, rows: [{ id: "r", blocks: [{ id: "b", type: "code", language: "plaintext", code: "x" }] }] } }) });
  check("api: a code-only document is empty", bad.status === 400 && JSON.stringify(bad.body?.errors?.body) === '["doc.empty"]', bad.text);

  // CSP changes reach the pages within the proxy's cache time.
  await sleep(11_000);

  // ---- desktop, light ---------------------------------------------------------------------------
  const light = await context();
  const lp = light.page;
  await lp.goto(`${WEB}/e/${id}`);
  await lp.waitForSelector(".doc .doc-group");
  const html = await (await lp.request.get(`${WEB}/e/${id}`)).text();
  check("server: the document is in the HTML (rendered on the server)", html.includes("사진 옆 둘째 문단") && html.includes("hljs-keyword"));
  check("server: no raw JSON on the page", !html.includes('"type":"paragraph"') || html.includes("self.__next_f"), "");
  check("render: every block type", await lp.evaluate(() => [
    ".doc h2.doc-h", ".doc p.doc-p strong", ".doc em", ".doc u", ".doc s", ".doc code.doc-inline-code", ".doc ol.doc-list", ".doc blockquote.doc-quote",
    ".doc hr.doc-hr", ".doc table.doc-table", ".doc .doc-image img", ".doc .doc-video iframe", ".doc .doc-code", ".doc .doc-file",
    ".doc .doc-math .katex", ".doc a.doc-link-card", ".doc .doc-refs"].filter((s) => !document.querySelector(s))).then((missing) => missing.length === 0),
    (await lp.evaluate(() => [".doc .doc-math .katex", ".doc a.doc-link-card", ".doc .doc-file", ".doc .doc-video iframe"].filter((s) => !document.querySelector(s)))).join(","));
  const ext = lp.locator('.doc a[href="https://example.com/docs"]');
  check("links: external ones get noopener noreferrer", (await ext.getAttribute("rel")) === "noopener noreferrer");

  // Layout: the photo spans two rows; the paragraphs sit beside it, one per row.
  const [bi, b1, b2] = [await box(lp, '[data-block="img1"]'), await box(lp, '[data-block="beside1"]'), await box(lp, '[data-block="beside2"]')];
  check("layout: spanning image left, paragraphs right", bi && b1 && b2 && bi.x + bi.width <= b1.x + 1 && Math.abs(b1.x - b2.x) < 1 && b2.y > b1.y,
    JSON.stringify({ bi, b1, b2 }));
  check("layout: the image runs down past the second paragraph's top", bi && b2 && bi.y + bi.height > b2.y, JSON.stringify({ bi, b2 }));
  check("layout: widths follow the fractions", bi && b1 && Math.abs(bi.width / (bi.width + b1.width) - 0.55) < 0.04, JSON.stringify({ bi, b1 }));
  const [c2, c3] = [await box(lp, '[data-block="code2"]'), await box(lp, '[data-block="code3"]')];
  check("layout: two code blocks side by side", c2 && c3 && Math.abs(c2.y - c3.y) < 2 && c3.x > c2.x + c2.width - 1);

  // Captions numbered per kind, in the page's language.
  const captions = await lp.locator(".doc .doc-caption-label").allInnerTexts();
  check("captions: numbered per kind", ["그림 1.", "표 1.", "코드 1.", "영상 1."].every((c) => captions.includes(c)), captions.join(" | "));
  check("captions: figure/figcaption", await lp.locator('figure#b-img1 > figcaption .doc-caption-label').count() === 1);
  const capPos = await lp.evaluate(() => {
    const box = (sel) => document.querySelector(sel)?.getBoundingClientRect();
    const align = (sel) => getComputedStyle(document.querySelector(sel)).textAlign;
    return {
      tableCaptionAbove: box("#b-tbl > figcaption").bottom <= box("#b-tbl table").top + 1,
      codeCaptionBelow: box("#b-code1 figcaption").top >= box("#b-code1 pre, #b-code1 .doc-code").bottom - 1,
      imageCaptionBelow: box("#b-img1 > figcaption").top >= box("#b-img1 img").bottom - 1,
      centred: [align("#b-tbl > figcaption"), align("#b-code1 figcaption"), align("#b-img1 > figcaption")],
    };
  });
  check("captions: table on top, others below, all centred",
    capPos.tableCaptionAbove && capPos.codeCaptionBelow && capPos.imageCaptionBelow && capPos.centred.every((x) => x === "center"), JSON.stringify(capPos));
  const exif = await lp.locator("#b-img1 .doc-exif").innerText();
  check("exif: camera, lens, settings, date", /Canon EOS R5/.test(exif) && /RF 50mm/.test(exif) && /50mm · f\/2\.8 · 1\/250s · ISO 200/.test(exif) && /2026/.test(exif), exif);

  // Tables.
  check("table: header row in thead with scope", await lp.locator("#b-tbl thead th[scope=col]").count() === 3);
  check("table: merged cell", (await lp.locator("#b-tbl td[rowspan='2']").count()) === 1);
  const sum = lp.locator("#b-tbl td[title='=SUM(B2:B3)']");
  check("table: formula evaluated, formatted in the locale, shown on hover", (await sum.innerText()).replace(/\s/g, "") === "₩7,500", await sum.innerText());
  const hexCell = await lp.locator("#b-tbl td", { hasText: "합계" }).evaluate((el) => getComputedStyle(el).color);
  check("table: text on a dark fixed shade turns white", hexCell === "rgb(255, 255, 255)", hexCell);

  // Code: highlight.js classes and the Visual Studio (vs) colours.
  const kw = lp.locator("#b-code1 .hljs-keyword").first();
  check("code: highlighted on the server", await lp.locator("#b-code1 code.hljs.language-csharp .hljs-keyword").count() > 0);
  check("code: vs keyword blue", (await kw.evaluate((el) => getComputedStyle(el).color)) === "rgb(0, 0, 255)");
  check("code: vs comment green", (await lp.locator("#b-code1 .hljs-comment").first().evaluate((el) => getComputedStyle(el).color)) === "rgb(0, 128, 0)");
  check("code: vs background white", (await lp.locator("#b-code1 code.hljs").evaluate((el) => getComputedStyle(el).backgroundColor)) === "rgb(255, 255, 255)");
  check("code: language label and file name", (await lp.locator("#b-code1 .doc-code-lang").innerText()) === "C#" && (await lp.locator("#b-code1 .doc-code-file").innerText()) === "Program.cs");
  check("code: several languages", await lp.locator("#b-code2 .language-python .hljs-keyword").count() > 0 && await lp.locator("#b-code3 .language-javascript .hljs-keyword").count() > 0);

  // Video and link card.
  check("video: youtube-nocookie iframe", (await lp.locator("#b-vid iframe").getAttribute("src")) === `https://www.youtube-nocookie.com/embed/${YT}`);
  check("video: lazy, and no URL under an embedded player", (await lp.locator("#b-vid iframe").getAttribute("loading")) === "lazy"
    && (await lp.locator("#b-vid a.doc-video-link").count()) === 0);
  check("link card: rel and host", (await lp.locator("a.doc-link-card").getAttribute("rel")) === "noopener noreferrer nofollow ugc"
    && (await lp.locator("a.doc-link-card .doc-link-site").innerText()).includes("example.org"));

  // Math.
  check("math: two equations with KaTeX and MathML", await lp.locator(".doc-math .katex").count() === 2 && await lp.locator(".doc-math math").count() === 2);
  check("math: the numbered one shows (1)", (await lp.locator("#b-eq1 .doc-math-number").innerText()) === "(1)" && await lp.locator("#b-eq2 .doc-math-number").count() === 0);

  // File: SHA-256 and the archive tree, collapsed until opened.
  const sha = await lp.locator("#b-zip .doc-file-sha code").innerText();
  check("file: SHA-256 in monospace", sha === zipRef.sha256 && /mono|Menlo|Consolas/i.test(await lp.locator("#b-zip .doc-file-sha code").evaluate((el) => getComputedStyle(el).fontFamily)), sha);
  check("file: archive tree collapsed", await lp.locator("#b-zip .doc-archive-tree").count() === 0);
  await lp.locator("#b-zip .doc-file-toggle").click();
  await lp.waitForSelector("#b-zip .doc-archive-tree");
  const tree0 = await lp.locator("#b-zip .doc-archive").innerText();
  check("file: archive tree lists folders and files", ["src", "main.cs", "util", "README.md"].every((n) => tree0.includes(n)), tree0);
  check("file: archive totals", /5/.test(tree0) && /30 B/.test(tree0), tree0);
  // Folders open one level at a time.
  await lp.locator("#b-zip .doc-archive-dir summary", { hasText: "util" }).click();
  check("file: a folder opens", await lp.waitForFunction(() => document.querySelector("#b-zip .doc-archive")?.innerText.includes("helper.py"), null, { timeout: 5000 }).then(() => true, () => false));
  check("file: plain download link", (await lp.locator("#b-zip a.doc-file-button").getAttribute("href")) === `/api/files/${zipRef.id}`);
  await lp.locator("#b-zip").scrollIntoViewIfNeeded();
  if (SHOTS) await lp.locator("#b-zip").screenshot({ path: `${SHOTS}/archive-tree.png` });

  // Citations: superscripts → references, highlighted; back links → the cited spot.
  check("citations: numbered by first use", (await lp.locator("#b-p1 sup.doc-cite").allInnerTexts()).join(",") === "1,2,1");
  check("references: numbered list, uncited last", (await lp.locator(".doc-refs .doc-ref-n").allInnerTexts()).join(",") === "[1],[2],[3]"
    && (await lp.locator("#ref-3").innerText()).includes("인용 안 한 출처"));
  await lp.locator("#b-p1 sup.doc-cite a").first().click();
  await sleep(900);
  check("citation click: reference highlighted", await lp.locator("#ref-1.doc-flash").count() === 1);
  check("citation click: reference scrolled into view", await lp.locator("#ref-1").evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));
  check("citation click: #ref-1 in the address", lp.url().endsWith("#ref-1"));
  if (SHOTS) await lp.screenshot({ path: `${SHOTS}/citation-highlight.png` });
  check("references: one back link per citation", await lp.locator("#ref-1 .doc-ref-back a").count() === 2 && await lp.locator("#ref-2 .doc-ref-back a").count() === 2);
  await lp.locator("#ref-1 .doc-ref-back a").nth(1).click();
  await sleep(900);
  check("back link: the cited spot highlighted", await lp.locator("#cite-1-2.doc-flash").count() === 1);
  check("back link: scrolled to it", await lp.locator("#cite-1-2").evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));

  // Lightbox.
  await lp.locator("#b-img1 .doc-image-button").click();
  await lp.waitForSelector(".doc-lightbox .doc-lightbox-img");
  await lp.waitForFunction(() => Number(document.querySelector(".doc-lightbox-stage")?.dataset.scale) > 0 && document.querySelector(".doc-lightbox-img")?.complete);
  const stage = lp.locator(".doc-lightbox-stage");
  const scale = async () => Number(await stage.getAttribute("data-scale"));
  await sleep(300);
  const fit = Number(await stage.getAttribute("data-fit"));
  check("lightbox: opens fitted, with backdrop and caption", Math.abs((await scale()) - fit) < 0.01 && await lp.locator(".doc-lightbox-backdrop").count() === 1
    && (await lp.locator(".doc-lightbox-caption").innerText()).includes("격자 무늬 사진"), `${await scale()} ${fit} ${await lp.locator(".doc-lightbox-caption").innerText()}`);
  check("lightbox: EXIF shown", (await lp.locator(".doc-lightbox-caption .doc-exif").innerText()).includes("ISO 200"));
  check("lightbox: focus inside", await lp.evaluate(() => document.querySelector(".doc-lightbox")?.contains(document.activeElement)));
  const sb = await stage.boundingBox();
  await lp.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await lp.mouse.wheel(0, -600);
  await sleep(200);
  const zoomed = await scale();
  check("lightbox: wheel zooms in", zoomed > fit * 1.5, `${fit} → ${zoomed}`);
  const before = await lp.locator(".doc-lightbox-img").evaluate((el) => el.style.transform);
  await lp.mouse.down();
  await lp.mouse.move(sb.x + sb.width / 2 - 150, sb.y + sb.height / 2 - 80, { steps: 8 });
  await lp.mouse.up();
  const after = await lp.locator(".doc-lightbox-img").evaluate((el) => el.style.transform);
  check("lightbox: drag pans", before !== after, `${before} | ${after}`);
  if (SHOTS) await lp.screenshot({ path: `${SHOTS}/lightbox-zoomed.png` });
  await lp.keyboard.press("0");
  await sleep(300);
  check("lightbox: 0 resets", Math.abs((await scale()) - fit) < 0.01);
  await lp.keyboard.press("+");
  await sleep(300);
  check("lightbox: + zooms", (await scale()) > fit * 1.1);
  await lp.keyboard.press("ArrowLeft");
  await sleep(300);
  await lp.keyboard.press("-");
  await lp.keyboard.press("-");
  await sleep(300);
  check("lightbox: − zooms out (not below fit)", Math.abs((await scale()) - fit) < 0.01);
  await lp.mouse.dblclick(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await sleep(400);
  check("lightbox: double-click zooms in", (await scale()) > fit * 1.5);
  await lp.mouse.dblclick(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await sleep(400);
  check("lightbox: double-click again zooms back", Math.abs((await scale()) - fit) < 0.01);
  await lp.keyboard.press("ArrowRight");
  await sleep(300);
  check("lightbox: next image", (await lp.locator(".doc-lightbox-count").innerText()).startsWith("2"));
  await lp.keyboard.press("Tab"); await lp.keyboard.press("Tab"); await lp.keyboard.press("Tab"); await lp.keyboard.press("Tab");
  await lp.keyboard.press("Tab"); await lp.keyboard.press("Tab"); await lp.keyboard.press("Tab"); await lp.keyboard.press("Tab");
  check("lightbox: Tab stays inside", await lp.evaluate(() => document.querySelector(".doc-lightbox")?.contains(document.activeElement)));
  await lp.keyboard.press("Escape");
  await sleep(200);
  check("lightbox: Esc closes", await lp.locator(".doc-lightbox").count() === 0);
  check("lightbox: focus back on the image", await lp.evaluate(() => document.activeElement?.getAttribute("data-image")) === "img1");
  const outline = await lp.locator("#b-img1 .doc-image-button").evaluate((el) => getComputedStyle(el).outlineStyle);
  check("lightbox: no focus outline", outline === "none", outline);
  // A click on the backdrop closes too.
  await lp.locator("#b-img2 .doc-image-button").click();
  await lp.waitForSelector(".doc-lightbox-stage");
  const sb2 = await lp.locator(".doc-lightbox-stage").boundingBox();
  await lp.mouse.click(sb2.x + sb2.width / 2 - 400, sb2.y + 30);
  await sleep(200);
  check("lightbox: backdrop click closes", await lp.locator(".doc-lightbox").count() === 0);

  // Deep link to a reference.
  await lp.goto(`${WEB}/e/${id}#ref-2`);
  await lp.waitForSelector("#ref-2");
  await sleep(600);
  check("deep link: #ref-2 highlighted", await lp.locator("#ref-2.doc-flash").count() === 1);
  await lp.evaluate(() => window.scrollTo(0, 0));
  await sleep(300);
  await shot(lp, "doc-ko-light");

  check("csp: no violations (light)", (await cspOf(lp)).length === 0, (await cspOf(lp)).join(" | "));

  // ---- dark ---------------------------------------------------------------------------------------
  const dark = await context({ scheme: "dark" });
  const dp = dark.page;
  await dp.goto(`${WEB}/e/${id}`);
  await dp.waitForSelector("#b-code1 .hljs-keyword");
  check("code: vs2015 keyword in dark", (await dp.locator("#b-code1 .hljs-keyword").first().evaluate((el) => getComputedStyle(el).color)) === "rgb(86, 156, 214)");
  check("code: vs2015 comment in dark", (await dp.locator("#b-code1 .hljs-comment").first().evaluate((el) => getComputedStyle(el).color)) === "rgb(87, 166, 74)");
  check("code: vs2015 background", (await dp.locator("#b-code1 code.hljs").evaluate((el) => getComputedStyle(el).backgroundColor)) === "rgb(30, 30, 30)");
  check("table: named shades follow the theme", (await dp.locator("#b-tbl td[rowspan='2']").evaluate((el) => getComputedStyle(el).backgroundColor)) === "rgb(70, 61, 23)");
  await shot(dp, "doc-ko-dark");
  check("csp: no violations (dark)", (await cspOf(dp)).length === 0, (await cspOf(dp)).join(" | "));

  // ---- mobile: the grid stacks in reading order -------------------------------------------------
  const mobile = await context({ width: 390, height: 844, mobile: true });
  const mp = mobile.page;
  await mp.goto(`${WEB}/e/${id}`);
  await mp.waitForSelector('[data-block="beside2"]');
  const [mi, m1, m2] = [await box(mp, '[data-block="img1"]'), await box(mp, '[data-block="beside1"]'), await box(mp, '[data-block="beside2"]')];
  check("mobile: blocks stacked in reading order", mi && m1 && m2 && mi.y + mi.height <= m1.y + 1 && m1.y + m1.height <= m2.y + 1 && Math.abs(mi.x - m1.x) < 2,
    JSON.stringify({ mi, m1, m2 }));
  // Pinch and double-tap in the lightbox.
  await mp.locator("#b-img1 .doc-image-button").tap();
  await mp.waitForSelector(".doc-lightbox-stage");
  await mp.waitForFunction(() => document.querySelector(".doc-lightbox-img")?.complete);
  const mfit = Number(await mp.locator(".doc-lightbox-stage").getAttribute("data-fit"));
  const ms = await mp.locator(".doc-lightbox-stage").boundingBox();
  const cdp = await mobile.ctx.newCDPSession(mp);
  const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i })) });
  const cx = ms.x + ms.width / 2; const cy = ms.y + ms.height / 2;
  await touch("touchStart", [[cx - 30, cy], [cx + 30, cy]]);
  for (let k = 1; k <= 8; k++) await touch("touchMove", [[cx - 30 - k * 15, cy], [cx + 30 + k * 15, cy]]);
  await touch("touchEnd", []);
  await sleep(200);
  check("mobile lightbox: pinch zooms", Number(await mp.locator(".doc-lightbox-stage").getAttribute("data-scale")) > mfit * 1.5);
  await mp.keyboard.press("0");
  await sleep(250);
  await touch("touchStart", [[cx, cy]]); await touch("touchEnd", []);
  await sleep(80);
  await touch("touchStart", [[cx, cy]]); await touch("touchEnd", []);
  await sleep(400);
  check("mobile lightbox: double-tap zooms", Number(await mp.locator(".doc-lightbox-stage").getAttribute("data-scale")) > mfit * 1.5);
  await mp.keyboard.press("Escape");
  await shot(mp, "doc-ko-mobile");
  check("csp: no violations (mobile)", (await cspOf(mp)).length === 0, (await cspOf(mp)).join(" | "));

  // ---- the site's media player ------------------------------------------------------------------------
  const clipBytes = readFileSync(new URL("./clip.mp4", import.meta.url));
  const audioBytes = readFileSync(new URL("./clip.m4a", import.meta.url));
  const stillBytes = png(320, 180, 120);
  const [uclip, uaudio, ustill] = await Promise.all([upload("clip.mp4", clipBytes), upload("tone.m4a", audioBytes), upload("still.png", stillBytes)]);
  const playerDoc = { v: 1, refs: [], rows: [
    { id: "a", blocks: [p("vp1", { t: "영상 플레이어" })] },
    { id: "b", blocks: [{ id: "pv", type: "video", source: { file: fileRef(uclip, clipBytes, "video/mp4") }, poster: { file: fileRef(ustill, stillBytes, "image/png") }, caption: [{ t: "시험 영상" }] }] },
    { id: "c", blocks: [{ id: "pa", type: "file", file: fileRef(uaudio, audioBytes, "audio/mp4") }] },
  ] };
  const rp = await call("/api/entries", { method: "POST", body: JSON.stringify({ title: `플레이어 ${stamp}`, format: "doc", body: playerDoc, visibility: "unlisted" }) });
  check("api: player post created", rp.status === 201, rp.text);
  created.push(rp.body?.id);
  const vctx = await context();
  const vp = vctx.page;
  await vp.goto(`${WEB}/e/${rp.body.id}`);
  const player = vp.locator("#b-pv .vp");
  await player.waitFor();
  const vid = vp.locator("#b-pv .vp video");
  const prop = (name) => vid.evaluate((el, n) => el[n], name);
  // While playing the bar hides when the pointer rests: move first (as a person would), then click.
  const press = async (sel) => { await vp.locator(sel).hover(); await sleep(150); await vp.locator(sel).click(); await sleep(200); };
  check("player: no native controls", (await vid.getAttribute("controls")) === null && await vp.locator("#b-pv video[controls]").count() === 0);
  check("player: poster from the poster image", (await vid.getAttribute("poster")) === `/api/files/${ustill.id}`);
  check("player: big play button while not started", await vp.locator("#b-pv .vp-big-play").isVisible());
  await vp.locator("#b-pv .vp-big-play").click();
  const advanced = await vp.waitForFunction(() => document.querySelector("#b-pv video")?.currentTime > 0.4, null, { timeout: 15000 }).then(() => true, () => false);
  check("player: plays and time moves", advanced && !(await prop("paused")));
  check("player: big play button gone while playing", await vp.locator("#b-pv .vp-big-play").count() === 0);
  check("player: time shown", /^0:0\d \/ 0:06$/.test((await vp.locator("#b-pv .vp-time").innerText()).trim()), await vp.locator("#b-pv .vp-time").innerText());
  // Seek by clicking the bar at three quarters.
  const seekBox = await vp.locator("#b-pv .vp-seek").boundingBox();
  await vp.mouse.click(seekBox.x + seekBox.width * 0.75, seekBox.y + seekBox.height / 2);
  await sleep(300);
  const at = await prop("currentTime");
  check("player: a click on the bar seeks", at > 4 && at < 5.5, String(at));
  check("player: seek bar is a slider with spoken time", (await vp.locator("#b-pv .vp-seek").getAttribute("role")) === "slider"
    && /초/.test(await vp.locator("#b-pv .vp-seek").getAttribute("aria-valuetext")), await vp.locator("#b-pv .vp-seek").getAttribute("aria-valuetext"));
  // Mute, then the volume slider.
  await press("#b-pv .vp-mute");
  check("player: mute", await prop("muted") === true && (await vp.locator("#b-pv .vp-mute").getAttribute("aria-label")) === "음소거 해제",
    `${await prop("muted")} ${await vp.locator("#b-pv .vp-mute").getAttribute("aria-label")} ${await player.getAttribute("class")}`);
  await vp.locator("#b-pv .vp-mute").hover();
  await sleep(300);
  const volBox = await vp.locator("#b-pv .vp-volume-slider").boundingBox();
  await vp.mouse.click(volBox.x + 0.4 + (volBox.width - 0.8) * 0.3, volBox.y + volBox.height / 2);
  await sleep(200);
  const vol = await prop("volume");
  check("player: volume slider sets the volume and unmutes", vol > 0.1 && vol < 0.5 && await prop("muted") === false, String(vol));
  // Speed menu (the site's, not a select).
  await press("#b-pv .vp-speed");
  check("player: speed menu has the six speeds", (await vp.locator("#b-pv .vp-menu [role=menuitemradio]").count()) === 6 && await vp.locator("#b-pv select").count() === 0);
  await vp.locator("#b-pv .vp-menu [role=menuitemradio]", { hasText: "1.5×" }).click();
  await sleep(200);
  check("player: speed 1.5", await prop("playbackRate") === 1.5 && (await vp.locator("#b-pv .vp-speed-value").innerText()) === "1.5×"
    && await vp.locator("#b-pv .vp-menu").count() === 0, `${await prop("playbackRate")} ${await vp.locator("#b-pv .vp-speed-value").innerText()} ${await vp.locator("#b-pv .vp-menu").count()}`);
  // Keys, with focus in the player.
  await player.focus();
  const wasPaused = await prop("paused");
  await vp.keyboard.press("Space");
  await sleep(250);
  check("player: Space toggles", (await prop("paused")) !== wasPaused);
  if (!(await prop("paused"))) { await vp.keyboard.press("k"); await sleep(200); }
  await vp.keyboard.press("Home");
  await sleep(150);
  await vp.keyboard.press("ArrowRight");
  await sleep(250);
  const t1 = await prop("currentTime");
  await vp.keyboard.press("ArrowLeft");
  await sleep(250);
  const t2 = await prop("currentTime");
  check("player: → +5 s, ← −5 s", Math.abs(t1 - 5) < 0.3 && t2 < 0.3, `${t1} ${t2}`);
  const mutedBefore = await prop("muted");
  await vp.keyboard.press("m");
  await sleep(150);
  check("player: M mutes", (await prop("muted")) !== mutedBefore);
  await vp.keyboard.press("5");
  await sleep(250);
  check("player: 5 goes to half way", Math.abs((await prop("currentTime")) - 3) < 0.3);
  check("player: status announced", (await vp.locator("#b-pv .vp-live").innerText()).length > 0);
  // Controls hide while playing when the pointer rests, and come back when it moves.
  await vp.keyboard.press("Home");
  await vid.evaluate((el) => { el.playbackRate = 0.5; el.loop = true; });
  await vp.locator("#b-pv .vp-play").click();
  const stageBox = await vp.locator("#b-pv .vp-stage").boundingBox();
  await vp.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + 30);
  await vp.locator("#b-pv .vp-stage").evaluate((el) => el.closest(".vp").blur());
  await vp.evaluate(() => document.activeElement?.blur());
  await sleep(3200);
  check("player: controls hide after the pointer rests", await vp.locator("#b-pv .vp.controls-hidden").count() === 1);
  await vp.mouse.move(stageBox.x + stageBox.width / 2 + 40, stageBox.y + 50);
  await sleep(150);
  check("player: …and come back when it moves", await vp.locator("#b-pv .vp.controls-hidden").count() === 0);
  await shot(vp, "video-player-ko", false);
  if (SHOTS) await player.screenshot({ path: `${SHOTS}/video-player.png` });
  // Full screen: the whole player is asked for it.
  await vp.evaluate(() => {
    window.__fs = null;
    const original = Element.prototype.requestFullscreen;
    Element.prototype.requestFullscreen = function () { window.__fs = this.className; return original ? original.call(this).catch(() => {}) : Promise.resolve(); };
  });
  await vp.locator("#b-pv .vp-fullscreen").click();
  await sleep(300);
  check("player: full screen asked for on the player", /\bvp\b/.test((await vp.evaluate(() => window.__fs)) ?? ""), await vp.evaluate(() => window.__fs));
  await vp.evaluate(() => document.fullscreenElement && document.exitFullscreen());
  // Audio files in the file card: the same control bar, no picture.
  await vp.locator("#b-pa .doc-file-toggle").click();
  await vp.waitForSelector("#b-pa .vp.vp-audio");
  check("audio: the player's bar without a picture or native controls",
    await vp.locator("#b-pa .vp-audio audio:not([controls])").count() === 1 && await vp.locator("#b-pa .vp-audio video").count() === 0
    && await vp.locator("#b-pa .vp-audio .vp-fullscreen").count() === 0);
  await vp.locator("#b-pa .vp-play").click();
  check("audio: plays", await vp.waitForFunction(() => document.querySelector("#b-pa audio")?.currentTime > 0.3, null, { timeout: 10000 }).then(() => true, () => false));
  check("csp: no violations (player)", (await cspOf(vp)).length === 0, (await cspOf(vp)).join(" | "));

  // ---- search, list, feeds ---------------------------------------------------------------------------
  const found = await call(`/api/search?q=${encodeURIComponent("사진 옆 둘째")}`);
  check("search: finds text inside the document", found.body?.items?.some((h) => h.id === id), found.text.slice(0, 200));
  const none = await call(`/api/search?q=${encodeURIComponent("\"type\"")}`);
  check("search: never matches the JSON around it", !none.body?.items?.some((h) => h.id === id));
  // ---- thumbnails: first image by default, an explicit choice, a video poster, none -------------------
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(200)]);
  const posterBytes = png(640, 360, 200);
  const [uv, up] = await Promise.all([upload("clip.mp4", mp4), upload("poster.png", posterBytes)]);
  const img2Ref = fileRef(u2, img2Bytes, "image/png");
  const chosenDoc = { v: 1, refs: [], thumbnail: "t2",
    rows: [{ id: "a", blocks: [p("tp", { t: "썸네일을 고른 글" })] },
      { id: "b", blocks: [{ id: "t1", type: "image", file: fileRef(u1, img1Bytes, "image/png"), alt: "첫 이미지" }, { id: "t2", type: "image", file: img2Ref, alt: "고른 이미지" }] }] };
  const videoDoc = { v: 1, refs: [], thumbnail: "tv",
    rows: [{ id: "a", blocks: [p("vp", { t: "영상을 썸네일로" })] },
      { id: "b", blocks: [{ id: "ti", type: "image", file: img2Ref, alt: "이미지" }] },
      { id: "c", blocks: [{ id: "tv", type: "video", source: { file: fileRef(uv, mp4, "video/mp4") }, poster: { file: fileRef(up, posterBytes, "image/png") } }] }] };
  const plainDoc = { v: 1, refs: [], rows: [{ id: "a", blocks: [p("np", { t: "그림 없는 글" })] }] };
  const make = async (title, body) => {
    const r = await call("/api/entries", { method: "POST", body: JSON.stringify({ title, format: "doc", body, visibility: "public", tags: [TAG] }) });
    if (r.body?.id) created.push(r.body.id);
    return r;
  };
  const rc = await make(`고른 썸네일 ${stamp}`, chosenDoc);
  const rv = await make(`영상 썸네일 ${stamp}`, videoDoc);
  const rn = await make(`썸네일 없음 ${stamp}`, plainDoc);
  check("api: thumbnail posts created", rc.status === 201 && rv.status === 201 && rn.status === 201, rc.text + rv.text + rn.text);
  const badThumb = await call("/api/entries", { method: "POST", body: JSON.stringify({ title: "x", format: "doc", body: { ...plainDoc, thumbnail: "np" } }) });
  check("api: a thumbnail must be an image or a video with a poster", badThumb.status === 400 && JSON.stringify(badThumb.body?.errors?.body) === '["doc.thumbnail|thumbnail"]', badThumb.text);
  const list = await call(`/api/entries?tag=${TAG}`);
  const item = (eid) => list.body?.items?.find((s) => s.id === eid);
  const first = item(id)?.thumbnail;
  check("list: the excerpt is the prose, from its first paragraph (not the heading)",
    item(id)?.excerpt.startsWith("굵게 · 기울임") && !item(id)?.excerpt.includes("문서 렌더링"), JSON.stringify(item(id)));
  check("list: the first image by default", first && first.url.startsWith(`/api/entries/${id}/thumbnail?v=`) && first.alt === "격자 무늬" && !first.video
    && Math.max(first.width, first.height) === 800, JSON.stringify(first));
  const chosen = item(rc.body.id)?.thumbnail;
  check("list: an explicit choice overrides the first image", chosen?.alt === "고른 이미지" && chosen.height === 800 && chosen.width === 533, JSON.stringify(chosen));
  const vthumb = item(rv.body.id)?.thumbnail;
  check("list: a chosen video's poster, marked as video", vthumb?.video === true && vthumb.width === 640, JSON.stringify(vthumb));
  check("list: no images, no thumbnail", item(rn.body.id)?.thumbnail === null, JSON.stringify(item(rn.body.id)));
  const timg = await fetch(`${WEB}${first.url}`);
  check("thumbnail: served re-encoded, cached", timg.status === 200 && /^image\/(webp|jpeg)$/.test(timg.headers.get("content-type"))
    && /immutable/.test(timg.headers.get("cache-control") ?? ""), `${timg.status} ${timg.headers.get("content-type")} ${timg.headers.get("cache-control")}`);
  const og = await (await fetch(`${WEB}/e/${rc.body.id}`)).text();
  check("og: the thumbnail as og:image, large", new RegExp(`property="og:image" content="https?://[^"]+/api/entries/${rc.body.id}/thumbnail\\?v=\\d+&amp;size=large"`).test(og)
    && og.includes('name="twitter:card" content="summary_large_image"'), (og.match(/og:image[^>]*>/) ?? [""])[0]);
  const cards = await context();
  await cards.page.goto(`${WEB}/?tag=${TAG}`);
  await cards.page.waitForSelector(".entry-card.has-thumb .entry-thumb img");
  const cardOf = (eid) => cards.page.locator(".entry-card", { has: cards.page.locator(`a[href="/e/${eid}"]`) }).first();
  const thumbBox = await cardOf(rc.body.id).locator(".entry-thumb").boundingBox();
  const textBox = await cardOf(rc.body.id).locator(".entry-card-title").boundingBox();
  check("cards: the thumbnail on the right of the text", thumbBox && textBox && thumbBox.x > textBox.x && Math.round(thumbBox.width) === 160, JSON.stringify({ thumbBox, textBox }));
  check("cards: lazy, sized, with alt", (await cardOf(rc.body.id).locator(".entry-thumb img").getAttribute("loading")) === "lazy"
    && (await cardOf(rc.body.id).locator(".entry-thumb img").getAttribute("alt")) === "고른 이미지");
  check("cards: a video gets the play mark", await cardOf(rv.body.id).locator(".entry-thumb.video .entry-thumb-play").count() === 1
    && (await cardOf(rv.body.id).locator(".entry-thumb.video").getAttribute("aria-label")) === "동영상");
  check("cards: no thumbnail, full width", await cardOf(rn.body.id).locator(".entry-thumb").count() === 0
    && !(await cardOf(rn.body.id).getAttribute("class")).includes("has-thumb"));
  await shot(cards.page, "list-thumbnails-ko");
  check("csp: no violations (list)", (await cspOf(cards.page)).length === 0, (await cspOf(cards.page)).join(" | "));
  const rss = await (await fetch(`${WEB}/rss.xml?tag=${TAG}`)).text();
  check("rss: rendered HTML, absolute image URL, embed as a link", rss.includes("<h2>문서 렌더링</h2>") && rss.includes(`/api/files/${u1.id}"`)
    && /src="https?:\/\/[^"]+\/api\/files\//.test(rss) && rss.includes(`https://www.youtube.com/watch?v=${YT}`) && !rss.includes("<iframe") && !rss.includes("<script"), rss.slice(0, 400));
  check("rss: math as MathML", rss.includes("<math"));
  check("rss: media:thumbnail", rss.includes(`<media:thumbnail url="`) && rss.includes(`/api/entries/${id}/thumbnail?v=`));
  const atom = await (await fetch(`${WEB}/atom.xml?tag=${TAG}`)).text();
  check("atom: rendered HTML", atom.includes("사진 옆 둘째 문단") && atom.includes("&lt;table") || atom.includes("<table"), atom.slice(0, 300));

  // ---- protected document ----------------------------------------------------------------------------
  const secret = `비밀-${stamp}`;
  const fileBytes = Buffer.from(`protected file ${stamp}\n`.repeat(50));
  const pngBytes = png(400, 300, 30);
  const [encFile, encImg, encClip] = await Promise.all([encryptFileBytes(fileBytes), encryptFileBytes(pngBytes), encryptFileBytes(clipBytes)]);
  const [uf, ui, uc] = await Promise.all([upload("encrypted.bin", encFile.blob, true), upload("encrypted.bin", encImg.blob, true), upload("encrypted.bin", encClip.blob, true)]);
  const pclip = { id: uc.id, name: "clip.mp4", type: "video/mp4", size: clipBytes.length, sha256: sha256(clipBytes), key: encClip.key, iv: encClip.iv };
  const pfile = { id: uf.id, name: "notes.txt", type: "text/plain", size: fileBytes.length, sha256: sha256(fileBytes), key: encFile.key, iv: encFile.iv };
  const pimg = { id: ui.id, name: "p.png", type: "image/png", size: pngBytes.length, sha256: sha256(pngBytes), key: encImg.key, iv: encImg.iv };
  const pdoc = {
    v: 1, refs: [{ id: "s1", title: "비밀 출처" }],
    rows: [
      { id: "a", blocks: [p("pp", { t: "보호된 문서 본문" }, { ref: "s1" })] },
      { id: "b", blocks: [{ id: "pimg", type: "image", file: pimg, alt: "보호된 이미지" }, { id: "pcode", type: "code", language: "python", code: "x = 1  # hidden" }] },
      { id: "c", blocks: [{ id: "pfile", type: "file", file: pfile }] },
      { id: "d", blocks: [{ id: "pfile2", type: "file", file: { ...pfile, name: "tampered.txt", sha256: "0".repeat(64) } }] },
      { id: "e", blocks: [{ id: "pvid", type: "video", source: { file: pclip }, poster: { file: pimg } }] },
    ],
  };
  const protection = await sealPost(secret, { v: 1, body: JSON.stringify(pdoc), references: [], files: [], format: "doc" });
  const pres = await call("/api/entries", { method: "POST", body: JSON.stringify({ title: `보호 문서 ${stamp}`, visibility: "protected", format: "doc", protection, fileIds: [uf.id, ui.id, uc.id] }) });
  check("api: protected doc post created", pres.status === 201, pres.text);
  const pid = pres.body?.id;
  created.push(pid);
  const pe = (await call(`/api/entries/${pid}`)).body?.entry;
  check("api: protected doc has no plaintext and format doc", pe?.format === "doc" && pe.body === "" && !JSON.stringify(pe).includes("보호된 문서"));

  const prot = await context();
  const pp = prot.page;
  await pp.goto(`${WEB}/e/${pid}`);
  await pp.waitForSelector(".unlock");
  await pp.fill('.unlock input[type="password"]', secret);
  await pp.click('.unlock button[type="submit"]');
  await pp.waitForSelector(".doc #b-pp", { timeout: 30000 });
  check("protected: renders after unlock", (await pp.locator(".doc #b-pp").innerText()).includes("보호된 문서 본문"));
  check("protected: code highlighted in the browser", await pp.locator("#b-pcode .hljs-keyword, #b-pcode .hljs-comment").count() > 0);
  await pp.waitForFunction(() => document.querySelector("#b-pimg img")?.src.startsWith("blob:") && document.querySelector("#b-pimg img").complete);
  check("protected: image decrypted to a blob", (await pp.locator("#b-pimg img").evaluate((el) => el.naturalWidth)) === 400);
  check("protected: no plain download link", await pp.locator("#b-pfile a.doc-file-button").count() === 0);
  await pp.waitForFunction(() => document.querySelector("#b-pvid video")?.src.startsWith("blob:")
    && document.querySelector("#b-pvid video")?.getAttribute("poster")?.startsWith("blob:"), null, { timeout: 20000 }).catch(() => {});
  check("protected video: decrypted blob, decrypted poster, the site's player", (await pp.locator("#b-pvid video").getAttribute("poster"))?.startsWith("blob:")
    && (await pp.locator("#b-pvid video").getAttribute("controls")) === null,
    `${await pp.locator("#b-pvid video").getAttribute("src")} ${await pp.locator("#b-pvid video").getAttribute("poster")} ${await pp.locator("#b-pvid").innerHTML().then((h) => h.slice(0, 200))}`);
  await pp.locator("#b-pvid .vp-big-play").click();
  check("protected video: plays", await pp.waitForFunction(() => document.querySelector("#b-pvid video")?.currentTime > 0.4, null, { timeout: 15000 }).then(() => true, () => false));
  const [download] = await Promise.all([pp.waitForEvent("download", { timeout: 20000 }), pp.locator("#b-pfile button.doc-file-button").click()]);
  const saved = readFileSync(await download.path());
  check("protected: download decrypted and verified", download.suggestedFilename() === "notes.txt" && sha256(saved) === pfile.sha256);
  let tampered = false;
  pp.on("download", () => { tampered = true; });
  await pp.locator("#b-pfile2 button.doc-file-button").click();
  await pp.waitForSelector("#b-pfile2 .doc-file-error", { timeout: 20000 });
  await sleep(500);
  check("protected: a SHA-256 mismatch is not saved", !tampered && (await pp.locator("#b-pfile2 .doc-file-error").innerText()).length > 0,
    await pp.locator("#b-pfile2 .doc-file-error").innerText());
  await shot(pp, "doc-protected-ko");
  check("csp: no violations (protected)", (await cspOf(pp)).length === 0, (await cspOf(pp)).join(" | "));


  // ---- table of contents -------------------------------------------------------------------------
  const filler = (id, n) => Array.from({ length: n }, (_, k) => p(`${id}${k}`, { t: `${id} 문단 ${k + 1}. ` + "목차를 시험하는 긴 문단입니다. 스크롤해서 지나가는 동안 지금 읽는 제목이 목차에서 강조되어야 합니다. ".repeat(6) }));
  const tocDoc = (t) => ({ v: 1, refs: [{ id: "s1", title: "출처" }], rows: [
    ...filler("intro", 2),
    { id: "ha", type: "heading", level: 2, text: [{ t: t.a }] },
    ...filler("a", 4),
    { id: "hb", type: "heading", level: 3, text: [{ t: t.b, b: true }, { t: " " }, { t: t.b2, href: "https://example.com/" }, { ref: "s1" }] },
    ...filler("b", 4),
    { id: "hc", type: "heading", level: 4, text: [{ t: t.c }, { br: true }, { t: t.c2, code: true }] },
    ...filler("c", 4),
    { id: "hd", type: "heading", level: 2, text: [{ t: t.d }] },
    ...filler("d", 5),
    { id: "he", type: "heading", level: 3, text: [{ t: t.e }] },
    ...filler("e", 6),
  ].map((b) => ({ id: `row-${b.id}`, blocks: [b] })) });
  const KO = { a: "개요", b: "배경", b2: "설명", c: "세부", c2: "항목", d: "구현", e: "마무리" };
  const EN = { a: "Overview", b: "Background", b2: "notes", c: "Details", c2: "item", d: "Implementation", e: "Wrap-up" };
  const KO_TOC = ["개요", "배경 설명", "세부 항목", "구현", "마무리"];
  const EN_TOC = ["Overview", "Background notes", "Details item", "Implementation", "Wrap-up"];
  const tres = await call("/api/entries", { method: "POST", body: JSON.stringify({ title: `목차 ${stamp}`, format: "doc", body: tocDoc(KO), visibility: "public", tags: [TAG], lang: "ko", translateTo: ["en"] }) });
  check("toc: post created", tres.status === 201, tres.text);
  const tid = tres.body?.id;
  created.push(tid);
  const enDoc = JSON.stringify(tocDoc(EN));
  sql(`UPDATE entry_translations SET status='done', title=${quote(`Contents ${stamp}`)}, body=${quote(enDoc)}, format='doc', body_text='Overview', error=NULL
       WHERE lang='en' AND entry_id=(SELECT id FROM entries WHERE public_id=${quote(tid)})`);

  const tocTexts = (page, sel = ".side-toc .toc-list a") => page.locator(sel).allInnerTexts();
  const currentOf = (page, sel = ".side-toc") => page.locator(`${sel} a[aria-current="location"]`).allInnerTexts();
  /** Waits for a smooth scroll to end (the window stops moving). */
  const settle = async (page) => {
    let last = -1;
    for (let k = 0; k < 40; k++) {
      const y = await page.evaluate(() => window.scrollY);
      if (y === last) return;
      last = y;
      await sleep(150);
    }
  };
  const headingTop = (page, hid) => page.locator(`#h-${hid}`).evaluate((el) => el.getBoundingClientRect().top);

  const tctx = await context();
  await tctx.ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: WEB });
  const tp = tctx.page;
  const thtml = await (await tp.request.get(`${WEB}/e/${tid}`)).text();
  check("toc: heading ids and # links rendered on the server", thtml.includes('id="h-hb"') && /class="doc-h-anchor" href="#h-hb"[^>]*aria-label="제목 링크 복사"/.test(thtml),
    (thtml.match(/<h3[^>]*h-hb[\s\S]{0,300}/) ?? [""])[0]);
  await tp.goto(`${WEB}/e/${tid}`);
  await tp.waitForSelector(".side-toc .toc-list a");
  check("toc: sidebar lists the headings as plain text", (await tocTexts(tp)).join("|") === KO_TOC.join("|"), (await tocTexts(tp)).join("|"));
  check("toc: at the top of the sidebar", await tp.evaluate(() => document.querySelector(".sidebar")?.firstElementChild?.classList.contains("side-toc")));
  check("toc: title only (목차) and entries", (await tp.locator(".side-toc .side-title").innerText()).trim() === "목차");
  const depths = await tp.locator(".side-toc li").evaluateAll((els) => els.map((el) => el.dataset.depth));
  check("toc: depth from the highest level used", depths.join(",") === "0,1,2,0,1", depths.join(","));
  const pads = await tp.locator(".side-toc li a").evaluateAll((els) => els.map((el) => parseFloat(getComputedStyle(el).paddingLeft)));
  check("toc: deeper entries indent further", pads[0] < pads[1] && pads[1] < pads[2] && pads[0] === pads[3] && pads[1] === pads[4], pads.join(","));
  const iconMid = await tp.locator(".side-toc .side-title").evaluate((el) => {
    const i = el.querySelector("svg").getBoundingClientRect(), r = el.getBoundingClientRect();
    return Math.abs(i.top + i.height / 2 - (r.top + r.height / 2));
  });
  check("toc: title icon and text vertically centred", iconMid <= 1.5, String(iconMid));
  check("toc: nothing current above the first heading", (await currentOf(tp)).length === 0, (await currentOf(tp)).join(","));

  // A click: smooth scroll below the sticky bar, the hash, the highlight, the current entry.
  await tp.locator(".side-toc a", { hasText: "구현" }).click();
  await sleep(300);
  await settle(tp);
  const barBottom = await tp.locator(".sticky-post-bar").evaluate((el) => el.getBoundingClientRect().bottom);
  const hdTop = await headingTop(tp, "hd");
  check("toc click: the heading lands just below the sticky bar", hdTop >= barBottom && hdTop < barBottom + 60, `${hdTop} / bar ${barBottom}`);
  check("toc click: #h-hd in the address", tp.url().endsWith("#h-hd"), tp.url());
  check("toc click: heading highlighted and focused", await tp.locator("#h-hd.doc-flash").count() === 1 && await tp.evaluate(() => document.activeElement?.id) === "h-hd");
  check("toc click: current entry", (await currentOf(tp)).join() === "구현", (await currentOf(tp)).join());
  const tocBox = await tp.locator(".side-toc").boundingBox();
  check("toc: sticks below the bar while the post scrolls", tocBox && tocBox.y >= barBottom - 1 && tocBox.y < barBottom + 40, JSON.stringify(tocBox));
  check("toc: heading outline-free", (await tp.locator("#h-hd").evaluate((el) => getComputedStyle(el).outlineStyle)) === "none");
  await shot(tp, "toc-desktop", false);

  // Scrolling moves the current entry (scrollspy).
  for (const [hid, text] of [["hb", "배경 설명"], ["he", "마무리"], ["ha", "개요"]]) {
    await tp.evaluate((h) => { const el = document.getElementById(h); window.scrollBy(0, el.getBoundingClientRect().top - 120); }, `h-${hid}`);
    await sleep(400);
    check(`scrollspy: ${text} is current`, (await currentOf(tp)).join() === text, (await currentOf(tp)).join());
  }
  await tp.evaluate(() => window.scrollTo(0, 0));
  await sleep(400);
  check("scrollspy: back at the top, none", (await currentOf(tp)).length === 0, (await currentOf(tp)).join());

  // The heading's # link: shown on hover, copies the link, puts it in the address.
  const anchor = tp.locator("#h-hb .doc-h-anchor");
  check("heading link: hidden until hovered", (await anchor.evaluate((el) => getComputedStyle(el).opacity)) === "0");
  await tp.locator("#h-hb").scrollIntoViewIfNeeded();
  await tp.locator("#h-hb").hover();
  await sleep(250);
  check("heading link: shown on hover, labelled", (await anchor.evaluate((el) => getComputedStyle(el).opacity)) === "1" && (await anchor.getAttribute("aria-label")) === "제목 링크 복사");
  const aMid = await tp.locator("#h-hb").evaluate((h) => {
    const a = h.querySelector(".doc-h-anchor").getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(h.firstChild); const t = range.getBoundingClientRect();
    return Math.abs(a.top + a.height / 2 - (t.top + t.height / 2));
  });
  check("heading link: vertically centred on the text", aMid <= 3, String(aMid));
  await anchor.click();
  await sleep(300);
  check("heading link: copied, in the address", tp.url().endsWith("#h-hb") && (await tp.evaluate(() => navigator.clipboard.readText())) === `${WEB}/e/${tid}#h-hb`
    && await anchor.getAttribute("data-copied") === "", `${tp.url()} ${await tp.evaluate(() => navigator.clipboard.readText()).catch((e) => String(e))}`);
  check("csp: no violations (toc)", (await cspOf(tp)).length === 0, (await cspOf(tp)).join(" | "));

  // A deep link lands the same way.
  const dl = await context();
  await dl.page.goto(`${WEB}/e/${tid}#h-hc`);
  await dl.page.waitForSelector(".side-toc a[aria-current]");
  await sleep(300);
  await settle(dl.page);
  const dlBar = await dl.page.locator(".sticky-post-bar").evaluate((el) => el.getBoundingClientRect().bottom);
  const dlTop = await headingTop(dl.page, "hc");
  check("deep link #h-: lands below the bar, highlighted, current", dlTop >= dlBar && dlTop < dlBar + 60 && await dl.page.locator("#h-hc.doc-flash").count() === 1
    && (await currentOf(dl.page)).join() === "세부 항목", `${dlTop} / ${dlBar} ${(await currentOf(dl.page)).join()}`);
  await dl.ctx.close();

  // A translation: its own headings, the same anchors.
  await tp.evaluate(() => window.scrollTo(0, 0));
  await tp.locator(".lang-switch button", { hasText: "English" }).click();
  await tp.waitForFunction((t) => [...document.querySelectorAll(".side-toc .toc-list a")].map((a) => a.textContent).join("|") === t, EN_TOC.join("|"), { timeout: 5000 }).catch(() => {});
  check("toc: follows the translation shown", (await tocTexts(tp)).join("|") === EN_TOC.join("|"), (await tocTexts(tp)).join("|"));
  await tp.locator(".side-toc a", { hasText: "Implementation" }).click();
  await sleep(300);
  await settle(tp);
  check("toc: a translation's entries jump to its headings", tp.url().endsWith("#h-hd") && (await tp.locator("#h-hd").innerText()).startsWith("Implementation")
    && (await currentOf(tp)).join() === "Implementation", `${tp.url()} ${(await currentOf(tp)).join()}`);
  await tp.evaluate(() => window.scrollTo(0, 0));
  await sleep(300);
  await tp.locator(".lang-switch button").first().click();
  await tp.waitForFunction((t) => [...document.querySelectorAll(".side-toc .toc-list a")].map((a) => a.textContent).join("|") === t, KO_TOC.join("|"), { timeout: 5000 }).catch(() => {});
  check("toc: back to the original's headings", (await tocTexts(tp)).join("|") === KO_TOC.join("|"), (await tocTexts(tp)).join("|"));

  // A long one scrolls on its own and keeps the current entry in view.
  const manyDoc = { v: 1, refs: [], rows: Array.from({ length: 40 }, (_, k) => [
    { id: `mh${k}`, type: "heading", level: k % 3 === 0 ? 2 : 3, text: [{ t: `제목 ${k + 1}` }] }, ...filler(`m${k}`, 1),
  ]).flat().map((b) => ({ id: `row-${b.id}`, blocks: [b] })) };
  const many = await call("/api/entries", { method: "POST", body: JSON.stringify({ title: `긴 목차 ${stamp}`, format: "doc", body: manyDoc, visibility: "unlisted" }) });
  created.push(many.body?.id);
  await tp.setViewportSize({ width: 1280, height: 700 });
  await tp.goto(`${WEB}/e/${many.body.id}#h-mh34`);
  await tp.waitForSelector(".side-toc a[aria-current]");
  await sleep(300);
  await settle(tp);
  const longToc = await tp.evaluate(() => {
    const list = document.querySelector(".side-toc .toc-list"), cur = list.querySelector("a[aria-current]");
    const l = list.getBoundingClientRect(), c = cur.getBoundingClientRect(), nav = document.querySelector(".side-toc").getBoundingClientRect();
    return { scrolls: list.scrollHeight > list.clientHeight, top: list.scrollTop, visible: c.top >= l.top && c.bottom <= l.bottom, fits: nav.bottom <= innerHeight, cur: cur.textContent };
  });
  check("toc: a long one scrolls inside, the current entry in view", longToc.scrolls && longToc.top > 0 && longToc.visible && longToc.fits && longToc.cur === "제목 35", JSON.stringify(longToc));
  await tp.setViewportSize({ width: 1280, height: 900 });

  // One heading: no table of contents.
  await tp.goto(`${WEB}/e/${id}`);
  await tp.waitForSelector(".doc h2.doc-h");
  await tp.waitForLoadState("networkidle");
  await sleep(800);
  await tp.evaluate(() => window.scrollTo(0, 1500));
  await sleep(500);
  check("toc: none for a single heading", await tp.locator(".side-toc").count() === 0 && await tp.locator(".sticky-post-toc").count() === 0);
  await tctx.ctx.close();

  // Dark.
  const tdark = await context({ scheme: "dark" });
  await tdark.page.goto(`${WEB}/e/${tid}#h-hb`);
  await tdark.page.waitForSelector(".side-toc a[aria-current]");
  await sleep(1000);
  const curColor = await tdark.page.locator(".side-toc a[aria-current]").evaluate((el) => getComputedStyle(el).color);
  check("toc dark: the current entry in the dark accent", curColor === "rgb(224, 160, 122)", curColor);
  await shot(tdark.page, "toc-dark", false);
  check("csp: no violations (toc dark)", (await cspOf(tdark.page)).length === 0, (await cspOf(tdark.page)).join(" | "));
  await tdark.ctx.close();

  // Phones: the sticky bar's button opens a sheet from the bottom.
  for (const scheme of ["light", "dark"]) {
    const tm = await context({ width: 360, height: 740, mobile: true, scheme });
    const mpp = tm.page;
    await mpp.goto(`${WEB}/e/${tid}`);
    await mpp.waitForSelector(".doc #h-ha");
    await mpp.waitForLoadState("networkidle");
    check(`toc 360 ${scheme}: no sidebar table of contents`, !(await mpp.locator(".side-toc").isVisible().catch(() => false)));
    await mpp.evaluate(() => window.scrollBy(0, document.getElementById("h-ha").getBoundingClientRect().top - 100));
    const button = mpp.locator(".sticky-post-bar.shown .sticky-post-toc");
    await button.waitFor({ timeout: 5000 }).catch(() => {});
    check(`toc 360 ${scheme}: 목차 button in the sticky bar`, await button.isVisible() && (await button.innerText()).trim() === "목차");
    const bmid = await button.evaluate((el) => {
      const i = el.querySelector("svg").getBoundingClientRect(), t = el.querySelector("span").getBoundingClientRect();
      return Math.abs(i.top + i.height / 2 - (t.top + t.height / 2));
    });
    check(`toc 360 ${scheme}: button icon and text centred`, bmid <= 1.5, String(bmid));
    const barBox = await mpp.locator(".sticky-post-bar-inner").boundingBox();
    const overflow = await mpp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    check(`toc 360 ${scheme}: the bar fits`, barBox.width <= 360 && !overflow, JSON.stringify(barBox));
    await sleep(500);
    await button.tap();
    const sheet = mpp.locator("dialog.toc-sheet[open]");
    await sheet.waitFor();
    await sleep(300);
    const card = await mpp.locator(".toc-sheet-card").boundingBox();
    check(`toc 360 ${scheme}: a sheet at the bottom, full width`, card && Math.abs(card.y + card.height - 740) < 2 && Math.abs(card.width - 360) < 2, JSON.stringify(card));
    check(`toc 360 ${scheme}: the current entry marked and focused`, (await currentOf(mpp, ".toc-sheet")).join() === "개요"
      && await mpp.evaluate(() => document.activeElement?.getAttribute("aria-current")) === "location", (await currentOf(mpp, ".toc-sheet")).join());
    if (scheme === "light") {
      await shot(mpp, "toc-mobile-sheet", false);
      await mpp.keyboard.press("Tab");
      await mpp.keyboard.press("Tab"); await mpp.keyboard.press("Tab"); await mpp.keyboard.press("Tab"); await mpp.keyboard.press("Tab"); await mpp.keyboard.press("Tab");
      check("toc 360: focus stays in the sheet", await mpp.evaluate(() => !!document.activeElement?.closest("dialog.toc-sheet")));
      await mpp.keyboard.press("Escape");
      await sleep(250);
      check("toc 360: Esc closes, focus back on the button", await sheet.count() === 0 && await mpp.evaluate(() => document.activeElement?.classList.contains("sticky-post-toc")));
      await button.tap();
      await sheet.waitFor();
      await mpp.mouse.click(180, 40);
      await sleep(250);
      check("toc 360: a tap outside closes", await sheet.count() === 0);
      await button.tap();
      await sheet.waitFor();
      await mpp.locator(".toc-sheet a", { hasText: "마무리" }).tap();
      await sleep(300);
      await settle(mpp);
      const mbar = await mpp.locator(".sticky-post-bar").evaluate((el) => el.getBoundingClientRect().bottom);
      const mtop = await headingTop(mpp, "he");
      check("toc 360: picking closes and goes there", await sheet.count() === 0 && mpp.url().endsWith("#h-he") && mtop >= mbar && mtop < mbar + 60
        && await mpp.locator("#h-he.doc-flash").count() === 1, `${mtop} / ${mbar} ${mpp.url()}`);
      await button.tap();
      await sheet.waitFor();
      check("toc 360: reopened, the new place is current", (await currentOf(mpp, ".toc-sheet")).join() === "마무리", (await currentOf(mpp, ".toc-sheet")).join());
      await mpp.keyboard.press("Escape");
    } else {
      await shot(mpp, "toc-mobile-sheet-dark", false);
    }
    check(`csp: no violations (toc 360 ${scheme})`, (await cspOf(mpp)).length === 0, (await cspOf(mpp)).join(" | "));
    await tm.ctx.close();
  }

  // Tablets: a dropdown under the bar, at its right end.
  const tt = await context({ width: 820, height: 1000 });
  await tt.page.goto(`${WEB}/e/${tid}#h-hb`);
  const tbtn = tt.page.locator(".sticky-post-bar.shown .sticky-post-toc");
  await tbtn.waitFor({ timeout: 8000 }).catch(() => {});
  await sleep(800);
  await tbtn.click();
  await tt.page.waitForSelector("dialog.toc-sheet[open]");
  await sleep(250);
  const dd = await tt.page.locator(".toc-sheet-card").boundingBox();
  const ttBar = await tt.page.locator(".sticky-post-bar").evaluate((el) => el.getBoundingClientRect().bottom);
  check("toc 820: a dropdown under the bar on the right", dd && dd.y >= ttBar && dd.y < ttBar + 20 && dd.x + dd.width > 760 && dd.width < 420, JSON.stringify(dd));
  check("toc 820: current entry", (await currentOf(tt.page, ".toc-sheet")).join() === "배경 설명", (await currentOf(tt.page, ".toc-sheet")).join());
  await shot(tt.page, "toc-tablet-dropdown", false);
  await tt.page.mouse.click(60, 600);
  await sleep(250);
  check("toc 820: a click outside closes", await tt.page.locator("dialog.toc-sheet").count() === 0);
  await tt.ctx.close();

  // A protected post: nothing about its headings until it is open.
  const tsecret = `목차-${stamp}`;
  const tprot = await sealPost(tsecret, { v: 1, body: JSON.stringify(tocDoc(KO)), references: [], files: [], format: "doc" });
  const tpres = await call("/api/entries", { method: "POST", body: JSON.stringify({ title: `보호 목차 ${stamp}`, visibility: "protected", format: "doc", protection: tprot }) });
  check("toc: protected post created", tpres.status === 201, tpres.text);
  created.push(tpres.body?.id);
  const lockedHtml = await (await fetch(`${WEB}/e/${tpres.body.id}`)).text();
  check("toc protected: nothing in the page before it opens", !lockedHtml.includes("h-hb") && !lockedHtml.includes("toc-list") && !lockedHtml.includes("마무리"));
  const tpc = await context();
  await tpc.page.goto(`${WEB}/e/${tpres.body.id}`);
  await tpc.page.waitForSelector(".unlock");
  await sleep(800);
  check("toc protected: no table of contents while locked", await tpc.page.locator(".side-toc, .sticky-post-toc, .toc-list").count() === 0);
  await tpc.page.fill('.unlock input[type="password"]', tsecret);
  await tpc.page.click('.unlock button[type="submit"]');
  await tpc.page.waitForSelector(".side-toc .toc-list a", { timeout: 30000 });
  check("toc protected: appears once open", (await tocTexts(tpc.page)).join("|") === KO_TOC.join("|"), (await tocTexts(tpc.page)).join("|"));
  await tpc.page.locator(".side-toc a", { hasText: "세부 항목" }).click();
  await sleep(300);
  await settle(tpc.page);
  check("toc protected: jumps", tpc.page.url().endsWith("#h-hc") && (await currentOf(tpc.page)).join() === "세부 항목", `${tpc.page.url()} ${(await currentOf(tpc.page)).join()}`);
  check("csp: no violations (toc protected)", (await cspOf(tpc.page)).length === 0, (await cspOf(tpc.page)).join(" | "));
  await tpc.ctx.close();

  const errs = consoleErrors.filter((e) => !/status of 40[134]/.test(e));
  check("no console errors", errs.length === 0, errs.slice(0, 5).join(" | "));
} finally {
  for (const id of created.filter(Boolean)) await call(`/api/entries/${id}`, { method: "DELETE" });
  if (cspBefore) await call("/api/admin/settings/csp", { method: "PUT", body: JSON.stringify({ mode: cspBefore.mode, sources: cspBefore.sources }) });
  await browser.close();
}

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
