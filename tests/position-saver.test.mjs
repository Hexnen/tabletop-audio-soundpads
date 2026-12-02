// node --test tests/*.test.mjs
// The position saver runs only on the mix GM's tab (TTA-3): it can be stopped again (teardown) and started again.
import { test } from "node:test";
import assert from "node:assert/strict";

const intervals = new Set();
let nextId = 1;
globalThis.window = {
  setTimeout: () => nextId++,
  clearTimeout: () => {},
  setInterval: () => { const id = nextId++; intervals.add(id); return id; },
  clearInterval: (id) => intervals.delete(id)
};
globalThis.document = { createElement: () => ({ canPlayType: () => "" }) };
globalThis.game = { user: { isGM: true } };
const { SoundPadEngine } = await import("../scripts/engine.mjs");

test("startPositionSaver is idempotent and stopPositionSaver tears it down", () => {
  const eng = new SoundPadEngine();
  eng.startPositionSaver();
  eng.startPositionSaver();
  assert.equal(intervals.size, 1);
  assert.ok(eng.positionSaverRunning);
  eng.stopPositionSaver();
  assert.equal(intervals.size, 0);
  assert.ok(!eng.positionSaverRunning);
  eng.stopPositionSaver(); // no-op
  eng.startPositionSaver(); // role regained
  assert.equal(intervals.size, 1);
  eng.stopPositionSaver();
});

test("a player never starts the position saver", () => {
  globalThis.game.user.isGM = false;
  const eng = new SoundPadEngine();
  eng.startPositionSaver();
  assert.ok(!eng.positionSaverRunning);
  globalThis.game.user.isGM = true;
});
