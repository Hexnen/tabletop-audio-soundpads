// node --test tests/*.test.mjs
// The local mix service (api.local) on a fake game.audio: layers resolve to local files, beds start / ramp / stop, one-shots are
// limited by priority, a late one-shot skips into its file, nothing plays before the audio unlock, close() ends everything.
import { test } from "node:test";
import assert from "node:assert/strict";

class FakeSound {
  constructor(o) { Object.assign(this, o); this.playing = false; this.failed = false; this.duration = 16; this.gain = { value: 0 }; this.plays = []; this.fades = []; this.l = {}; }
  async load() { if ( /bad/.test(this.src) ) this.failed = true; }
  async play(opts) { this.playing = true; this.plays.push(opts); this.gain.value = opts.volume; }
  fade(v, { duration }) { this.fades.push([v, duration]); this.gain.value = v; }
  stop(o) { this.playing = false; this.stopped = o ?? {}; (this.l.stop ?? []).forEach((f) => f()); }
  schedule() {}
  addEventListener(k, f) { (this.l[k] ??= []).push(f); }
}
const made = [];
globalThis.game = {
  audio: { locked: false, environment: "ENV", music: "MUS", create: (o) => { const s = new FakeSound(o); made.push(s); return s; }, buffers: { getBuffer: () => null } },
  modules: new Map()
};
const { createLocalApi, contextOf, makeSound, setFiltersGate, closeAllMixes } = await import("../scripts/local-mix.mjs");
const PADS = { darkforest: { layers: [{ id: "bg_3", label: "Light Rain", gain: 0.4, local: "tabletop-audio/darkforest/rain.ogg" }, { id: "bg_9", label: "Remote only" }] } };
const api = createLocalApi({ getPad: async (id) => PADS[id] ?? null, localSrc: (l) => l.local ?? null });
const tick = () => new Promise((r) => setTimeout(r, 5));

test("v1 surface, frozen", () => {
  assert.equal(api.v, 1);
  assert.ok(Object.isFrozen(api));
  assert.equal(contextOf("music"), "MUS");
  assert.equal(contextOf(), "ENV");
});

test("layer(): the local file and the pad's gain, null without a local copy / pad / layer", async () => {
  assert.deepEqual(await api.layer("darkforest", "bg_3"), { src: "tabletop-audio/darkforest/rain.ogg", label: "Light Rain", gain: 0.4, loop: true, type: undefined, sprites: null });
  assert.equal(await api.layer("darkforest", "bg_9"), null);
  assert.equal(await api.layer("nope", "bg_3"), null);
  assert.equal(await api.layer("darkforest", "zz"), null);
});

test("a bed starts looping at its offset from volume 0, ramps, fades to 0, closes", async () => {
  const m = api.mix("t", {});
  const b = m.bed("rain", "a.ogg", { offset: 20 });
  assert.equal(m.bed("rain", "other.ogg"), b, "one bed per id");
  b.to(0); await tick();
  assert.equal(b.sound, null, "gain 0: nothing made");
  b.to(0.5, 300); await tick();
  const s = b.sound;
  assert.deepEqual(s.plays[0], { loop: true, volume: 0, offset: 4 });
  assert.deepEqual(s.fades.at(-1), [0.5, 300]);
  b.to(0.2, 250); assert.deepEqual(s.fades.at(-1), [0.2, 250]);
  b.to(0, 250); assert.deepEqual(s.fades.at(-1), [0, 250]); assert.ok(s.playing, "kept for a while at 0");
  assert.equal(api.mixes().some((x) => x.owner === "t"), true);
  m.close(500);
  assert.equal(s.playing, false); assert.deepEqual(s.stopped, { fade: 500 });
  assert.equal(api.mixes().some((x) => x.owner === "t"), false);
});

