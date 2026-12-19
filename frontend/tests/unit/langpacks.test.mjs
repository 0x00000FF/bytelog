// Language packs: keys, merging with fallback (own → base → Korean), plural messages kept whole,
// placeholder checks, picking a pack for the browser's language, and the API's copy of the
// built-in packs being up to date.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { MESSAGES } from "../../src/i18n/messages/index.ts";
import {
  catalogJson, composeMessages, flatten, keyOf, looksLikeMarkup, mergeLayers, pathOf, placeholders, placeholdersMatch,
  pluralParents, referenceFor, unflatten,
} from "../../src/i18n/packs.ts";
import { matchPack, pickLocale } from "../../src/i18n/config.ts";

const PLURAL = pluralParents([MESSAGES.ko, MESSAGES.en, MESSAGES.ja]);
const pack = (code, base, builtin = false) => ({ code, name: code, dir: "ltr", base, builtin });

test("keys keep the dots of error codes", () => {
  const flat = flatten({ common: { save: "S" }, errors: { "entry.title_too_long": "T {0}" }, f: { "#DIV/0!": "D" }, x: undefined, n: 5 });
  assert.deepEqual([...flat.keys()].map(pathOf), [["common", "save"], ["errors", "entry.title_too_long"], ["f", "#DIV/0!"]]);
  assert.equal(unflatten(flat).errors["entry.title_too_long"], "T {0}");
  assert.equal(keyOf(["a", "b.c"]).split("\u001f").length, 2);
});

test("a pack falls back to its base pack, then Korean", () => {
  const m = composeMessages({
    code: "fr", builtin: false,
    messages: { common: { save: "Enregistrer" }, entry: { replies: { other: "{n} réponses" } } },
    fallbacks: [{ code: "en", messages: { common: { cancel: "Never mind" } } }, { code: "ko", messages: {} }],
  }, MESSAGES, PLURAL);
  assert.equal(m.common.save, "Enregistrer");
  assert.equal(m.common.cancel, "Never mind");            // the base pack, with the admin's change
  assert.equal(m.common.close, MESSAGES.en.common.close);  // the base pack as shipped
  // Every key is there: nothing renders undefined.
  for (const key of flatten(MESSAGES.ko).keys()) assert.ok(flatten(m).has(key), key);
});

test("plural messages come whole from one pack", () => {
  const plural = new Set([keyOf(["e", "replies"])]);
  const merged = mergeLayers([
    flatten({ e: { replies: { other: "{n} réponses" } } }),
    flatten({ e: { replies: { other: "{n} replies", one: "1 reply" } }, c: { x: "X" } }),
  ], plural);
  assert.equal(merged.get(keyOf(["e", "replies", "other"])), "{n} réponses");
  assert.equal(merged.has(keyOf(["e", "replies", "one"])), false);
  assert.equal(merged.get(keyOf(["c", "x"])), "X");
  assert.ok(PLURAL.size > 0);
  // A plural form the reference lacks is checked against its "other" form.
  const ref = new Map([[keyOf(["e", "replies", "other"]), "{n} replies"]]);
  assert.equal(referenceFor(keyOf(["e", "replies", "one"]), ref, plural), "{n} replies");
});

test("built-in packs show the admin's changes over the shipped texts", () => {
  const m = composeMessages({ code: "ko", builtin: true, messages: { nav: { login: "들어가기" } }, fallbacks: [] }, MESSAGES, PLURAL);
  assert.equal(m.nav.login, "들어가기");
  assert.equal(m.nav.logout, MESSAGES.ko.nav.logout);
});

test("placeholders must match the reference", () => {
  assert.deepEqual([...placeholders("{0} of {total} {0}")], ["0", "total"]);
  assert.ok(placeholdersMatch("{a} and {b}", "{b} et {a}"));
  assert.ok(!placeholdersMatch("{lang}에서 번역됨", "Traduit de {langue}"));
  assert.ok(!placeholdersMatch("{0}자 이하", "trop long"));
  assert.ok(placeholdersMatch("no placeholders", "{ not one } {}"));
  assert.ok(placeholdersMatch("{n} replies", "1 reply", true));
  assert.ok(!placeholdersMatch("{n} replies", "1 reply", false));
  assert.ok(looksLikeMarkup("<b>x</b>") && !looksLikeMarkup("a < b"));
});

test("the browser's language picks a pack that is on", () => {
  const packs = [pack("ko", "ko", true), pack("en", "en", true), pack("zh-Hant", "en"), pack("fr", "en")];
  assert.equal(pickLocale(undefined, "fr-FR,fr;q=0.9,en;q=0.8", packs), "fr");
  assert.equal(pickLocale(undefined, "zh-TW", packs), "zh-Hant");
  assert.equal(pickLocale(undefined, "en-GB", packs), "en");
  assert.equal(pickLocale(undefined, "de-DE, ja;q=0.5", packs, "ko"), "ko");
  assert.equal(pickLocale("FR", null, packs), "fr");               // the cookie, whatever its case
  assert.equal(pickLocale("ja", "en", packs), "en");               // a pack that is off: ignored
  assert.equal(pickLocale(undefined, null, [pack("en", "en", true)], "ko"), "en");
  assert.equal(matchPack("zh-Hant-HK", packs)?.code, "zh-Hant");
});

test("the API's copy of the built-in packs is up to date (npm run langpack:catalog)", () => {
  const file = new URL("../../../backend/Bytelog.Api/Langpacks/builtin-messages.json", import.meta.url);
  if (!existsSync(file)) return;   // the frontend on its own (its Docker build)
  assert.equal(readFileSync(file, "utf8"), catalogJson(MESSAGES));
});
