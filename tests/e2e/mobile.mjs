// Phone layout of every screen: at 360, 390 and 430 px wide (plus landscape 844×390 and a 768 tablet)
// each page is loaded and measured — no horizontal scrolling of the page, no interactive element
// pushed off the screen, every touch target at least 40×40 px (measured by where a tap lands, so a
// hit area grown past the visible box counts), controls on one line the same height, body text at
// least 15 px — and menus, dropdowns, dialogs, the lightbox and the editor's popovers are opened and
// must stay 12 px inside the screen. Light and dark, ko with en/ja at the narrowest width.
// Posts, comments and a category are made through the API and removed at the end.
// Usage: node mobile.mjs [screenshot dir]        env: ONLY=<regex of page names>, REPORT=1 (list everything)
import { createHash, webcrypto } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2];
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const REPORT = !!process.env.REPORT;
const QUICK = !!process.env.QUICK;
const DUMP = process.env.DUMP;
const SIZE = process.env.SIZE ? new RegExp(process.env.SIZE) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let fails = 0;
let passes = 0;
const check = (name, cond, extra = "") => {
  if (cond) passes++;
  if (!cond || REPORT) console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? `  [${extra}]` : ""}`);
  if (!cond) fails++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const b64 = (buf) => Buffer.from(buf).toString("base64");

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
  const res = await fetch(`${WEB}/api/files${encrypted ? "?encrypted=true" : ""}`, { method: "POST", headers: { "X-Bytelog-Request": "1", cookie }, body: form });
  if (!res.ok) throw new Error(`upload ${name}: ${res.status} ${await res.text()}`);
  return res.json();
}

// ---- test files ----------------------------------------------------------------------------------

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function png(w, h, hue) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      raw[i] = (x * 255 / w + hue) & 255; raw[i + 1] = (y * 255 / h) & 255; raw[i + 2] = ((x >> 5) + (y >> 5)) % 2 ? 220 : 60;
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
const fileRef = (up, bytes, type) => ({ id: up.id, name: up.name, type, size: bytes.length, sha256: sha256(bytes) });

const enc = new TextEncoder();
async function sealPost(password, payload) {
  const subtle = webcrypto.subtle;
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const iterations = 600_000;
  const material = await subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, 256));
  const key = await subtle.importKey("raw", bits, "AES-GCM", false, ["encrypt"]);
  const mac = await subtle.importKey("raw", bits, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode("bytelog:entry:v1") }, key, enc.encode(JSON.stringify(payload)));
  return { iterations, salt: b64(salt), iv: b64(iv), ciphertext: b64(ct), accessToken: b64(await subtle.sign("HMAC", mac, enc.encode("bytelog:access:v1"))) };
}

// ---- fixtures ------------------------------------------------------------------------------------

const stamp = Date.now().toString(36);
const TAG = `mobile-${stamp}`;
const p = (id, ...runs) => ({ id, type: "paragraph", text: runs });
const LONG = "모바일 화면에서 본문이 어떻게 흐르는지 보려고 쓴 긴 문단입니다. 줄 길이와 줄 간격, 그리고 양쪽 여백이 다른 블록과 똑같이 맞아야 합니다. ";
const created = [];
const createdCats = [];
const fixtures = {};

async function makeFixtures() {
  const img1 = png(1200, 800, 0), img2 = png(600, 900, 90), still = png(640, 360, 40);
  const zipBytes = zip([["src/", ""], ["src/very/deeply/nested/folder/with-a-rather-long-file-name.component.tsx", "export {}\n"],
    ["src/main.cs", "class A {}\n"], ["README.md", "# Demo\n"]]);
  const clip = readFileSync(new URL("./clip.mp4", import.meta.url));
  const [u1, u2, uz, uc, us] = await Promise.all([upload("grid.png", img1), upload("tall.png", img2), upload("demo-archive-with-a-long-name.zip", zipBytes),
    upload("clip.mp4", clip), upload("still.png", still)]);
  const r1 = fileRef(u1, img1, "image/png"), r2 = fileRef(u2, img2, "image/png"), rz = fileRef(uz, zipBytes, "application/zip");
  const rc = fileRef(uc, clip, "video/mp4"), rs = fileRef(us, still, "image/png");

  const cat = await call("/api/categories", { method: "POST", body: JSON.stringify({ name: `모바일 분류 ${stamp}`, slug: `mobile-${stamp}` }) });
  if (cat.status !== 201) throw new Error(`category: ${cat.status} ${cat.text}`);
  createdCats.push(cat.body.slug);
  fixtures.category = cat.body.slug;

  const doc = {
    v: 1,
    rows: [
      { id: "r1", blocks: [{ id: "h1", type: "heading", level: 2, text: [{ t: "모바일 문서 렌더링 점검용 제목이 조금 깁니다" }] }] },
      { id: "r2", blocks: [p("p1", { t: LONG + LONG }, { t: "외부 링크", href: "https://example.com/docs" }, { ref: "x1" }, { t: " 그리고 " }, { t: "npm run build", code: true })] },
      { id: "r3", spans: [2, 1], widths: [0.55, 0.45], blocks: [
        { id: "img1", type: "image", file: r1, alt: "격자", width: 1200, height: 800, caption: [{ t: "격자 무늬 사진 캡션" }],
          exif: { make: "Canon", model: "Canon EOS R5", lens: "RF 50mm F1.2 L USM", focalLength: 50, fNumber: 2.8, exposureTime: 0.004, iso: 200, takenAt: "2026-05-01T09:30:00" } },
        p("b1", { t: "사진 옆 첫째 문단." })] },
      { id: "r3b", blocks: [p("b2", { t: "사진 옆 둘째 문단." })] },
      { id: "r4", blocks: [p("c1", { t: "세 칸 중 첫째" }), p("c2", { t: "세 칸 중 둘째" }), { id: "q1", type: "quote", text: [{ t: "세 칸 중 셋째 인용" }] }] },
      { id: "r5", blocks: [{ id: "tbl", type: "table", headerRows: 1, caption: [{ t: "넓은 표의 캡션은 위에 가운데로" }], style: { striped: true },
        cells: [
          ["품목", "가격", "수량", "합계", "원산지", "비고"].map((t) => ({ text: [{ t }] })),
          ["녹차", "3000", "2", "6000", "보성", "따뜻하게 마시는 것을 권합니다"].map((t) => ({ text: [{ t }] })),
          ["커피", "4500", "1", "4500", "에티오피아", "-"].map((t) => ({ text: [{ t }] })),
        ] }] },
      { id: "r6", blocks: [{ id: "code1", type: "code", language: "csharp", filename: "Program.cs", caption: [{ t: "아주 긴 줄이 있는 코드" }], lines: { start: 98, end: 104 },
        code: "public static class Program\n{\n    // a very long comment line that certainly does not fit on a phone screen without scrolling sideways\n    public static void Main() => System.Console.WriteLine(\"hello world\");\n    private static int Add(int a, int b) => a + b;\n    // end\n}" }] },
      { id: "r7", blocks: [{ id: "eq1", type: "math", tex: "f(x) = \\sum_{n=0}^{\\infty} \\frac{f^{(n)}(a)}{n!} (x-a)^n + \\int_0^1 x^2\\,dx + \\frac{1}{3}", numbered: true }] },
      { id: "r8", blocks: [{ id: "lnk", type: "link", url: "https://example.org/a/very/long/path/that-goes-on-and-on?with=query&and=more", title: "예시 기사 제목이 길어서 두 줄로 넘어가는 경우", description: "링크 카드 설명이 길게 이어집니다. 모바일에서는 이 설명이 몇 줄로 잘리는지 봅니다.", siteName: "Example" }] },
      { id: "r9", blocks: [{ id: "zip", type: "file", file: rz, archive: {
        format: "zip", totalEntries: 4, totalSize: 30,
        entries: [{ path: "src", size: 0, dir: true }, { path: "src/very/deeply/nested/folder/with-a-rather-long-file-name.component.tsx", size: 10 },
          { path: "src/main.cs", size: 11 }, { path: "README.md", size: 7 }] } }] },
      { id: "r10", blocks: [{ id: "vid", type: "video", source: { file: rc }, poster: { file: rs }, caption: [{ t: "올린 영상" }] }] },
      { id: "r11", blocks: [{ id: "img2", type: "image", file: r2, alt: "세로", width: 600, height: 900 }, p("after", { t: "마지막 문단." })] },
    ],
    refs: [{ id: "x1", title: "첫째 출처의 제목이 꽤 깁니다", url: "https://example.net/a/really/long/url/for/the/reference/list" }],
  };
  const make = async (body) => {
    const r = await call("/api/entries", { method: "POST", body: JSON.stringify(body) });
    if (r.status !== 201) throw new Error(`entry: ${r.status} ${r.text}`);
    created.push(r.body.id);
    return r.body.id;
  };
  fixtures.doc = await make({ title: `모바일 점검 문서 — 제목이 길면 두 줄로 넘어갑니다 ${stamp}`, format: "doc", body: doc, visibility: "public", tags: [TAG, "모바일", "레이아웃"], category: fixtures.category });
  // Edited once, so the history page has two revisions.
  const fetched = (await call(`/api/entries/${fixtures.doc}`)).body.entry;
  const doc2 = { ...doc, rows: [...doc.rows, { id: "r12", blocks: [p("p9", { t: "고친 뒤 덧붙인 문단." })] }] };
  await call(`/api/entries/${fixtures.doc}`, { method: "PUT", body: JSON.stringify({ title: fetched.title, format: "doc", body: doc2, visibility: "public", tags: [TAG, "모바일", "레이아웃"], category: fixtures.category }) });
  fixtures.photo = await make({ title: `사진 한 장 ${stamp}`, format: "doc", visibility: "public", tags: [TAG],
    body: { v: 1, refs: [], rows: [{ id: "a", blocks: [{ id: "ph", type: "image", file: r1, alt: "사진", width: 1200, height: 800 }] }] } });
  fixtures.video = await make({ title: `영상 하나 ${stamp}`, format: "doc", visibility: "public", tags: [TAG],
    body: { v: 1, refs: [], rows: [{ id: "a", blocks: [{ id: "v", type: "video", source: { file: rc }, poster: { file: rs } }] }] } });
  const pdoc = { v: 1, refs: [], rows: [{ id: "a", blocks: [p("pp", { t: "보호된 본문" })] }] };
  fixtures.secret = `비밀-${stamp}`;
  fixtures.protected = await make({ title: `보호된 글 ${stamp}`, visibility: "protected", format: "doc",
    protection: await sealPost(fixtures.secret, { v: 1, body: JSON.stringify(pdoc), references: [], files: [], format: "doc" }), tags: [TAG] });
  // A Japanese post: its own typefaces and line breaking.
  const JA = "京都の哲学の道を、雨の日にゆっくり歩いた。石畳は濡れて光り、疏水の音だけが聞こえる。観光客の少ない朝は、考えごとをするのにちょうどいい。";
  fixtures.ja = await make({ title: `雨の日の哲学の道 ${stamp}`, format: "doc", visibility: "public", lang: "ja", tags: [TAG],
    body: { v: 1, refs: [], rows: [{ id: "a", blocks: [p("jp", { t: JA + JA })] }] } });
  // Comments: a thread three deep.
  let parent = fixtures.doc;
  for (const [i, text] of ["첫 댓글입니다. " + LONG, "답글입니다.", "답글의 답글입니다. " + LONG].entries()) {
    parent = await make({ parentId: parent, body: text, visibility: "public", ...(i === 0 ? { title: "댓글 제목" } : {}) });
  }
  const logins = (await call("/api/me/logins?page=1&pageSize=5")).body;
  fixtures.login = logins?.items?.[0]?.id;
}

// ---- measuring (runs in the page) --------------------------------------------------------------

/**
 * Touch targets that may be smaller than 40×40, and why:
 * - links inside running text (WCAG 2.5.8 "inline" exception: the line height sets their size);
 * - the editor's own text (contenteditable) and its node views, measured by the editor test;
 * - the video player's progress bar: a full-width slider, 40 px tall hit area but a thin track;
 * - KaTeX output (not interactive).
 */
const EXEMPT = [
  ".ProseMirror *", ".katex *",
];
/**
 * Targets allowed below 40px, with the size they must still reach:
 * - links in a post's meta line (category, author, permalink): 40px wide, but when the line wraps
 *   the two rows sit 10px apart and share the space between them; the title is the card's target.
 */
const SMALLER = [
  { sel: ".meta a", min: 30 },
];

function audit({ exempt, smaller }) {
  const vw = document.documentElement.clientWidth;
  const out = { overflow: document.documentElement.scrollWidth - innerWidth, wide: [], offscreen: [], small: [], text: [], heights: [] };
  const name = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3) : [];
    if (cls.length) s += `.${cls.join(".")}`;
    const label = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || "").trim().replace(/\s+/g, " ").slice(0, 24);
    const parent = el.parentElement?.closest("[class]");
    const pc = parent && typeof parent.className === "string" ? parent.className.trim().split(/\s+/)[0] : "";
    return `${pc ? `${pc} > ` : ""}${s}${label ? ` "${label}"` : ""}`;
  };
  const visible = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getClientRects().length > 0;
  /** The nearest ancestor that clips or scrolls sideways (a table wrapper, a tab row), or null. */
  const clipper = (el) => {
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX !== "visible" || s.contain.includes("paint")) return a;
      if (s.position === "fixed") return null;
    }
    return null;
  };
  const isExempt = (el) => exempt.some((sel) => el.matches(sel));

  // 1. Anything that sticks out past the right or left edge without a scrolling box around it.
  for (const el of document.body.querySelectorAll("*")) {
    if (!visible(el) || el.closest("svg") && el.tagName !== "svg") continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if ((r.right > vw + 0.5 || r.left < -0.5) && !clipper(el)) {
      const pr = el.parentElement.getBoundingClientRect();
      if (pr.right > vw + 0.5 || pr.left < -0.5) { if (!clipper(el.parentElement) && el.parentElement !== document.body) continue; }
      out.wide.push(`${name(el)} [${Math.round(r.left)}…${Math.round(r.right)}]`);
    }
  }

  // 2. Interactive elements: on screen, and big enough to tap.
  const sel = "a[href], button, input:not([type=hidden]), textarea, summary, [role=button], [role=tab], [role=menuitem], [role=option], [role=slider], [role=switch], label:has(> input[type=checkbox], > input[type=radio])";
  // With a modal open, only the modal can be tapped.
  const modal = [...document.querySelectorAll("dialog[open]")].find((d) => d.matches(":modal")) ?? document.querySelector(".doc-lightbox");
  const targets = [...document.querySelectorAll(sel)].filter((el) => visible(el) && !isExempt(el) && (!modal || modal.contains(el))
    && !el.closest("[inert], [aria-hidden=true]")
    // A checkbox or radio inside its label: the label is the target.
    && !(el.matches("input[type=checkbox], input[type=radio]") && el.closest("label")));
  const sx = scrollX, sy = scrollY;
  const scrollers = new Map();
  for (const el of targets) {
    const r = el.getBoundingClientRect();
    const box = clipper(el);
    if (!box && (r.right > vw + 0.5 || r.left < -0.5)) out.offscreen.push(`${name(el)} [${Math.round(r.left)}…${Math.round(r.right)}]`);
    const need = smaller.find((x) => el.matches(x.sel))?.min ?? 40;
    if (r.width >= need - 0.5 && r.height >= need - 0.5) continue;
    // Inline links in a paragraph take the line's height.
    const cs = getComputedStyle(el);
    if (el.tagName === "A" && cs.display === "inline") {
      const block = el.parentElement.closest("p, li, dd, td, blockquote, figcaption, .citation, .plain, .body-text, .hint, .muted, small, span, div");
      const text = (block?.textContent ?? "").replace(/\s+/g, "");
      if (text.length > el.textContent.replace(/\s+/g, "").length + 1) continue;
    }
    // Where a tap lands: 19.5 px out from the centre in each direction must still hit it.
    for (const s of [box, box && clipper(box)].filter(Boolean)) if (!scrollers.has(s)) scrollers.set(s, [s.scrollLeft, s.scrollTop]);
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const q = el.getBoundingClientRect();
    const cx = q.left + q.width / 2, cy = q.top + q.height / 2;
    const forEl = el.matches("label") ? el.control : null;
    const hits = (x, y) => {
      const at = document.elementFromPoint(x, y);
      return !!at && (at === el || el.contains(at) || at === forEl || (at.tagName === "LABEL" && at.control === el));
    };
    const h = need / 2 - 0.5;
    const reachW = q.width >= need - 0.5 || (hits(cx - h, cy) && hits(cx + h, cy));
    const reachH = q.height >= need - 0.5 || (hits(cx, cy - h) && hits(cx, cy + h));
    if (reachW && reachH) continue;
    if (!hits(cx, cy)) {
      // Under the sticky bar or another fixed layer after scrolling to it: not this page's layout.
      let at = document.elementFromPoint(cx, cy);
      while (at && !["fixed", "sticky"].includes(getComputedStyle(at).position)) at = at.parentElement;
      if (at && !at.contains(el)) continue;
    }
    out.small.push(`${name(el)} ${Math.round(q.width)}×${Math.round(q.height)}`);
  }
  for (const [s, [l, t]] of scrollers) { s.scrollLeft = l; s.scrollTop = t; }
  scrollTo({ left: sx, top: sy, behavior: "instant" });

  // 3. Running text at least 15 px.
  const prose = ".body-text, .excerpt, .profile-bio, .doc p.doc-p, .doc li, .doc blockquote, .plain";
  const seen = new Set();
  for (const el of document.querySelectorAll(prose)) {
    if (!visible(el) || el.closest("figcaption, .doc-file, .meta, pre, code, .katex, .admin-table")) continue;
    const fs = parseFloat(getComputedStyle(el).fontSize);
    const key = `${el.className}:${fs}`;
    if (fs < 14.95 && !seen.has(key)) { seen.add(key); out.text.push(`${name(el)} ${fs.toFixed(1)}px`); }
  }

  // 4. Controls side by side on one line are the same height.
  const ctrl = (el) => el.matches("button:not(.link-button):not(.icon-button), input:not([type=checkbox]):not([type=radio]):not([type=hidden]), .select, .sns-button");
  for (const row of document.querySelectorAll("*")) {
    const s = getComputedStyle(row);
    if (!(s.display.includes("flex")) || s.flexDirection.startsWith("column") || !visible(row)) continue;
    // Side by side in the flow; a button laid over a field (a password's eye) is not beside it.
    const kids = [...row.children].filter((k) => visible(k) && ctrl(k) && !["absolute", "fixed"].includes(getComputedStyle(k).position));
    if (kids.length < 2) continue;
    const lines = [];
    for (const k of kids) {
      const r = k.getBoundingClientRect();
      const line = lines.find((l) => r.top < l.bottom - 2 && r.bottom > l.top + 2);
      if (line) { line.items.push([k, r]); line.top = Math.min(line.top, r.top); line.bottom = Math.max(line.bottom, r.bottom); }
      else lines.push({ top: r.top, bottom: r.bottom, items: [[k, r]] });
    }
    for (const l of lines) {
      if (l.items.length < 2) continue;
      const hs = l.items.map(([, r]) => r.height);
      const cs = l.items.map(([, r]) => r.top + r.height / 2);
      if (Math.max(...hs) - Math.min(...hs) > 1.5 || Math.max(...cs) - Math.min(...cs) > 1.5)
        out.heights.push(`${name(row)}: ${l.items.map(([k, r]) => `${k.tagName.toLowerCase()}${k.className ? `.${String(k.className).split(" ")[0]}` : ""}=${Math.round(r.height)}`).join(" ")}`);
    }
  }
  return out;
}

/** A floating thing (menu, list, dialog, popover) fits with at least 12 px to spare on both sides. */
function inside(selector) {
  const vw = document.documentElement.clientWidth, vh = innerHeight;
  return [...document.querySelectorAll(selector)].filter((el) => el.checkVisibility()).map((el) => {
    const r = el.getBoundingClientRect();
    return { sel: selector, left: Math.round(r.left), right: Math.round(vw - r.right), top: Math.round(r.top), bottom: Math.round(vh - r.bottom), w: Math.round(r.width) };
  });
}
const fits = (boxes, margin = 12) => boxes.length > 0 && boxes.every((b) => b.left >= margin - 0.5 && b.right >= margin - 0.5);

// ---- the run -------------------------------------------------------------------------------------

const browser = await chromium.launch({ channel: process.env.BYTELOG_BROWSER ?? "chrome", headless: true });
const consoleErrors = [];
const nativeDialogs = [];
const [cookieName, cookieValue] = cookie.split(/=(.*)/s);
async function context({ width, height, scheme = "light", lang = "ko", signedIn = true }) {
  const ctx = await browser.newContext({
    locale: "ko-KR", viewport: { width, height }, colorScheme: scheme, isMobile: width < 1000, hasTouch: width < 1000, deviceScaleFactor: 2,
  });
  const cookies = [{ name: "bytelog-lang", value: lang, domain: "localhost", path: "/", sameSite: "Lax" }];
  if (signedIn) cookies.push({ name: cookieName, value: cookieValue, domain: "localhost", path: "/", httpOnly: true, sameSite: "Strict" });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && !/status of 40[134]/.test(m.text())
    // A made-up confirmation token is refused on purpose.
    && !(/status of 400/.test(m.text()) && page.url().includes("/verify-email")) && consoleErrors.push(`${m.text()} @ ${page.url()}`));
  page.on("pageerror", (e) => consoleErrors.push(`${e} @ ${page.url()}`));
  page.on("dialog", (d) => { nativeDialogs.push(d.message()); void d.dismiss(); });
  return { ctx, page };
}
async function settle(page) {
  await page.waitForLoadState("load").catch(() => {});
  await page.evaluate(() => document.fonts.ready).catch(() => {});
  await page.waitForFunction(() => !document.querySelector("main .loading, .admin-layout .loading"), null, { timeout: 15000 }).catch(() => {});
  await sleep(250);
}
const shotName = (tag, n) => `${tag}-${n.replace(/[^a-z0-9-]+/gi, "_")}`;
async function shot(page, tag, n, full = true) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${shotName(tag, n)}.png`, fullPage: full, caret: "initial", animations: "disabled" });
}

