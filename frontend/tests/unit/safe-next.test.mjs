// The address to go to after signing in never leaves the site.
import { test } from "node:test";
import assert from "node:assert/strict";
import { safeNext } from "../../src/lib/safe-next.ts";

test("paths on the site are kept", () => {
  assert.equal(safeNext("/e/abc?x=1#c"), "/e/abc?x=1#c");
  assert.equal(safeNext("/me/security"), "/me/security");
});

test("anything that could leave the site is the front page", () => {
  for (const next of [null, undefined, 5, "", "e/abc", "https://evil.example", "//evil.example", "/\\evil.example",
    "/\t/evil.example", "/\n/evil.example", "/\r/evil.example", "/ /evil.example", "/a\\b", "/" + "a".repeat(600)]) {
    assert.equal(safeNext(next), "/", JSON.stringify(next));
  }
});
