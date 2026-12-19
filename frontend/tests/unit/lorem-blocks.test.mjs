// Placeholder text as blocks (components/editor/lorem-blocks.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loremBlocks, loremPreview } from "../../src/components/editor/lorem-blocks.ts";

/** A deterministic random function (mulberry32). */
const seeded = (seed) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const text = (runs) => runs.map((x) => x.t ?? "").join("");
const HANGUL = /[\uac00-\ud7a3]/;

test("ko paragraphs: one paragraph block per paragraph, Hangul, cut respected", () => {
  const blocks = loremBlocks({ lang: "ko", count: 4, length: "short", form: "paragraphs", cut: 0 }, seeded(1));
  assert.equal(blocks.length, 4);
  for (const b of blocks) { assert.equal(b.type, "paragraph"); assert.match(text(b.text), HANGUL); }
  const cut = loremBlocks({ lang: "ko", count: 2, length: "long", form: "paragraphs", cut: 30 }, seeded(2));
  for (const b of cut) assert.ok(text(b.text).length <= 30);
});

test("ko table: header row plus data rows, equal columns, plain cells", () => {
  const [t] = loremBlocks({ lang: "ko", count: 3, length: "medium", form: "table", cut: 0, columns: 4 }, seeded(3));
  assert.equal(t.type, "table");
  assert.equal(t.headerRows, 1);
  assert.equal(t.cells.length, 4);
  for (const row of t.cells) { assert.equal(row.length, 4); for (const c of row) assert.ok(c && Array.isArray(c.text) && !c.formula); }
});

test("ko lists and definitions", () => {
  const [ul] = loremBlocks({ lang: "ko", count: 5, length: "short", form: "list", cut: 0 }, seeded(4));
  assert.equal(ul.type, "list"); assert.equal(ul.ordered, false); assert.equal(ul.items.length, 5);
  const [ol] = loremBlocks({ lang: "ko", count: 2, length: "short", form: "ordered", cut: 0 }, seeded(5));
  assert.equal(ol.ordered, true); assert.equal(ol.items.length, 2);
  const [dl] = loremBlocks({ lang: "ko", count: 3, length: "short", form: "definitions", cut: 0 }, seeded(6));
  assert.equal(dl.type, "list"); assert.equal(dl.ordered, false);
  for (const item of dl.items) {
    assert.equal(item[0].b, true);
    assert.ok(item[1].t.startsWith(" — "));
    assert.equal(item[1].b, undefined);
  }
});

test("ja: words, sentences and paragraphs (with the sample opener)", () => {
  const [words] = loremBlocks({ lang: "ja", mode: "words", count: 12, sample: false }, seeded(7));
  assert.equal(words.type, "paragraph");
  assert.equal(text(words.text).split(" ").length, 12);
  const sentences = loremBlocks({ lang: "ja", mode: "sentences", count: 3, sample: false }, seeded(8));
  assert.equal(sentences.length, 1);
  assert.equal(text(sentences[0].text).split(".").length - 1, 3);
  const paras = loremBlocks({ lang: "ja", mode: "paragraphs", count: 2, sample: true }, seeded(9));
  assert.equal(paras.length, 3);
});

test("zh: a level-2 heading, then paragraphs adding up to about the length", () => {
  for (const length of [100, 300, 1000]) {
    const [h, ...rest] = loremBlocks({ lang: "zh", length }, seeded(length));
    assert.equal(h.type, "heading"); assert.equal(h.level, 2);
    assert.ok(rest.length >= 1 && rest.every((b) => b.type === "paragraph"));
    const total = rest.reduce((n, b) => n + text(b.text).length, 0);
    assert.ok(Math.abs(total - length) <= length * 0.1 + 10, `${length}: ${total}`);
  }
});

test("en: classic opening", () => {
  const blocks = loremBlocks({ lang: "en", count: 2 }, seeded(10));
  assert.equal(blocks.length, 2);
  assert.ok(text(blocks[0].text).startsWith("Lorem ipsum dolor sit amet"));
});

test("ids are unique and counts are clamped", () => {
  const blocks = loremBlocks({ lang: "ko", count: 50, length: "short", form: "paragraphs", cut: 0 }, seeded(11));
  assert.equal(blocks.length, 10);
  const all = [...blocks, ...loremBlocks({ lang: "en", count: 10 }, seeded(12))];
  assert.equal(new Set(all.map((b) => b.id)).size, all.length);
});

test("preview: plain text, cut with an ellipsis", () => {
  const blocks = loremBlocks({ lang: "en", count: 5 }, seeded(13));
  const p = loremPreview(blocks, 50);
  assert.equal(p.length, 51);
  assert.ok(p.endsWith("…"));
  const [t] = loremBlocks({ lang: "ko", count: 1, length: "short", form: "table", cut: 0 }, seeded(14));
  assert.ok(loremPreview([t], 1000).includes(" | "));
});