/** Measures the page as it is and records the results under `label`. */
async function measure(page, label) {
  const r = await page.evaluate(audit, { exempt: EXEMPT, smaller: SMALLER });
  if (DUMP) appendFileSync(DUMP, `${JSON.stringify({ label, ...r })}\n`);
  check(`${label}: no sideways scrolling`, r.overflow <= 0 && r.wide.length === 0, `${r.overflow}px ${r.wide.slice(0, 6).join(" | ")}`);
  check(`${label}: interactive elements on screen`, r.offscreen.length === 0, r.offscreen.slice(0, 6).join(" | "));
  check(`${label}: touch targets ≥ 40px`, r.small.length === 0, `${r.small.length}: ${r.small.slice(0, 8).join(" | ")}`);
  check(`${label}: running text ≥ 15px`, r.text.length === 0, r.text.slice(0, 4).join(" | "));
  check(`${label}: controls on a line share a height`, r.heights.length === 0, r.heights.slice(0, 4).join(" | "));
  return r;
}

function pages() {
  const f = fixtures;
  return [
    { n: "home", path: "/" },
    { n: "category", path: `/category/${encodeURIComponent(f.category)}` },
    { n: "tag", path: `/?tag=${encodeURIComponent(TAG)}` },
    { n: "search", path: `/search?q=${encodeURIComponent("모바일")}` },
    { n: "profile", path: `/u/${USER}` },
    { n: "doc", path: `/e/${f.doc}`, wait: ".doc .doc-group" },
    { n: "photo", path: `/e/${f.photo}` },
    { n: "ja", path: `/e/${f.ja}`, wait: ".doc" },
    { n: "video", path: `/e/${f.video}` },
    { n: "protected", path: `/e/${f.protected}`, wait: ".unlock" },
    { n: "history", path: `/e/${f.doc}/history` },
    { n: "write", path: "/write", wait: ".ed-content" },
    { n: "edit", path: `/e/${f.doc}/edit`, wait: ".ed-content" },
    { n: "me", path: "/me" },
    { n: "me-profile", path: "/me/profile" },
    { n: "me-security", path: "/me/security" },
    { n: "me-sessions", path: "/me/sessions" },
    { n: "me-logins", path: "/me/logins" },
    ...(f.login ? [{ n: "me-login", path: `/me/logins/${f.login}` }] : []),
    { n: "admin", path: "/admin" },
    { n: "admin-posts", path: "/admin/posts" },
    { n: "admin-comments", path: "/admin/comments" },
    { n: "admin-categories", path: "/admin/categories" },
    { n: "admin-tags", path: "/admin/tags" },
    { n: "admin-users", path: "/admin/users" },
    { n: "admin-user", path: `/admin/users/${USER}` },
    { n: "admin-user-sessions", path: `/admin/users/${USER}/sessions` },
    { n: "admin-user-logins", path: `/admin/users/${USER}/logins` },
    ...(f.login ? [{ n: "admin-user-login", path: `/admin/users/${USER}/logins/${f.login}` }] : []),
    { n: "admin-visits", path: "/admin/visits" },
    { n: "admin-site", path: "/admin/site" },
    { n: "admin-settings", path: "/admin/settings" },
    { n: "admin-mail", path: "/admin/mail" },
    { n: "admin-llm", path: "/admin/llm" },
    { n: "admin-csp", path: "/admin/csp" },
    { n: "admin-csp-sources", path: "/admin/csp/sources" },
    { n: "admin-csp-reports", path: "/admin/csp/reports" },
    { n: "guest-home", path: "/", guest: true },
    { n: "login", path: "/login", guest: true },
    { n: "register", path: "/register", guest: true },
    { n: "verify-email", path: "/verify-email?token=x", guest: true },
  ].filter((x) => !ONLY || ONLY.test(x.n));
}

