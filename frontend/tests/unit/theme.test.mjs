// Theme engine (lib/theme-engine), plugin list (lib/plugins), template output filter
// (lib/template-html) and the Liquid engine's limits (lib/liquid-engine): every path by which a
// theme or plugin package, or text printed by a template, could reach the page's markup or styles.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BYTE_DEFAULT, cssString, parseSiteTheme, themeAttributes, themeCss } from "../../src/lib/theme-engine.ts";
import { parsePluginList } from "../../src/lib/plugins.ts";
import { htmlToReact, safeHref, safeSrc } from "../../src/lib/template-html.ts";
import { makeLiquid } from "../../src/lib/liquid-engine.ts";

const SRI = `sha384-${"A".repeat(64)}`;

test("theme: bad values fall back to ByteDefault, nothing else reaches the CSS", () => {
  const t = parseSiteTheme({
    id: "paper", name: "Paper", version: "1.0.0",
    tokens: { accent: { light: "#fff;}body{display:none", dark: "#000" }, bg: { light: "#123456", dark: "red" }, radius: "8px;}x{", pageMax: "1200px" },
    layout: { header: "centered", sidebar: "middle" },
    variables: [
      { name: "brand", type: "color", value: { light: "#abc", dark: "url(x)" } },
      { name: "gap", type: "length", value: "calc(1px)" },
      { name: "mode", type: "enum", value: "Boxed;" },
      { name: "footer", type: "text", value: "</style><script>alert(1)</script>\"}" },
      { name: "rounded", type: "boolean", value: "yes" },
      { name: "__proto__", type: "length", value: "1px" },
    ],
    style: "https://evil.example/x.css",
    templates: { header: "/api/extensions/theme/paper/1.0.0/templates/header.liquid", evil: "/api/x", footer: "//evil/x.liquid" },
    script: "/api/extensions/theme/paper/1.0.0/widgets.js", scriptIntegrity: "sha256-x",
  });
  assert.deepEqual(t.tokens.accent, { light: BYTE_DEFAULT.tokens.accent.light, dark: "#000" }, "each half falls back on its own");
  assert.deepEqual(t.tokens.bg, { light: "#123456", dark: "#123456" });
  assert.equal(t.tokens.radius, "8px");
  assert.equal(t.tokens.pageMax, "1200px");
  assert.equal(t.layout.header, "centered");
  assert.equal(t.layout.sidebar, "right");
  assert.equal(t.style, null);
  assert.deepEqual(Object.keys(t.templates), ["header"]);
  assert.equal(t.script, null, "a script without a sha384 hash is not loaded");
  assert.deepEqual(t.variables.map((v) => v.name), ["brand", "footer"]);
  const css = themeCss(t);
  assert.ok(!/[<>{};]\s*(body|script|x)\b/i.test(css.replace(/^:root \{ /, "").replace(/ \}$/, "").replace(/;/g, "")));
  assert.ok(!css.includes("</style"), css);
  assert.equal((css.match(/\{/g) ?? []).length, 1);
  assert.equal((css.match(/\}/g) ?? []).length, 1);
  assert.match(css, /--t-brand: light-dark\(#abc, #abc\);/);
});

test("theme: CSS strings can't close the declaration", () => {
  for (const s of ['";}body{color:red}', "\\\"", "a\nb", "</style>", "\u2028"]) {
    const out = cssString(s);
    assert.ok(out.startsWith('"') && out.endsWith('"'));
    const inner = out.slice(1, -1);
    assert.ok(!/["\n;{}<>]/.test(inner.replace(/\\[0-9a-f]+ /g, "")), `${JSON.stringify(s)} -> ${out}`);
  }
});

test("theme: attributes are the layout slots and the theme's words", () => {
  const t = parseSiteTheme({ ...BYTE_DEFAULT, variables: [{ name: "cardStyle", type: "enum", value: "boxed" }, { name: "dense", type: "boolean", value: false }] });
  assert.deepEqual(themeAttributes(t), {
    "data-site-theme": "bytedefault", "data-layout-header": "bar", "data-layout-sidebar": "right", "data-layout-list": "cards",
    "data-t-card-style": "boxed", "data-t-dense": "false",
  });
});

test("plugins: only this site's files, with their hash, and tags under the plugin's id", () => {
  const list = parsePluginList({ plugins: [
    { id: "chart", name: "Chart", version: "1.0.0", main: "/api/extensions/plugin/chart/1.0.0/main.js", integrity: SRI,
      blocks: [{ name: "bar", label: "Bar", view: "chart-bar", editor: "chart-bar-edit" }, { name: "x", view: "script", editor: "chart-x" }] },
    { id: "evil", main: "https://cdn.example/x.js", integrity: SRI, blocks: [] },
    { id: "other", main: "/api/extensions/plugin/chart/1.0.0/main.js", integrity: SRI, blocks: [] },
    { id: "nohash", main: "/api/extensions/plugin/nohash/1.0.0/main.js", integrity: "sha256-abc", blocks: [] },
    { id: "dots", main: "/api/extensions/plugin/dots/1.0.0/../../x.js", integrity: SRI, blocks: [] },
  ] });
  assert.deepEqual(list.plugins.map((p) => p.id), ["chart"]);
  assert.deepEqual(list.plugins[0].blocks.map((b) => b.name), ["bar"]);
});

function ThemeSlot() { return null; }
function Link() { return null; }
const opts = { themeId: "paper", slotKey: "k3y", slots: ["body", "nav"], Slot: ThemeSlot, Link, widgets: true };
const flat = (nodes) => {
  const out = [];
  const walk = (n) => {
    if (n == null || typeof n === "boolean") return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n === "string") return out.push(["#text", n]);
    out.push([typeof n.type === "string" ? n.type : n.type?.name ?? "component", n.props]);
    walk(n.props?.children);
  };
  walk(nodes);
  return out;
};

test("template output: no script, handlers, styles, frames or forms survive", () => {
  const html = `<div class="a" onclick="x()" style="color:red"><script>alert(1)</script><style>*{}</style>
    <iframe src="https://x"></iframe><form action="/x"><input name="a"></form><svg onload="x()"><a href="javascript:x()">s</a></svg>
    <a href="javascript:alert(1)">j</a><a href=" JaVaScRiPt:alert(1)">j2</a><a href="data:text/html,x">d</a><a href="//evil.example/">pr</a>
    <img src="https://evil.example/t.gif"><img src="/api/files/x" onerror="x()"><marquee>m</marquee><p>ok &lt;b&gt;</p></div>`;
  const nodes = flat(htmlToReact(html, opts).nodes);
  const tags = nodes.map(([t]) => t);
  for (const bad of ["script", "style", "iframe", "form", "input", "svg", "marquee"]) assert.ok(!tags.includes(bad), bad);
  for (const [, props] of nodes) {
    if (!props || typeof props !== "object") continue;
    for (const k of Object.keys(props)) assert.ok(!/^on/i.test(k) && k !== "style" && k !== "dangerouslySetInnerHTML", k);
    if (props.href) assert.match(props.href, /^(\/[^/]|#|https?:|mailto:)/);
    if (props.src) assert.match(props.src, /^\/[^/]/);
  }
  assert.equal(tags.filter((t) => t === "img").length, 1, "only the same-site picture");
  assert.ok(nodes.some(([t, v]) => t === "#text" && v.includes("ok <b>")), "text stays text");
  assert.ok(nodes.some(([t, v]) => t === "#text" && v === "m"), "unknown tags keep their text");
});

test("template output: slots only with the engine's key, each once, only the region's", () => {
  const { nodes, slotsUsed } = htmlToReact(
    `<bytelog-slot data-k="nope" data-name="body"></bytelog-slot><bytelog-slot data-k="k3y" data-name="body"></bytelog-slot>`
    + `<bytelog-slot data-k="k3y" data-name="body"></bytelog-slot><bytelog-slot data-k="k3y" data-name="admin"></bytelog-slot>`, opts);
  assert.deepEqual([...slotsUsed], ["body"]);
  assert.equal(flat(nodes).filter(([t]) => t === "ThemeSlot").length, 1);
});

test("template output: links within the site navigate in place, others open apart", () => {
  const nodes = flat(htmlToReact(`<a href="/e/1">in</a><a href="https://x.example/">out</a><paper-clock data-t-tz="Asia/Seoul" onclick="x"></paper-clock><other-widget></other-widget>`, opts).nodes);
  const out = nodes.find(([, p]) => p?.href === "https://x.example/");
  assert.equal(out[1].target, "_blank");
  assert.match(out[1].rel, /noopener/);
  assert.ok(nodes.some(([t, p]) => t === "paper-clock" && p["data-t-tz"] === "Asia/Seoul" && !("onclick" in p)));
  assert.ok(!nodes.some(([t]) => t === "other-widget"), "only the theme's own widgets");
  const noScript = flat(htmlToReact(`<paper-clock></paper-clock>`, { ...opts, widgets: false }).nodes);
  assert.ok(!noScript.some(([t]) => t === "paper-clock"), "no widget tags from a theme without a script");
});

test("template output: no core hooks or ids, one fixed namespace whatever the theme's id", () => {
  for (const themeId of ["paper", "external", "ref", "site"]) {
    const nodes = flat(htmlToReact(`<a href="https://x.example/" data-external-go data-anchor="" data-cite="1" data-block="b1" data-t-kind="x"
      data-${themeId}-n="2" id="ref-1">x</a><div id="site-theme-vars"></div><div id="${themeId}-box"></div><div id="t-note"></div><h2 id="h-abc"></h2>`,
      { ...opts, themeId }).nodes);
    const a = nodes.find(([t]) => t === "a")[1];
    for (const k of ["data-external-go", "data-anchor", "data-cite", "data-block", `data-${themeId}-n`, "id"]) assert.ok(!(k in a), `${themeId}: ${k}`);
    assert.equal(a["data-t-kind"], "x");
    assert.deepEqual(nodes.filter(([, p]) => p?.id).map(([, p]) => p.id), ["t-note"], themeId);
  }
});

test("template output: pictures only from this site's picture routes", () => {
  const srcs = flat(htmlToReact(["/api/files/abc", "/api/entries/AbC123/thumbnail?v=1", "/api/link-previews/x/image", "/api/site/icon/icon-32.png",
    "/api/extensions/theme/paper/1.0.0/a.png", "/api/auth/logout", "/api/admin/users", "/e/1", "/api/files/../auth/logout"]
    .map((src) => `<img src="${src}">`).join(""), opts).nodes).filter(([t]) => t === "img").map(([, p]) => p.src);
  assert.deepEqual(srcs, ["/api/files/abc", "/api/entries/AbC123/thumbnail?v=1", "/api/link-previews/x/image", "/api/site/icon/icon-32.png",
    "/api/extensions/theme/paper/1.0.0/a.png"]);
});

test("template output: size and depth are capped", () => {
  const deep = "<div>".repeat(200) + "x" + "</div>".repeat(200);
  assert.doesNotThrow(() => htmlToReact(deep, opts));
  const wide = "<span>a</span>".repeat(20000);
  const n = flat(htmlToReact(wide, opts).nodes).filter(([t]) => t === "span").length;
  assert.ok(n <= 4000, String(n));
});

test("urls", () => {
  assert.equal(safeHref("javascript:alert(1)"), null);
  assert.equal(safeHref("java\tscript:alert(1)"), null);
  assert.equal(safeHref("https://user:pw@x.example/"), null);
  assert.equal(safeHref("/\\evil.example"), null);
  assert.deepEqual(safeHref("/category/a"), { href: "/category/a", internal: true });
  assert.equal(safeSrc("//evil.example/x.png"), null);
  assert.equal(safeSrc("/api/files/x"), "/api/files/x");
});

test("liquid: escaped output, own properties only, no file system, limits", () => {
  let key = "k1";
  const liquid = makeLiquid({ "partials/x": "<i>{{ n }}</i>" }, () => key);
  const run = (src, ctx = {}) => { try { return liquid.parseAndRenderSync(src, ctx); } catch (e) { return `ERR:${e.message.split("\n")[0]}`; } };
  const ctx = { entry: { title: "<script>x</script>" } };
  assert.equal(run("{{ entry.title }}", ctx), "&lt;script&gt;x&lt;/script&gt;");
  assert.equal(run("{{ entry.constructor }}{{ entry.__proto__ }}{{ entry.toString }}", ctx), "");
  assert.match(run('{% include "/etc/passwd" %}'), /^ERR/);
  assert.match(run('{% render "../package.json" %}'), /^ERR/);
  assert.equal(run('{% render "partials/x", n: entry.title %}', ctx), "<i>&lt;script&gt;x&lt;/script&gt;</i>");
  assert.match(run("{% for i in (1..100000000) %}{{ i }}{% endfor %}"), /^ERR/);
  assert.match(run('{% assign a = "xxxxxxxxxx" %}{% for i in (1..40) %}{% assign a = a | append: a %}{% endfor %}{{ a.size }}'), /^ERR/);
  assert.match(run("{{ x | nosuchfilter }}"), /^ERR/);
  assert.equal(run("{{ entry.title | raw }}", ctx), "&lt;script&gt;x&lt;/script&gt;", "raw escapes too");
  assert.equal(run('{% slot "body" %}'), '<bytelog-slot data-k="k1" data-name="body"></bytelog-slot>');
  key = "k2";
  assert.equal(run('{% capture c %}{% slot "body" %}{% endcapture %}{{ c }}'), "&lt;bytelog-slot data-k=&#34;k2&#34; data-name=&#34;body&#34;&gt;&lt;/bytelog-slot&gt;",
    "a captured marker comes out escaped (and its key is this render's only)");
  assert.match(run('{% slot body" onload="x %}'), /^ERR/);
});
