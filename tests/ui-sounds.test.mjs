// node --test tests/ui-sounds.test.mjs
// api.ui (ui-sounds.mjs): the leading-silence and loudness measures, the gain rule, the def normaliser, the variant pick, and the
// registration: a missing pack leaves its cue out, the owner shows as a registered partner with its own world switch, and a switched
// off owner plays nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const hooks = [];
const settings = new Map();
const modules = new Map([["tabletop-audio-soundpads", { id: "tabletop-audio-soundpads", active: true }], ["sounds", { id: "sounds", active: false }]]);
globalThis.fetch = async (url) => ({ ok: !String(url).includes("not-installed") });
const listeners = new Map();
const fire = (name, ...a) => { for (const fn of listeners.get(name) ?? []) fn(...a); };
globalThis.Hooks = { once: () => {}, on: (name, fn) => { (listeners.get(name) ?? listeners.set(name, []).get(name)).push(fn); }, callAll: (name, ...a) => { hooks.push([name, ...a]); fire(name, ...a); } };
globalThis.game = {
  ready: true,
  audio: { locked: true, unlock: new Promise(() => {}) },
  settings: { get: (m, k) => { if (!settings.has(`${m}.${k}`)) throw new Error("not registered"); return settings.get(`${m}.${k}`); } },
  modules: { get: (id) => modules.get(id) }
};

const U = await import("../scripts/ui-sounds.mjs");
const I = await import("../scripts/integrations.mjs");
const { partnerRows, PARTNERS } = await import("../scripts/integration-rows.mjs");

const SR = 1000;
const tone = (silent, loud, amp = 0.5) => Float32Array.from({ length: silent + loud }, (_, i) => (i < silent ? 0.0001 : amp * (i % 2 ? 1 : -1)));

test("leadIn: skips the leading silence, keeps a short pre-roll, any channel counts", () => {
  const { offset, peak } = U.leadIn([tone(300, 200)], SR, { preRollMs: 15 });
  assert.equal(peak, 0.5);
  assert.ok(Math.abs(offset - 0.285) < 1e-9, `offset ${offset}`);
  // the right channel starts earlier: that wins
  const r = U.leadIn([tone(300, 200), tone(100, 400)], SR, { preRollMs: 0 });
  assert.ok(Math.abs(r.offset - 0.1) < 1e-9);
  // no pre-roll before the file's start; pure silence = 0
  assert.equal(U.leadIn([tone(5, 100)], SR).offset, 0);
  assert.deepEqual(U.leadIn([new Float32Array(100)], SR), { offset: 0, peak: 0 });
});

test("attackDb: the RMS of the window after the start", () => {
  assert.ok(Math.abs(U.attackDb([tone(300, 300)], SR, 0.3) - 20 * Math.log10(0.5)) < 0.01);
  assert.ok(U.attackDb([tone(300, 300)], SR, 0) < -40);
});

test("gainFor: level against the measure, a multiplier, capped at 1", () => {
  assert.ok(Math.abs(U.gainFor({ level: -36, rmsDb: -26 }) - 10 ** (-10 / 20)) < 1e-9);
  assert.ok(Math.abs(U.gainFor({ level: -36, rmsDb: -26, gain: 0.5 }) - 0.5 * 10 ** (-0.5)) < 1e-9);
  assert.equal(U.gainFor({ level: -10, rmsDb: -40 }), 1);
  assert.equal(U.gainFor({ gain: 0.3 }), 0.3);
  assert.equal(U.gainFor({ gain: -1 }), 0);
});

test("normalizeDef: paths inside the pack module, defaults, bad defs dropped", () => {
  const d = U.normalizeDef({ module: "sounds", files: ["/assets/a.ogg", "assets/b.ogg"], level: -30 });
  assert.deepEqual(d.srcs, ["modules/sounds/assets/a.ogg", "modules/sounds/assets/b.ogg"]);
  assert.equal(d.level, -30); assert.equal(d.gain, 1); assert.equal(d.minGapMs, 60); assert.equal(d.voices, 3); assert.equal(d.lead, true); assert.equal(d.duration, null);
  assert.equal(U.normalizeDef({ module: "sounds", files: "x.ogg", lead: false }).lead, false);
  assert.equal(U.normalizeDef({ files: ["x.ogg"] }), null);
  assert.equal(U.normalizeDef({ module: "sounds", files: [] }), null);
});

test("pickVariant: never the last one twice when there is a choice", () => {
  for (let k = 0; k < 50; k++) { const r = k / 50; assert.notEqual(U.pickVariant(4, 2, () => r), 2); }
  assert.equal(U.pickVariant(1, 0), 0);
  for (let k = 0; k < 50; k++) { const i = U.pickVariant(3, -1, () => k / 50); assert.ok(i >= 0 && i < 3); }
});