async function visit(page, pg) {
  // The dev server recompiles while other work goes on: a failed load is tried once more.
  for (let i = 0; ; i++) {
    const res = await page.goto(`${WEB}${pg.path}`, { waitUntil: "domcontentloaded" }).catch((e) => e);
    // Next's error page (the API restarting under the dev server) has no site header.
    const bad = res instanceof Error || res?.status() >= 500 || !(await page.locator(".site-header").count().catch(() => 0));
    if (!bad || i >= 5) { if (res instanceof Error) throw res; break; }
    await sleep(5000);
  }
  if (pg.wait) await page.waitForSelector(pg.wait, { timeout: 30000 }).catch(() => {});
  await settle(page);
}

/** Every page at one size. */
async function sweep({ width, height, scheme = "light", lang = "ko", tag, screenshots = true, list = pages() }) {
  if (SIZE && !SIZE.test(tag)) return;
  const owner = await context({ width, height, scheme, lang });
  const guest = await context({ width, height, scheme, lang, signedIn: false });
  try {
    for (const pg of list) {
      const { page } = pg.guest ? guest : owner;
      const label = `${tag} ${pg.n}`;
      await visit(page, pg);
      await measure(page, label);
      if (screenshots) await shot(page, tag, pg.n);
    }
  } finally {
    await owner.ctx.close();
    await guest.ctx.close();
  }
}

