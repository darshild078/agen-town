import assert from "node:assert/strict";
import { test } from "node:test";
import { skyAt } from "./sky.ts";

test("the sky follows the clock", () => {
  assert.equal(skyAt(12).day, 1);
  assert.equal(skyAt(0).day, 0);
  assert.equal(skyAt(23).day, 0);
  assert.ok(skyAt(18.75).dusk > 0.9);
  // Night stays light enough to see who is where.
  assert.ok(skyAt(2).sun > 0.5 && skyAt(2).fill > 0.5);
  assert.match(skyAt(18).background, /^radial-gradient\(.*#[0-9a-f]{6} 100%\)$/);
});