test("register: a missing pack leaves its cue silent; the owner is a partner with a world switch; off = no play", async () => {
  const set = U.UI.register("some-system-module", {
    tab: { module: "sounds", files: ["assets/actions/page-flip/page-flip-01.ogg"] },
    hit: { module: "not-installed", files: ["x.ogg"] }
  }, { name: "Some system: sheet sounds" });
  assert.equal(U.UI.v, 2);      // 2 = 1 + areas (the click dispatcher, ui-press.mjs)
  assert.equal(typeof set.area, "function");
  await new Promise((r) => setTimeout(r, 50));      // the probe of the module that is not on the server (a HEAD that fails here)
  assert.equal(set.has("hit"), false);
  assert.equal(set.has("tab"), true);
  // the registered partner, after the written ones, with its own switch words
  const p = I.registeredPartners().find((x) => x.id === "some-system-module");
  assert.equal(p.key, "ui:some-system-module");
  assert.ok(hooks.some(([n, keys]) => n === "tabletopAudioIntegrationsChanged" && keys.includes("ui:some-system-module")));
  const rows = partnerRows({ state: () => "active", on: (k) => k !== "ui:some-system-module", registered: I.registeredPartners() });
  assert.deepEqual(rows.slice(0, PARTNERS.length).map((r) => r.id), PARTNERS.map((x) => x.id));
  const row = rows.find((r) => r.id === "some-system-module");
  assert.equal(row.name, "Some system: sheet sounds");
  assert.equal(row.switchHint, "TAS.Info.Switch.ui");
  assert.equal(row.use, "TAS.Info.Partner.ui");
  assert.equal(row.on, false);
  assert.equal(row.module, "some-system-module", "the owner is its module unless about.module says another");
  // a second owner of the same module (its own switch): the row's status comes from about.module
  U.UI.register("some-system-module-ui", {}, { module: "some-system-module", name: "Some system: its windows" });
  const rows2 = partnerRows({ state: (id) => (id === "some-system-module" ? "active" : "missing"), on: () => true, registered: I.registeredPartners() });
  const r2 = rows2.find((r) => r.id === "some-system-module-ui");
  assert.equal(r2.key, "ui:some-system-module-ui");
  assert.equal(r2.state, "active");
  // locked audio: nothing plays (and nothing throws)
  assert.equal(set.play("tab"), false);
  assert.equal(U.UI.play("some-system-module.tab"), false);
  // switched off by the GM
  settings.set("tabletop-audio-soundpads.integrations", { "ui:some-system-module": false });
  fire("tabletopAudioIntegrationsChanged", ["ui:some-system-module"]);      // module.mjs's onChange, on every client: the cache is dropped
  assert.equal(set.on(), false);
  settings.delete("tabletop-audio-soundpads.integrations");
  fire("tabletopAudioIntegrationsChanged", ["ui:some-system-module"]);
  assert.equal(set.on(), true);
});

test("the switch words exist in en and pl", () => {
  for (const lang of ["en", "pl"]) {
    const d = JSON.parse(readFileSync(new URL(`../lang/${lang}.json`, import.meta.url), "utf8"));
    assert.ok(d["TAS.Info.Partner.ui"] && d["TAS.Info.Switch.ui"], lang);
  }
});

test("per-cue volume: a multiplier of the default, 1 is not stored, clamped 0..2", () => {
  assert.equal(U.volumeOf({}, "a.tab"), 1);
  assert.equal(U.volumeOf({ "a.tab": 0.5 }, "a.tab"), 0.5);
  assert.equal(U.volumeOf({ "a.tab": 9 }, "a.tab"), U.VOLUME_MAX);
  assert.equal(U.volumeOf({ "a.tab": "x" }, "a.tab"), 1);
  const s0 = { "a.btn": 0.3 };
  const s1 = U.withVolume(s0, "a.tab", 1.4);
  assert.deepEqual(s1, { "a.btn": 0.3, "a.tab": 1.4 });
  assert.deepEqual(s0, { "a.btn": 0.3 }, "never mutates");
  assert.deepEqual(U.withVolume(s1, "a.tab", 1), { "a.btn": 0.3 }, "back to 100% removes the entry");
  assert.equal(U.withVolume({}, "a.tab", -3)["a.tab"], 0);
});

test("uiCueRows: one slider row per cue of the owner, its label, the user's percent; partnerRows carries them", () => {
  U.UI.register("vol-owner", { tab: { module: "sounds", files: ["t.ogg"], label: "Tab" }, drop: { module: "sounds", files: ["d.ogg"] } }, { name: "Vol owner" });
  settings.set("tabletop-audio-soundpads.uiVolumes", { "vol-owner.drop": 0.55 });
  const rows = U.uiCueRows("vol-owner");
  assert.deepEqual(rows.map((r) => [r.name, r.label, r.pct, r.isDefault]), [["vol-owner.tab", "Tab", 100, true], ["vol-owner.drop", "drop", 55, false]]);
  assert.equal(U.UI.volume("vol-owner.drop"), 0.55);
  const prow = partnerRows({ state: () => "active", on: () => true, registered: I.registeredPartners(), cues: (p) => (p.key.startsWith(I.UI_KEY) ? U.uiCueRows(p.id) : null) })
    .find((r) => r.id === "vol-owner");
  assert.equal(prow.cues.length, 2);
  assert.equal(partnerRows({ state: () => "active", on: () => true })[0].cues, null, "a written partner has no cue rows");
  settings.delete("tabletop-audio-soundpads.uiVolumes");
});

test("the gear template has the sliders, their keys exist in en and pl", () => {
  const hbs = readFileSync(new URL("../templates/gear.hbs", import.meta.url), "utf8");
  assert.match(hbs, /class="tas-cue-range"/);
  assert.match(hbs, /data-action="cueReset"/);
  for (const lang of ["en", "pl"]) {
    const d = JSON.parse(readFileSync(new URL(`../lang/${lang}.json`, import.meta.url), "utf8"));
    for (const k of ["TAS.Info.CueVolumes", "TAS.Info.CueVolumesTip", "TAS.Info.CueReset"]) assert.ok(d[k], `${lang} ${k}`);
  }
});
