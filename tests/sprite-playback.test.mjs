// node --test tests/sprite-playback.test.mjs
// Multi-hit sounds outside the pad (sprite-playback.mjs, pure part + spriteize on a fake Sound).
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.document = { createElement: () => ({ canPlayType: () => "" }) };
const {
  BREATH_S, clockHit, clockPlanner, hashString, periodOf, pickSprite, playlistHit, playlistPlanner, seededRandom,
  segmentAt, spriteFlags, spriteize, spritesOf, validSprites
} = await import("../scripts/sprite-playback.mjs");
const { playlistSoundData } = await import("../scripts/drag.mjs");

const MID = "tabletop-audio-soundpads";
// "Shout x4" of the combat pad.
const SHOUT = [
  { offset: 0, duration: 1.862 }, { offset: 1.902, duration: 1.954 },
  { offset: 3.891, duration: 2.354 }, { offset: 6.29, duration: 1.7 }
];

test("validSprites keeps only real segments, as plain objects", () => {
  assert.deepEqual(validSprites([{ offset: 0, duration: 1, x: 1 }, { offset: -1, duration: 1 }, { offset: 2, duration: 0 }, null, { offset: 3 }]),
    [{ offset: 0, duration: 1 }]);
  assert.deepEqual(validSprites(undefined), []);
});

test("pickSprite maps r in [0,1) evenly onto the list and never runs off its end", () => {
  assert.equal(pickSprite(SHOUT, 0), SHOUT[0]);
  assert.equal(pickSprite(SHOUT, 0.26), SHOUT[1]);
  assert.equal(pickSprite(SHOUT, 0.999999), SHOUT[3]);
  assert.equal(pickSprite(SHOUT, 1), SHOUT[3]);
  assert.equal(pickSprite([], 0.5), null);
  assert.ok(SHOUT.includes(pickSprite(SHOUT)));
});

test("the engine's pad pick is the shared pickSprite (no second copy of the pick)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../scripts/engine.mjs", import.meta.url), "utf8");
  assert.match(src, /pickSprite\(layer\.sprites\)/);
  assert.doesNotMatch(src, /sprites\[Math\.floor\(Math\.random/);
});

test("seededRandom is deterministic, in [0,1), and spreads over every hit", () => {
  assert.equal(seededRandom(123, 4), seededRandom(123, 4));
  assert.notEqual(seededRandom(123, 4), seededRandom(123, 5));
  const seen = new Set();
  for (let i = 0; i < 400; i++) {
    const r = seededRandom(987654321, i);
    assert.ok(r >= 0 && r < 1);
    seen.add(pickSprite(SHOUT, r));
  }
  assert.equal(seen.size, 4);
  // Neighbouring hits are unrelated: the next hit repeats the previous one about 1 time in 4, for any seed.
  let same = 0, pairs = 0;
  for (let seed = 1; seed < 300; seed++) {
    for (let i = 0; i < 8; i++) {
      pairs++;
      if (pickSprite(SHOUT, seededRandom(seed * 7919, i)) === pickSprite(SHOUT, seededRandom(seed * 7919, i + 1))) same++;
    }
  }
  assert.ok(Math.abs(same / pairs - 0.25) < 0.04, `same-as-previous ${same / pairs}`);
  // Neighbouring seeds (the hit 0 of two plays) are unrelated too.
  const first = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((s) => pickSprite(SHOUT, seededRandom(s, 0))));
  assert.ok(first.size >= 3);
  // Clock slots of a real date (~1.8e9 s / 2.6 s) stay valid.
  const r = seededRandom(hashString("a.ogg"), 700000000);
  assert.ok(r >= 0 && r < 1);
});

test("dragged data carries the segments + their path, and no fade (a fade would eat the attack)", () => {
  const layer = { id: "bg_30", label: "Shout x4", type: "oneshot", loop: false, gain: 0.6, local: "tabletop-audio/combat/attack_yell_x4a.ogg", sprites: SHOUT };
  const d = playlistSoundData(layer, { loop: true });
  assert.deepEqual(d.flags, { [MID]: { sprites: SHOUT, spritePath: "tabletop-audio/combat/attack_yell_x4a.ogg" } });
  assert.equal(d.fade, 0);
  assert.equal(d.repeat, true);
  // A layer without segments is unchanged (no flags key at all).
  assert.equal("flags" in playlistSoundData({ ...layer, sprites: undefined }), false);
  assert.equal(spriteFlags({ sprites: [] }, "x.ogg"), null);
});

test("spritesOf: only when the flag belongs to the document's current path", () => {
  const flags = { [MID]: { sprites: SHOUT, spritePath: "a.ogg" } };
  assert.deepEqual(spritesOf({ path: "a.ogg", flags }), SHOUT);
  assert.equal(spritesOf({ path: "b.ogg", flags }), null); // path edited later: whole file
  assert.equal(spritesOf({ path: "a.ogg", flags: {} }), null); // earlier drag code: whole file
  assert.equal(spritesOf(null), null);
});

test("segmentAt finds the hit holding a file time", () => {
  assert.equal(segmentAt(SHOUT, 2.5), SHOUT[1]);
  assert.equal(segmentAt(SHOUT, 1.88), null); // in the gap
  assert.equal(segmentAt(SHOUT, NaN), null);
});