test("one-shots: limit by priority, late start skips into the file, locked audio plays nothing", async () => {
  const m = api.mix("shots", { maxShots: 2 });
  assert.equal(await m.shot("far1.ogg", { prio: 1 }), true);
  assert.equal(await m.shot("far2.ogg", { prio: 1 }), true);
  assert.equal(await m.shot("far3.ogg", { prio: 1 }), false, "same prio, full: dropped");
  const far1 = made.find((s) => s.src === "far1.ogg");
  assert.equal(await m.shot("close.ogg", { prio: 3 }), true, "higher prio cuts the lowest oldest");
  assert.equal(far1.playing, false);
  assert.deepEqual(m.stats().shots.map((x) => x.key).sort(), ["close.ogg", "far2.ogg"]);
  const late = api.mix("late", {});
  await late.shot("roll.ogg", { delay: -3000, offset: 1, duration: 10 });
  const p = made.find((s) => s.src === "roll.ogg").plays[0];
  assert.ok(p.offset >= 4 && p.offset < 4.1, `late 3 s: offset 1 + 3 (${p.offset})`);
  assert.ok(p.duration <= 7 && p.duration > 6.9);
  assert.equal(await late.shot("gone.ogg", { delay: -20000 }), false, "nothing of it left");
  const ahead = api.mix("ahead", {});
  await ahead.shot("next.ogg", { delay: 1500 });
  assert.ok(Math.abs(made.find((s) => s.src === "next.ogg").plays[0].delay - 1.5) < 0.05, "scheduled ahead on the audio clock");
  assert.equal(await ahead.shot("bad.ogg"), false, "a file that fails to load");
  game.audio.locked = true;
  assert.equal(await ahead.shot("x.ogg"), false, "locked: dropped");
  game.audio.locked = false;
  for ( const x of [m, late, ahead] ) x.close(0);
});

test("cut(key): a playing one-shot is stopped with a fade, now or later", async () => {
  const m = api.mix("cut", {});
  await m.shot("c1.ogg", { key: "k1" }); await m.shot("c2.ogg", { key: "k2" });
  const s1 = made.find((s) => s.src === "c1.ogg"), s2 = made.find((s) => s.src === "c2.ogg");
  assert.equal(m.cut("k1", { fade: 250 }), true);
  assert.equal(s1.playing, false); assert.deepEqual(s1.stopped, { fade: 250 });
  assert.equal(m.cut("k2", { delay: 20 }), true);
  assert.equal(s2.playing, true, "not yet");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(s2.playing, false);
  assert.equal(m.cut("none"), false);
  m.close(0);
});

test("Sound Filters hookup follows the owner's switch (setFiltersGate)", async () => {
  const attached = [];
  game.modules.set("moinens-sound-filters", { active: true, api: { attachGlobal: (s) => attached.push(s.src) } });
  try {
    await makeSound("a.ogg", "ENV");
    setFiltersGate(() => false);
    await makeSound("b.ogg", "ENV");
    setFiltersGate(() => true);
    await makeSound("c.ogg", "ENV");
    setFiltersGate(null); // unset = on
    await makeSound("d.ogg", "ENV");
    assert.deepEqual(attached, ["a.ogg", "c.ogg", "d.ogg"]);
  } finally {
    game.modules.delete("moinens-sound-filters");
    setFiltersGate(null);
  }
});

test("closeAllMixes: the service switched off ends every caller's mix", async () => {
  const m1 = api.mix("weather"), m2 = api.mix("other");
  const bed = m1.bed("rain", "tabletop-audio/rain.ogg");
  bed.to(0.5, 100);
  await tick(); await tick();
  assert.ok(bed.sound?.playing);
  assert.ok(api.mixes().some((x) => x.owner === "weather"));
  closeAllMixes(200);
  assert.equal(bed.sound.playing, false);
  assert.equal(m1.dead, true);
  assert.equal(m2.dead, true);
  assert.equal(api.mixes().length, 0);
  assert.equal(await m1.shot("x.ogg"), false); // a caller still holding its Mix gets silence, not an error
});
