// Settings search in the admin sidebar: matching (words, keywords, 초성, other languages),
// keyboard use, and that picking a result opens the page and highlights the setting.
//   node admin-search.mjs [screenshot-dir]
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const WEB = process.env.BYTELOG_WEB ?? "http://localhost:3000";
const USER = process.env.BYTELOG_USER ?? "owner";
const PASSWORD = process.env.BYTELOG_PASSWORD ?? "correct horse battery";
const SHOTS = process.argv[2];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${!ok && detail ? `  [${detail}]` : ""}`);
  if (!ok) failed++;
};

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const locale of ["ko-KR", "en-US"]) {
    const ctx = await browser.newContext({ locale, viewport: { width: 1400, height: 860 } });
    const p = await ctx.newPage();
    const errors = [];
    p.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(`${WEB}/login`);
    await p.fill('input[name="username"]', USER);
    await p.fill('input[name="password"]', PASSWORD);
    await p.click(".auth-form button[type=submit]");
    await p.waitForURL(`${WEB}/`);
    await p.goto(`${WEB}/admin/users`);
    await p.waitForSelector(".admin-search input");

    const results = async (text) => {
      await p.fill(".admin-search input", text);
      await p.waitForTimeout(120);
      return (await p.locator(".admin-search-results li").allInnerTexts()).map((x) => x.split("\n")[0]);
    };

    await p.locator("body").click({ position: { x: 5, y: 5 } });
    await p.keyboard.press("/");
    check(`${locale}: "/" focuses the search`, await p.evaluate(() => document.activeElement?.closest(".admin-search") != null));

    if (locale === "ko-KR") {
      const smtp = await results("smtp");
      check("ko: keyword finds the mail settings", smtp[0] === "SMTP 서버" && smtp.includes("포트"), smtp.join(","));
      const cho = await results("ㅅㅇㅌ ㅇㄹ");
      check("ko: 초성 matches", cho[0] === "사이트 이름", cho.join(","));
      const header = await results("헤더");
      check("ko: 'header' finds the site name", header.includes("사이트 이름"), header.join(","));
      const tab = await results("접속");
      check("ko: pages are found too", tab.includes("접속 기록"), tab.join(","));
      check("ko: no match says so", (await results("zzzz")).join() === "결과 없음");

      await results("사이트 이름");
      if (SHOTS) await p.screenshot({ path: `${SHOTS}/admin-search-results.png` });
      await p.keyboard.press("Enter");
      await p.waitForURL(/\/admin\/site$/);
      await p.waitForSelector(".search-hit", { timeout: 8000 });
      check("ko: Enter opens the page and highlights the setting", (await p.locator(".search-hit").first().innerText()).includes("사이트 이름"));
      check("ko: the search is cleared", (await p.inputValue(".admin-search input")) === "");
      if (SHOTS) await p.screenshot({ path: `${SHOTS}/admin-search-hit.png` });

      await results("포트");
      await p.keyboard.press("ArrowDown");
      await p.keyboard.press("ArrowUp");
      await p.locator(".admin-search-results li").first().click();
      await p.waitForURL(/\/admin\/mail$/);
      await p.waitForSelector(".search-hit", { timeout: 8000 });
      check("ko: click opens another page and waits for its data", (await p.locator(".search-hit").first().innerText()).includes("포트"));

      await results("보관");
      await p.keyboard.press("Escape");
      check("ko: Escape clears the query", (await p.inputValue(".admin-search input")) === "");
    } else {
      const key = await results("api key");
      check("en: English labels and keywords", key.includes("New key"), key.join(","));
      const users = await results("users");
      check("en: English page names", users[0] === "Users", users.join(","));
      await results("site name");
      await p.keyboard.press("Enter");
      await p.waitForURL(/\/admin\/site$/);
      await p.waitForSelector(".search-hit", { timeout: 8000 });
      check("en: highlight on the English page", (await p.locator(".search-hit").first().innerText()).includes("Site name"));
    }
    check(`${locale}: no console errors`, errors.length === 0, errors.join(" | "));
    await ctx.close();
  }
} finally {
  await browser.close();
}
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);