test("playlistHit: same seed -> same hits; a resume lands inside the paused hit; later hits keep one period", () => {
  const a = [0, 1, 2, 3].map((i) => playlistHit(SHOUT, 42, i).seg);
  const b = [0, 1, 2, 3].map((i) => playlistHit(SHOUT, 42, i).seg);
  assert.deepEqual(a, b);
  assert.deepEqual(playlistHit(SHOUT, 42, 0, { resumeAt: 4.5 }), { seg: SHOUT[2], within: 4.5 - 3.891, delay: 0 });
  const next = playlistHit(SHOUT, 42, 1, { prev: SHOUT[0] });
  assert.ok(Math.abs(next.delay - (periodOf(SHOUT) - SHOUT[0].duration)) < 1e-9);
  assert.ok(Math.abs(periodOf(SHOUT) - (2.354 + BREATH_S)) < 1e-9);
});

test("clockHit: every client at the same server time gets the same hit; mid-hit joins inside it, else waits", () => {
  const P = periodOf(SHOUT);
  const seed = hashString("tabletop-audio/combat/attack_yell_x4a.ogg");
  const k = 650000000;
  const start = k * P;
  const h = clockHit(SHOUT, seed, start + 0.5);
  assert.equal(h.slot, k);
  assert.equal(h.delay, 0);
  assert.ok(Math.abs(h.within - 0.5) < 1e-6);
  assert.deepEqual(clockHit(SHOUT, seed, start + 0.5).seg, h.seg);
  // At the end of that hit: wait for the next slot.
  const after = clockHit(SHOUT, seed, start + h.seg.duration);
  assert.equal(after.slot, k + 1);
  assert.equal(after.within, 0);
  assert.ok(Math.abs(after.delay - (P - h.seg.duration)) < 1e-5);
});

// --- spriteize on a fake Sound ------------------------------------------------

function fakeSound({ buffer = true } = {}) {
  return {
    buffer: buffer ? {} : null,
    plays: [], events: [], fades: [],
    play(o) { this.plays.push(o); return Promise.resolve(this); },
    fade(v) { this.fades.push(v); },
    dispatchEvent(e) { this.events.push(e.type); return true; }
  };
}

test("a play request becomes ONE hit through Foundry's audio-sprite options", () => {
  const s = spriteize(fakeSound(), playlistPlanner(SHOUT, () => 7));
  s.play({ loop: false, volume: 0.5, fade: 0, offset: undefined });
  const p = s.plays[0];
  const seg = playlistHit(SHOUT, 7, 0).seg;
  assert.equal(p.loop, false);
  assert.equal(p.loopStart, seg.offset);
  assert.equal(p.loopEnd, seg.offset + seg.duration);
  assert.equal(p.offset, seg.offset);
  assert.equal(p.duration, seg.duration);
  assert.equal(p.volume, 0.5);
  // Not looping: the natural end passes through (the playlist stops / moves on as at a file's end).
  s.dispatchEvent(new Event("end"));
  assert.deepEqual(s.events, ["end"]);
  assert.equal(s.plays.length, 1);
});

test("repeat: each natural end starts the next seeded hit at the last volume; turning loop off lets it end", () => {
  const s = spriteize(fakeSound(), playlistPlanner(SHOUT, () => 99));
  s.play({ loop: true, volume: 0.8 });
  assert.equal(s.loop, true); // PlaylistSound#sync compares sound.loop with repeat
  s.fade(0.3); // a volume change while playing
  s.dispatchEvent(new Event("end"));
  assert.deepEqual(s.events, []); // swallowed: the sound keeps "playing"
  assert.equal(s.plays.length, 2);
  const second = s.plays[1];
  assert.equal(second.offset, playlistHit(SHOUT, 99, 1).seg.offset);
  assert.equal(second.volume, 0.3);
  assert.equal(second.fade, 0);
  assert.ok(second.delay > 0 || playlistHit(SHOUT, 99, 0).seg.duration === Math.max(...SHOUT.map((x) => x.duration)));
  s.loop = false;
  s.dispatchEvent(new Event("end"));
  assert.deepEqual(s.events, ["end"]);
  assert.equal(s.plays.length, 2);
  // A new play starts over at hit 0 of the (new) seed.
  s.play({ loop: false });
  assert.equal(s.plays[2].offset, playlistHit(SHOUT, 99, 0).seg.offset);
});

test("other events and streamed files are untouched; spriteize is idempotent", () => {
  const s = spriteize(fakeSound(), playlistPlanner(SHOUT, () => 1));
  s.dispatchEvent(new Event("stop"));
  s.dispatchEvent(new Event("play"));
  assert.deepEqual(s.events, ["stop", "play"]);
  assert.equal(spriteize(s, null), s);
  const streamed = spriteize(fakeSound({ buffer: false }), playlistPlanner(SHOUT, () => 1));
  streamed.play({ loop: true, offset: 3 });
  assert.deepEqual(streamed.plays[0], { loop: true, offset: 3 });
});

test("clock planner (AmbientSound) ignores Foundry's offset and follows the shared clock", () => {
  let now = 1000 * periodOf(SHOUT) + 0.2;
  const s = spriteize(fakeSound(), clockPlanner(SHOUT, 5, () => now));
  s.play({ loop: true, volume: 1, offset: 3.3, fade: 250 });
  const h = clockHit(SHOUT, 5, now);
  assert.equal(s.plays[0].offset, h.seg.offset + h.within);
  assert.equal(s.plays[0].fade, 250);
  now += h.seg.duration - h.within;
  s.dispatchEvent(new Event("end"));
  const n = clockHit(SHOUT, 5, now);
  assert.equal(s.plays[1].offset, n.seg.offset);
  assert.ok(Math.abs(s.plays[1].delay - n.delay) < 1e-9);
});
