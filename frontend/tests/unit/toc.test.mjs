// A post's table of contents (lib/doc/toc.ts): which headings, their depth, their plain text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { docToc, headingId } from "../../src/lib/doc/toc.ts";

const h = (id, level, ...text) => ({ id, type: "heading", level, text });
const p = (id, ...text) => ({ id, type: "paragraph", text });
const doc = (...blocks) => ({ v: 1, refs: [{ id: "r1", title: "출처" }], rows: blocks.map((b, i) => ({ id: `row${i}`, blocks: Array.isArray(b) ? b : [b] })) });

test("fewer than two headings: no table of contents", () => {
  assert.deepEqual(docToc(doc(p("a", { t: "본문" }))), []);
  assert.deepEqual(docToc(doc(h("h1", 2, { t: "하나뿐" }), p("a", { t: "본문" }))), []);
});

test("empty headings don't count and don't show", () => {
  assert.deepEqual(docToc(doc(h("h1", 2, { t: "제목" }), h("h2", 2, { t: "  " }), h("h3", 3, { ref: "r1" }))), []);
  assert.deepEqual(docToc(doc(h("h1", 2, { t: "가" }), h("e", 3), h("h2", 2, { t: "나" }))).map((i) => i.id), ["h1", "h2"]);
});

test("depth counts from the highest level used", () => {
  const only2 = docToc(doc(h("a", 2, { t: "가" }), h("b", 2, { t: "나" })));
  assert.deepEqual(only2.map((i) => i.depth), [0, 0]);
  const only34 = docToc(doc(h("a", 3, { t: "가" }), h("b", 4, { t: "나" }), h("c", 3, { t: "다" })));
  assert.deepEqual(only34.map((i) => i.depth), [0, 1, 0]);
  const all = docToc(doc(h("a", 2, { t: "가" }), h("b", 3, { t: "나" }), h("c", 4, { t: "다" }), h("d", 2, { t: "라" })));
  assert.deepEqual(all.map((i) => i.depth), [0, 1, 2, 0]);
  // A level the document skips doesn't indent twice.
  const skip = docToc(doc(h("a", 2, { t: "가" }), h("b", 4, { t: "나" })));
  assert.deepEqual(skip.map((i) => i.depth), [0, 1]);
});

test("plain text: no marks, links or citation numbers; breaks and runs of space become one space", () => {
  const [first, second] = docToc(doc(
    h("a", 2, { t: "굵은", b: true }, { t: " 제목 " }, { t: "링크", href: "https://example.com/" }, { ref: "r1" }, { t: " " }),
    h("b", 3, { t: "첫 줄" }, { br: true }, { t: "둘째   줄", code: true, i: true }),
  ));
  assert.equal(first.text, "굵은 제목 링크");
  assert.equal(second.text, "첫 줄 둘째 줄");
});

test("reading order across side-by-side blocks; ids are the blocks'", () => {
  const toc = docToc(doc([h("left", 2, { t: "왼쪽" }), h("right", 2, { t: "오른쪽" })], h("below", 3, { t: "아래" })));
  assert.deepEqual(toc, [
    { id: "left", depth: 0, text: "왼쪽" },
    { id: "right", depth: 0, text: "오른쪽" },
    { id: "below", depth: 1, text: "아래" },
  ]);
  assert.equal(headingId("left"), "h-left");
});
