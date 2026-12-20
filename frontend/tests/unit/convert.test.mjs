// The editor's document ↔ post document (components/editor/convert.ts) and the row layout (layout.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { docToNode, nodeToDoc, sanitizeInlines, codeLines } from "../../src/components/editor/convert.ts";
import { fixLayout, placements } from "../../src/components/editor/layout.ts";
import { layoutGroups, refNumbers, captionNumbers, equationNumbers, thumbnailBlock, refProblem, refHref, parseEntryId, parseDoi } from "../../src/lib/doc/schema.ts";
import { legacyDoc } from "../../src/components/editor/legacy.ts";

const file = (id, extra = {}) => ({ id, name: `${id}.bin`, type: "application/octet-stream", size: 10, sha256: "a".repeat(64), ...extra });
const img = (id, extra = {}) => ({ id, type: "image", file: file(`f-${id}`, { type: "image/png", name: `${id}.png` }), alt: "", ...extra });
const p = (id, ...text) => ({ id, type: "paragraph", text });

/** Every block kind, marks, citations, spans and widths: what goes in comes back out. */
const FULL = {
  v: 1,
  rows: [
    { id: "r1", blocks: [img("img1", { caption: [{ t: "사진 " }, { ref: "ref1" }], alt: "alt", width: 640, height: 480, exif: { make: "Canon", fNumber: 2.8, iso: 200, takenAt: "2024-05-01T12:34:56" } }), p("p1", { t: "옆 문단 " }, { t: "굵게", b: true }, { br: true }, { t: "링크", href: "https://example.com/", u: true })], spans: [2, 1], widths: [0.6, 0.4] },
    { id: "r2", blocks: [p("p2", { t: "아래 문단 " }, { ref: "ref2" }, { t: " 다시 " }, { ref: "ref1" })] },
    { id: "r3", blocks: [{ id: "h1", type: "heading", level: 3, text: [{ t: "제목", i: true }] }] },
    { id: "r4", blocks: [{ id: "l1", type: "list", ordered: true, items: [[{ t: "하나" }], [{ t: "둘", s: true, code: true }]] }, { id: "q1", type: "quote", text: [{ t: "인용" }] }] },
    { id: "r5", blocks: [{ id: "d1", type: "divider" }] },
    { id: "r6", blocks: [{ id: "t1", type: "table", cells: [[{ text: [{ t: "A" }], colSpan: 2 }, null], [{ text: [{ t: "1" }] }, { text: [], formula: "=A2*2", format: { kind: "number", decimals: 1 } }]], headerRows: 1, caption: [{ t: "표 설명" }] }] },
    { id: "r7", blocks: [{ id: "c1", type: "code", language: "typescript", code: "const a = 1;\n  return a;", filename: "a.ts", caption: [{ t: "코드" }] }] },
    { id: "r8", blocks: [{ id: "c2", type: "code", language: "python", code: "b\nc", filename: "x.py", lines: { start: 2, end: 3 }, source: { kind: "git", provider: "github", host: "github.com", repo: "o/r", path: "src/x.py", commit: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2", url: "https://github.com/o/r/blob/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2/src/x.py#L2-L3", ref: "main" } }] },
    { id: "r9", blocks: [{ id: "v1", type: "video", source: { embed: { provider: "youtube", id: "dQw4w9WgXcQ" } }, poster: { preview: { id: "prev1", width: 480, height: 360 } } }, { id: "v2", type: "video", source: { file: file("vf", { type: "video/mp4" }) }, poster: { file: file("pf", { type: "image/jpeg" }) }, caption: [{ t: "영상" }] }] },
    { id: "r10", blocks: [{ id: "fl1", type: "file", file: file("zip1", { key: "a2V5", iv: "aXY=" }), archive: { format: "zip", entries: [{ path: "a", size: 0, dir: true }, { path: "a/b.txt", size: 3 }], totalEntries: 2, totalSize: 3 } }] },
    { id: "r11", blocks: [{ id: "m1", type: "math", tex: "\\frac{a}{b}", numbered: true }, { id: "lk1", type: "link", url: "https://example.org/", title: "Example", siteName: "ex", image: { id: "lp1", width: 10, height: 10 } }] },
  ],
  refs: [{ id: "ref1", title: "첫 자료", url: "https://a.example/" }, { id: "ref2", note: "메모" }, { id: "ref3", title: "안 쓴 자료" }],
  thumbnail: "v2",
};

test("a full document survives the round trip unchanged", () => {
  const out = nodeToDoc(docToNode(FULL));
  assert.deepEqual(out, FULL);
  assert.notEqual(layoutGroups(out), null);
});

test("numbers follow reading order, also after a move", () => {
  const doc = nodeToDoc(docToNode(FULL));
  assert.deepEqual([...refNumbers(doc)], [["ref1", 1], ["ref2", 2], ["ref3", 3]]);
  // Move the second row above the first: ref2 is now cited first.
  const moved = { ...doc, rows: [doc.rows[1], doc.rows[0], ...doc.rows.slice(2)] };
  moved.rows[1] = { ...moved.rows[1], spans: undefined };
  delete moved.rows[1].spans;
  assert.deepEqual([...refNumbers(nodeToDoc(docToNode(moved)))].slice(0, 2), [["ref2", 1], ["ref1", 2]]);
  assert.deepEqual([...captionNumbers(doc)].map(([id, c]) => `${id}:${c.kind}${c.n}`), ["img1:figure1", "t1:table1", "c1:code1", "v2:video1"]);
  assert.deepEqual([...equationNumbers(doc)], [["m1", 1]]);
});

test("loading is defensive: bad values go, ids are made unique, links must be http(s)/mailto", () => {
  const out = nodeToDoc(docToNode({
    v: 1,
    rows: [
      { id: "x", blocks: [p("dup", { t: "a", href: "javascript:alert(1)" }), { id: "dup", type: "paragraph", text: [{ t: "b\nc" }] }] },
      { id: "x", blocks: [{ id: "z", type: "nonsense" }] },
      { id: "y", blocks: [{ id: "i", type: "image", file: { id: "../etc" } }, p("ok", { ref: "nope" }, { t: "x", href: "mailto:a@b.c" })] },
    ],
    refs: [{ id: "r", url: "https://ok.example/" }, { id: "r" }, { bad: 1 }],
    thumbnail: "missing",
  }));
  assert.equal(out.rows.length, 2);
  const [a, b] = out.rows[0].blocks;
  assert.notEqual(a.id, b.id);
  assert.deepEqual(a.text, [{ t: "a" }]);
  assert.deepEqual(b.text, [{ t: "b" }, { br: true }, { t: "c" }]);
  assert.deepEqual(out.rows[1].blocks[0].text, [{ t: "x", href: "mailto:a@b.c" }]);
  assert.equal(out.refs.length, 1);
  assert.equal(out.thumbnail, undefined);
});

test("an empty document is one empty paragraph", () => {
  const out = nodeToDoc(docToNode({ v: 1, rows: [], refs: [] }));
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].blocks[0].type, "paragraph");
});

test("the thumbnail falls back when the chosen block is gone", () => {
  const doc = nodeToDoc(docToNode({ ...FULL, thumbnail: "img1" }));
  assert.equal(thumbnailBlock(doc).id, "img1");
  const without = nodeToDoc(docToNode({ ...doc, rows: doc.rows.filter((r) => r.id !== "r1"), thumbnail: "img1" }));
  assert.equal(without.thumbnail, undefined);
  assert.equal(thumbnailBlock(without).id, "v1");
});

test("embedded code must have as many lines as its range", () => {
  const bad = nodeToDoc(docToNode({ v: 1, refs: [], rows: [{ id: "r", blocks: [{ ...FULL.rows[7].blocks[0], lines: { start: 2, end: 9 } }] }] }));
  assert.equal(bad.rows[0].blocks[0].lines, undefined);
  assert.deepEqual(codeLines("a\nb\n"), ["a", "b"]);
  assert.deepEqual(codeLines(""), [""]);
});

test("layout: spans are clamped and cut where covered rows don't fit", () => {
  assert.deepEqual(fixLayout([{ n: 2, spans: [3, 1] }, { n: 1 }]).map((r) => r.spans), [[2, 1], null]);
  // The covered row has two blocks but one free column: the group stops there.
  assert.deepEqual(fixLayout([{ n: 2, spans: [2, 1] }, { n: 2 }]).map((r) => r.spans), [null, null]);
  assert.deepEqual(fixLayout([{ n: 3, spans: [3, 2, 1] }, { n: 1 }, { n: 2 }]).map((r) => r.spans), [[3, 2, 1], null, null]);
  assert.deepEqual(fixLayout([{ n: 2, widths: [3, 1] }]).map((r) => r.widths), [[0.75, 0.25]]);
  const pl = placements([{ n: 2, spans: [2, 1] }, { n: 1 }]);
  assert.deepEqual(pl[0][0], { colStart: 1, colEnd: 31, rowStart: 1, rowSpan: 2, column: 0, columns: 2 });
  assert.deepEqual(pl[1][0], { colStart: 31, colEnd: 61, rowStart: 2, rowSpan: 1, column: 1, columns: 2 });
});

test("inline runs: marks kept, newlines become breaks, empty runs dropped", () => {
  assert.deepEqual(sanitizeInlines([{ t: "a\r\nb", b: true }, { t: "" }, { br: true }, { t: "x", href: "ftp://x" }]),
    [{ t: "a", b: true }, { br: true }, { t: "b", b: true }, { br: true }, { t: "x" }]);
});

test("legacy posts: paragraphs, then attachments as blocks, references uncited", () => {
  const doc = legacyDoc("첫 문단\n둘째 줄\n\n둘째 문단", [
    { kind: "web", title: "웹 문서", url: "https://w.example/", authors: "홍길동" },
    { kind: "publication", authors: "김", title: "논문", date: "2024-01-01", publisher: "학회", volume: "3", issue: "2", pageStart: "10", pageEnd: "20", doi: "10.1234/abc" },
    { kind: "entry", entryId: "AbCdEfGh1234", label: "다른 글" },
  ], [{ id: "p1", name: "a.png", contentType: "image/png", size: 5, encrypted: false, url: "" }],
  [{ id: "e1", name: "b.zip", type: "application/zip", size: 7, key: "k", iv: "i" }]);
  const out = nodeToDoc(docToNode(doc));
  assert.deepEqual(out.rows.map((r) => r.blocks[0].type), ["paragraph", "paragraph", "image", "file"]);
  assert.deepEqual(out.rows[0].blocks[0].text, [{ t: "첫 문단" }, { br: true }, { t: "둘째 줄" }]);
  assert.equal(out.rows[3].blocks[0].file.key, "k");
  // Each old reference keeps its kind and fields.
  assert.deepEqual(out.refs.map(({ id, ...r }) => r), [
    { authors: "홍길동", title: "웹 문서", url: "https://w.example/" },
    { kind: "publication", authors: "김", date: "2024-01-01", title: "논문", publisher: "학회", volume: "3", issue: "2", pageStart: "10", pageEnd: "20", doi: "10.1234/abc" },
    { kind: "entry", entryId: "AbCdEfGh1234", title: "다른 글" },
  ]);
});

test("references: each kind keeps its own fields; problems by field; where each leads", () => {
  const ref = (r) => nodeToDoc(docToNode({ v: 1, rows: [{ id: "r", blocks: [{ id: "p", type: "paragraph", text: [{ t: "x" }, { ref: "a" }] }] }], refs: [{ id: "a", ...r }] })).refs[0];
  assert.deepEqual(ref({ title: " 웹 ", url: "https://a.example/", date: "2024", publisher: "drop", note: " 메모 " }),
    { id: "a", title: "웹", url: "https://a.example/", note: "메모" });
  assert.deepEqual(ref({ kind: "publication", title: "논문", doi: "https://doi.org/10.1000/xyz", entryId: "AbCdEfGh1234" }),
    { id: "a", kind: "publication", title: "논문", doi: "10.1000/xyz" });
  assert.deepEqual(ref({ kind: "entry", entryId: "AbCdEfGh1234", title: "글", url: "https://drop.example/" }),
    { id: "a", kind: "entry", entryId: "AbCdEfGh1234", title: "글" });
  assert.deepEqual(ref({ kind: "nonsense", title: "t" }), { id: "a", title: "t" });

  assert.equal(refProblem({ id: "a" }), "title");
  assert.equal(refProblem({ id: "a", url: "https://x.example/" }), null);
  assert.equal(refProblem({ id: "a", title: "t", url: "javascript:alert(1)" }), "url");
  assert.equal(refProblem({ id: "a", kind: "publication", url: "https://x.example/" }), "title");
  assert.equal(refProblem({ id: "a", kind: "publication", title: "t", date: "2024-13" }), "date");
  assert.equal(refProblem({ id: "a", kind: "publication", title: "t", pageEnd: "9" }), "pageStart");
  assert.equal(refProblem({ id: "a", kind: "publication", title: "t", doi: "11.1/x" }), "doi");
  assert.equal(refProblem({ id: "a", kind: "publication", title: "t", date: "2024-05", doi: "doi:10.1000/x" }), null);
  assert.equal(refProblem({ id: "a", kind: "entry", entryId: "short" }), "entryId");
  assert.equal(refProblem({ id: "a", kind: "entry", entryId: "AbCdEfGh1234" }), null);

  assert.equal(refHref({ id: "a", kind: "publication", doi: "10.1000/x", url: "https://x.example/" }), "https://doi.org/10.1000/x");
  assert.equal(refHref({ id: "a", kind: "entry", entryId: "AbCdEfGh1234" }), "/e/AbCdEfGh1234");
  assert.equal(refHref({ id: "a", url: "javascript:alert(1)" }), null);
  assert.equal(parseEntryId("https://blog.example/e/AbCdEfGh1234", "https://blog.example"), "AbCdEfGh1234");
  assert.equal(parseEntryId("/e/AbCdEfGh1234/", "https://blog.example"), "AbCdEfGh1234");
  assert.equal(parseEntryId("https://other.example/e/AbCdEfGh1234", "https://blog.example"), null);
  assert.equal(parseDoi("doi: 10.1000/xyz"), "10.1000/xyz");
});
