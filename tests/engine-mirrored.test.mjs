// node --test tests/*.test.mjs
// Mirrored repeaters (owner = the GM who started them) vs this client's own mix.
import { test } from "node:test";
import assert from "node:assert/strict";

const cleared = new Set();
let nextId = 1;
globalThis.window = {
  setTimeout: () => nextId++, // never fires: only scheduling/clearing is tested
  clearTimeout: (id) => cleared.add(id)
};
globalThis.document = { createElement: () => ({ canPlayType: () => "" }) };
const { SoundPadEngine } = await import("../scripts/engine.mjs");

function setup() {
  const eng = new SoundPadEngine();
  eng.setRepeat("pad", { id: "own" }, 10);
  eng.setRepeat("pad", { id: "a" }, 10, { owner: "gmA" });
  eng.setRepeat("pad", { id: "b" }, 10, { owner: "gmB" });
  return eng;
}
const ids = (eng) => eng.repeaterList().map((r) => r.layer.id).sort();

test("stopManual(owner) drops only that GM's mirrored repeaters", () => {
  const eng = setup();
  eng.stopManual("gmA");
  assert.deepEqual(ids(eng), ["b", "own"]);
});

test("stopMirrored drops every mirrored repeater and keeps this client's own", () => {
  const eng = setup();
  eng.stopMirrored();
  assert.deepEqual(ids(eng), ["own"]);
  assert.ok(eng.isRepeating("pad", "own"));
  assert.ok(!eng.isRepeating("pad", "a") && !eng.isRepeating("pad", "b"));
});

test("stopMirrored with nothing mirrored is a no-op", () => {
  const eng = new SoundPadEngine();
  eng.setRepeat("pad", { id: "own" }, 10);
  eng.stopMirrored();
  assert.deepEqual(ids(eng), ["own"]);
});

test("clearRepeatsOfTab drops only the repeaters that tab of that GM started", () => {
  const eng = new SoundPadEngine();
  eng.setRepeat("pad", { id: "own" }, 10);
  eng.setRepeat("pad", { id: "t1" }, 10, { owner: "gmA", tab: "T1" });
  eng.setRepeat("pad", { id: "t2" }, 10, { owner: "gmA", tab: "T2" });
  eng.setRepeat("pad", { id: "b1" }, 10, { owner: "gmB", tab: "T1" });
  eng.clearRepeatsOfTab("gmA", "T1");
  assert.deepEqual(ids(eng), ["b1", "own", "t2"]);
  eng.clearRepeatsOfTab("gmA", undefined); // no tab: nothing
  assert.deepEqual(ids(eng), ["b1", "own", "t2"]);
});
