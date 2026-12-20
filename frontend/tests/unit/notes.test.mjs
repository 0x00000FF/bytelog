// Side notes on spans of text: kept through the editor, cleaned from untrusted documents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { docToNode, nodeToDoc, sanitizeInlines } from "../../src/components/editor/convert.ts";
import { sanitizeDoc } from "../../src/lib/doc/sanitize.ts";
import { cleanNote, MAX_NOTE_LENGTH } from "../../src/lib/doc/schema.ts";

const para = (...text) => ({ v: 1, rows: [{ id: "r1", blocks: [{ id: "p1", type: "paragraph", text }] }], refs: [] });

test("a note survives the editor round trip, also across marks and links", () => {
  const doc = para(
    { t: "앞 " },
    { t: "주석 붙은 ", note: "곁말" },
    { t: "굵은 말", b: true, note: "곁말" },
    { t: "링크", href: "https://example.com/", note: "다른 곁말" },
    { t: " 뒤" },
  );
  assert.deepEqual(nodeToDoc(docToNode(doc)), doc);
});

test("notes are one line, trimmed, and dropped when empty or too long", () => {
  assert.equal(cleanNote("  한 줄\n둘째\t줄  "), "한 줄 둘째 줄");
  assert.equal(cleanNote(" \n "), null);
  assert.equal(cleanNote("가".repeat(MAX_NOTE_LENGTH)), "가".repeat(MAX_NOTE_LENGTH));
  assert.equal(cleanNote("가".repeat(MAX_NOTE_LENGTH + 1)), null);
  assert.deepEqual(sanitizeInlines([{ t: "a", note: " x\ny " }, { t: "b", note: "  " }, { t: "c", note: 3 }]),
    [{ t: "a", note: "x y" }, { t: "b" }, { t: "c" }]);
});

test("an untrusted document keeps only clean notes", () => {
  const out = sanitizeDoc(para({ t: "a", note: "좋은\n곁말" }, { t: "b", note: "x".repeat(MAX_NOTE_LENGTH + 1) }, { t: "c", note: { evil: 1 } }));
  assert.deepEqual(out.rows[0].blocks[0].text, [{ t: "a", note: "좋은 곁말" }, { t: "b" }, { t: "c" }]);
});

