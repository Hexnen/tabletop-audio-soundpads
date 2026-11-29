// node --test tests/*.test.mjs
// Wall-clock safety net of a sprite one-shot vs a slowed-down playback rate.
import { test } from "node:test";
import assert from "node:assert/strict";

let timers = [];
globalThis.window = { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {} };
globalThis.document = { createElement: () => ({ canPlayType: () => "" }) };
const { spriteStopGuard } = await import("../scripts/engine.mjs");

// A fake sound whose track position advances `rate` seconds per wall second.
function fakeSound(offset, rate) {
  let wall = 0;
  const s = {
    playing: true, stopped: 0, sourceNode: { playbackRate: { value: rate } },
    get currentTime() { return this.playing ? offset + wall * rate : undefined; },
    stop() { this.playing = false; this.stopped++; }
  };
  const run = () => { const t = timers.shift(); wall += t.ms / 1000; t.fn(); };
  return { s, run, wall: () => wall };
}

test("at 1x it stops at the segment end", () => {
  timers = [];
  const { s, run, wall } = fakeSound(5, 1);
  spriteStopGuard(s, { offset: 5, duration: 2 });
  run();
  assert.equal(s.stopped, 1);
  assert.ok(Math.abs(wall() - 2.05) < 1e-9);
});

test("at 0.72x it waits for the rest of the segment instead of cutting it", () => {
  timers = [];
  const { s, run, wall } = fakeSound(5, 0.72);
  spriteStopGuard(s, { offset: 5, duration: 2 });
  while (timers.length && s.playing) run();
  assert.equal(s.stopped, 1);
  assert.ok(wall() >= 2 / 0.72, `stopped after ${wall()} s`);
  assert.ok(wall() < 2 / 0.72 + 0.2);
});

test("already stopped (by schedule) is left alone", () => {
  timers = [];
  const { s, run } = fakeSound(0, 1);
  spriteStopGuard(s, { offset: 0, duration: 1 });
  s.playing = false;
  run();
  assert.equal(s.stopped, 0);
  assert.equal(timers.length, 0);
});