/** Menus, dialogs and popovers, opened one by one. */
async function interactions({ width, height, scheme = "light", lang = "ko", tag }) {
  if (SIZE && !SIZE.test(tag)) return;
  const { ctx, page } = await context({ width, height, scheme, lang });
  const want = (n) => !ONLY || ONLY.test(n);
  try {
    if (want("home")) {
      await visit(page, { path: "/" });
      await page.click(".profile-menu .nav-me");
      await page.waitForSelector(".profile-menu-list");
      const pm = await page.evaluate(inside, ".profile-menu-list");
      check(`${tag} profile menu inside the screen`, fits(pm), JSON.stringify(pm));
      await measure(page, `${tag} profile menu open`);
      await shot(page, tag, "menu-profile", false);
      await page.keyboard.press("Escape");
      await page.click(".language-menu .select-trigger");
      await page.waitForSelector(".language-menu .select-list");
      const lm = await page.evaluate(inside, ".language-menu .select-list");
      check(`${tag} language menu inside the screen`, fits(lm), JSON.stringify(lm));
      await shot(page, tag, "menu-language", false);
      await page.keyboard.press("Escape");
    }
    if (want("doc")) {
      await visit(page, { path: `/e/${fixtures.doc}`, wait: ".doc .doc-group" });
      // Running text breaks between Hangul syllables (no whole word moved down) and hyphenates English.
      const wrap = await page.evaluate(() => { const c = getComputedStyle(document.querySelector(".doc p.doc-p")); return { wordBreak: c.wordBreak, hyphens: c.hyphens }; });
      check(`${tag} body text breaks between syllables, with hyphens`, wrap.wordBreak === "normal" && wrap.hyphens === "auto", JSON.stringify(wrap));
      // The sticky bar once the title has scrolled away: inside the screen, not over the text it follows.
      await page.evaluate(() => scrollTo({ top: document.querySelector("#b-tbl").getBoundingClientRect().top + scrollY - 200, behavior: "instant" }));
      await page.waitForSelector(".sticky-post-bar.shown", { timeout: 5000 }).catch(() => {});
      await sleep(300);
      const bar = await page.evaluate(inside, ".sticky-post-bar.shown .sticky-post-bar-inner > *");
      check(`${tag} sticky bar shown, its parts inside the screen`, bar.length >= 2 && bar.every((b) => b.left >= 0 && b.right >= 0), JSON.stringify(bar));
      await measure(page, `${tag} doc with sticky bar`);
      await shot(page, tag, "sticky-bar", false);
      // A link to an anchor (a citation) must land below the bar, not under it.
      await page.locator(".doc a.doc-cite").first().click().catch(() => {});
      await sleep(900);
      const covered = await page.evaluate(() => {
        const target = document.querySelector(":target") ?? document.querySelector(".doc-refs li.flash, .doc-refs li[class*=high]");
        const bar = document.querySelector(".sticky-post-bar.shown");
        if (!target || !bar) return null;
        return target.getBoundingClientRect().top - bar.getBoundingClientRect().bottom;
      });
      check(`${tag} a citation's target is not under the sticky bar`, covered === null || covered >= 0, String(covered));
      // The lightbox: close button and nav reachable, the picture fills the screen.
      await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
      await page.locator("#b-img1 img, [data-block=img1] img").first().click();
      await page.waitForSelector(".doc-lightbox");
      await sleep(400);
      const lb = await page.evaluate(() => [...document.querySelectorAll(".doc-lightbox button")].filter((b) => b.checkVisibility()).map((b) => {
        const r = b.getBoundingClientRect();
        return { label: b.getAttribute("aria-label"), l: Math.round(r.left), r: Math.round(innerWidth - r.right), t: Math.round(r.top), b: Math.round(innerHeight - r.bottom), w: Math.round(r.width), h: Math.round(r.height) };
      }));
      check(`${tag} lightbox buttons inside the screen and ≥ 40px`, lb.length > 0 && lb.every((b) => b.l >= 4 && b.r >= 4 && b.t >= 0 && b.b >= 0 && b.w >= 40 && b.h >= 40), JSON.stringify(lb));
      await shot(page, tag, "lightbox", false);
      await page.keyboard.press("Escape");
      await sleep(200);
      // The video player's controls on a phone.
      await page.locator("#b-vid").scrollIntoViewIfNeeded();
      await page.locator("#b-vid .vp-big-play").click().catch(() => {});
      await sleep(800);
      await page.locator("#b-vid .vp").hover().catch(() => {});
      const vc = await page.evaluate(() => {
        const vp = document.querySelector("#b-vid .vp");
        if (!vp) return null;
        const box = vp.getBoundingClientRect();
        return [...vp.querySelectorAll("button, [role=slider], input")].filter((b) => b.checkVisibility()).map((b) => {
          const r = b.getBoundingClientRect();
          return { c: b.className || b.getAttribute("aria-label"), in: r.left >= box.left - 0.5 && r.right <= box.right + 0.5, w: Math.round(r.width), h: Math.round(r.height) };
        });
      });
      check(`${tag} video controls inside the player`, vc && vc.length > 0 && vc.every((c) => c.in), JSON.stringify(vc));
      await page.locator("#b-vid").screenshot({ path: SHOTS ? `${SHOTS}/${shotName(tag, "video-controls")}.png` : undefined }).catch(() => {});
    }
    if (want("doc")) {
      // Wide tables, code and equations fade out on the side that has more to scroll to.
      await visit(page, { path: `/e/${fixtures.doc}`, wait: ".doc .doc-group" });
      const fade = async () => page.evaluate(() => [".doc-table-wrap", ".doc-code pre", ".doc-math"].map((s) => {
        const el = document.querySelector(s);
        const c = getComputedStyle(el);
        return { s, scrolls: el.scrollWidth > el.clientWidth, start: c.getPropertyValue("--fade-start"), end: c.getPropertyValue("--fade-end"), mask: c.maskImage.includes("gradient") };
      }));
      const atStart = await fade();
      check(`${tag} sideways scrollers fade on the right at the start`, atStart.every((f) => !f.scrolls || (f.mask && f.end === "28px" && f.start === "0px")), JSON.stringify(atStart));
      await page.evaluate(() => [".doc-table-wrap", ".doc-code pre", ".doc-math"].forEach((s) => { document.querySelector(s).scrollLeft = 1e5; }));
      await sleep(200);
      const atEnd = await fade();
      check(`${tag} … and on the left at the end`, atEnd.every((f) => !f.scrolls || (f.start === "28px" && f.end === "0px")), JSON.stringify(atEnd));
    }
    if (want("ja")) {
      await visit(page, { path: `/e/${fixtures.ja}`, wait: ".doc" });
      const ja = await page.evaluate(() => [".entry-title", ".doc p.doc-p"].map((s) => {
        const c = getComputedStyle(document.querySelector(s));
        return { s, wordBreak: c.wordBreak, lineBreak: c.lineBreak, font: c.fontFamily.split(",")[0].replace(/"/g, "").trim() };
      }));
      check(`${tag} Japanese post: breaks between letters, strict kinsoku`, ja.every((x) => x.wordBreak === "normal" && x.lineBreak === "strict"), JSON.stringify(ja));
      check(`${tag} Japanese post: a Japanese typeface first`, ja[0].font === "Hiragino Kaku Gothic ProN" && ja[1].font === "Hiragino Mincho ProN", JSON.stringify(ja));
      await visit(page, { path: `/?tag=${encodeURIComponent(TAG)}` });
      const card = await page.evaluate((id) => {
        const a = document.querySelector(`.entry-card-title a[href="/e/${id}"]`);
        const c = a && getComputedStyle(a);
        return c && { wordBreak: c.wordBreak, font: c.fontFamily.split(",")[0].replace(/"/g, "").trim() };
      }, fixtures.ja);
      check(`${tag} Japanese title in a list: Japanese typeface, normal breaking`, card?.wordBreak === "normal" && card.font === "Hiragino Kaku Gothic ProN", JSON.stringify(card));
      const ko = await page.evaluate(() => { const a = document.querySelector(".entry-card-title a[lang=ko]"); return a && getComputedStyle(a).wordBreak; });
      check(`${tag} Korean titles keep their words whole`, ko === null || ko === "keep-all", ko);
    }
    if (want("protected")) {
      await visit(page, { path: `/e/${fixtures.protected}`, wait: ".unlock" });
      const row = await page.evaluate(() => {
        const i = document.querySelector('.unlock input[type="password"]'), b = document.querySelector('.unlock button[type="submit"]');
        if (!i || !b) return null;
        const a = i.getBoundingClientRect(), c = b.getBoundingClientRect();
        return { ih: Math.round(a.height), bh: Math.round(c.height), sameLine: Math.abs(a.top - c.top) < 2 };
      });
      check(`${tag} password card: field and button the same height`, row && (!row.sameLine || Math.abs(row.ih - row.bh) <= 1), JSON.stringify(row));
    }
    if (want("write")) {
      await visit(page, { path: "/write", wait: ".ed-content" });
      await page.click(".category-select .select-trigger");
      await page.waitForSelector(".category-select .select-list");
      const cl = await page.evaluate(inside, ".category-select .select-list");
      check(`${tag} category list inside the screen`, fits(cl), JSON.stringify(cl));
      await page.keyboard.press("Escape");
      await page.click(".ed-content");
      await page.keyboard.insertText("첫 블록");
      await sleep(300);
      const ed = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const bad = [];
        for (const el of document.querySelectorAll(".ed-handle, .ed-add, .ed-span-handle, .ed-toolbar, .ed-tool")) {
          if (!el.checkVisibility({ opacityProperty: true })) continue;
          const r = el.getBoundingClientRect();
          let a = el.parentElement, clipped = false;
          for (; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).overflowX !== "visible") { clipped = true; break; }
          if (!clipped && (r.left < 0 || r.right > vw)) bad.push(`${el.className} ${Math.round(r.left)}…${Math.round(r.right)}`);
        }
        const tb = document.querySelector(".ed-toolbar");
        return { bad, toolbar: tb ? { sw: tb.scrollWidth, cw: tb.clientWidth, h: Math.round(tb.getBoundingClientRect().height), ox: getComputedStyle(tb).overflowX, wrap: getComputedStyle(tb).flexWrap } : null };
      });
      check(`${tag} editor handles and toolbar inside the screen`, ed.bad.length === 0, JSON.stringify(ed));
      if (REPORT) console.log(`  editor toolbar: ${JSON.stringify(ed.toolbar)}`);
      await shot(page, tag, "write-typing", false);
      // The insert menu, the citation form and the link popover open inside the screen.
      const LINK = { ko: "링크", en: "Link", ja: "リンク" }[lang], CITE = { ko: "인용 표시", en: "Cite", ja: "引用を付ける" }[lang];
      await page.click(".ed-toolbar .ed-tool[aria-haspopup=menu]");
      await page.waitForSelector(".ed-menu", { timeout: 3000 }).catch(() => {});
      const im = await page.evaluate(inside, ".ed-menu");
      check(`${tag} editor insert menu inside the screen`, fits(im), JSON.stringify(im));
      await shot(page, tag, "editor-insert-menu", false);
      await page.keyboard.press("Escape");
      for (const [what, label] of [["link", LINK], ["citation", CITE]]) {
        await page.click(".ed-content p, .ed-content .ed-paragraph");
        await page.keyboard.press("End");
        await page.keyboard.press("Shift+Home");
        await page.locator(`.ed-toolbar .ed-tool[aria-label="${label}"]`).click();
        await page.waitForSelector(".ed-popover", { timeout: 3000 }).catch(() => {});
        const po = await page.evaluate(inside, ".ed-popover");
        check(`${tag} editor ${what} popover inside the screen`, fits(po), JSON.stringify(po));
        if (what === "citation") await measure(page, `${tag} editor citation form`);
        await shot(page, tag, `editor-${what}-popover`, false);
        await page.keyboard.press("Escape");
        await sleep(150);
      }
    }
    if (want("me-sessions")) {
      await visit(page, { path: "/me/sessions" });
      const btn = page.locator(".security-actions button, button:has-text('다른 기기')").first();
      if (await btn.count()) {
        await btn.click();
        await page.waitForSelector("dialog.confirm-dialog[open]", { timeout: 3000 }).catch(() => {});
        const d = await page.evaluate(inside, "dialog.confirm-dialog[open]");
        if (d.length) {
          check(`${tag} confirm dialog inside the screen`, fits(d), JSON.stringify(d));
          await measure(page, `${tag} confirm dialog`);
          await shot(page, tag, "confirm-dialog", false);
          await page.click("dialog.confirm-dialog[open] button.secondary, dialog.confirm-dialog[open] button:not([type=submit])").catch(() => page.keyboard.press("Escape"));
        }
      }
    }
    if (want("me-security")) {
      await visit(page, { path: "/me/security" });
      // Any button that asks for the current password opens the prompt; it is cancelled right away.
      for (const b of await page.locator(".security-page section button").all()) {
        if (!(await b.isVisible())) continue;
        await b.click().catch(() => {});
        const opened = await page.waitForSelector("dialog.password-prompt[open], .password-prompt[open]", { timeout: 1500 }).then(() => true, () => false);
        if (!opened) continue;
        const d = await page.evaluate(inside, ".password-prompt[open]");
        check(`${tag} password prompt inside the screen`, fits(d), JSON.stringify(d));
        await measure(page, `${tag} password prompt`);
        await shot(page, tag, "password-prompt", false);
        await page.keyboard.press("Escape");
        break;
      }
    }
    if (want("admin")) {
      await visit(page, { path: "/admin/posts" });
      const nav = await page.evaluate(() => {
        const n = document.querySelector(".admin-nav");
        const r = n.getBoundingClientRect();
        const rows = new Set([...n.querySelectorAll("a")].filter((a) => a.checkVisibility()).map((a) => Math.round(a.getBoundingClientRect().top)));
        return { scrolls: n.scrollWidth > n.clientWidth, ox: getComputedStyle(n).overflowX, rows: rows.size, left: r.left, right: innerWidth - r.right };
      });
      check(`${tag} admin menu: one scrolling row`, nav.rows === 1 && nav.ox === "auto", JSON.stringify(nav));
      const search = await page.evaluate(() => !!document.querySelector(".admin-search input, .admin-sidebar input[type=search]")?.checkVisibility());
      check(`${tag} admin settings search shown`, search);
    }
  } finally {
    await ctx.close();
  }
}

try {
  await makeFixtures();
  // ISR-style caches of list pages: wait for the new posts to show.
  await sleep(1500);
  const sizes = [
    { width: 360, height: 740, tag: "360" },
    { width: 390, height: 844, tag: "390" },
    { width: 430, height: 932, tag: "430" },
  ];
  for (const s of sizes) {
    await sweep(s);
    await interactions(s);
    if (QUICK) break;
  }
  if (!QUICK) {
  await sweep({ width: 390, height: 844, scheme: "dark", tag: "390-dark" });
  await interactions({ width: 390, height: 844, scheme: "dark", tag: "390-dark" });
  await sweep({ width: 844, height: 390, tag: "844-landscape" });
  await sweep({ width: 768, height: 1024, tag: "768-tablet" });
  for (const lang of ["en", "ja"]) {
    await sweep({ width: 360, height: 740, lang, tag: `360-${lang}` });
    await interactions({ width: 360, height: 740, lang, tag: `360-${lang}` });
  }
  }
  check("no native alert/confirm", nativeDialogs.length === 0, nativeDialogs.join(" | "));
  check("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 5).join(" | "));
} finally {
  if (process.env.KEEP) { console.log(`KEEP ${JSON.stringify({ ...fixtures, tag: TAG, created, createdCats })}`); created.length = 0; createdCats.length = 0; }
  // Cleaned up even if the API was restarting a moment ago: each removal is retried for a while.
  const remove = async (path) => {
    for (let i = 0; i < 10; i++) {
      const r = await call(path, { method: "DELETE" }).catch(() => ({ status: 0 }));
      if (r.status > 0 && r.status < 500) return;
      await sleep(3000);
    }
    console.log(`could not remove ${path}`);
  };
  for (const id of created.reverse()) await remove(`/api/entries/${id}`);
  for (const slug of createdCats) await remove(`/api/categories/${encodeURIComponent(slug)}`);
  await browser.close();
}

console.log(fails === 0 ? `\nALL PASS (${passes} checks)` : `\n${fails} FAILED, ${passes} passed`);
process.exit(fails === 0 ? 0 : 1);
