// node --test tests/integrations.test.mjs
// The gear's switches (integrations.mjs), the help/gear rows (integration-rows.mjs), a pack's status (packs.mjs packState),
// a switched-off pack leaving the tabs (availableSources), and every i18n key the two windows use existing in en + pl.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const settings = new Map();
const modules = new Map();
globalThis.game = {
  settings: { get: (m, k) => { if (!settings.has(`${m}.${k}`)) throw new Error("not registered"); return settings.get(`${m}.${k}`); } },
  modules: { get: (id) => modules.get(id) }
};

const I = await import("../scripts/integrations.mjs");
const { PACK_SOURCES, packState, availableSources, sourceById } = await import("../scripts/packs.mjs");
const { PARTNERS, packRows, partnerRows, ttaSummary, statusKey } = await import("../scripts/integration-rows.mjs");

test("isOn: everything is on unless stored as false", () => {
  assert.equal(I.isOn({}, "pack:psfx"), true);
  assert.equal(I.isOn(null, "localApi"), true);
  assert.equal(I.isOn(undefined, "localApi"), true);
  assert.equal(I.isOn({ "pack:psfx": false }, "pack:psfx"), false);
  assert.equal(I.isOn({ "pack:psfx": false }, "pack:gab"), true);
  assert.equal(I.isOn({ localApi: true }, "localApi"), true);
});

test("withSwitch stores only offs and never mutates", () => {
  const a = {};
  const b = I.withSwitch(a, "pack:psfx", false);
  assert.deepEqual(a, {});
  assert.deepEqual(b, { "pack:psfx": false });
  const c = I.withSwitch(b, "localApi", false);
  assert.deepEqual(c, { "pack:psfx": false, localApi: false });
  assert.deepEqual(I.withSwitch(c, "pack:psfx", true), { localApi: false });
  assert.deepEqual(I.withSwitch(null, "x", true), {});
});

test("changedKeys reports only real flips", () => {
  assert.deepEqual(I.changedKeys({}, { localApi: false }), ["localApi"]);
  assert.deepEqual(I.changedKeys({ localApi: false }, {}), ["localApi"]);
  assert.deepEqual(I.changedKeys({ localApi: false }, { localApi: false }), []);
  assert.deepEqual(I.changedKeys({}, { localApi: true }), []);
  assert.deepEqual(I.changedKeys(null, { "pack:a": false, "pack:b": false }).sort(), ["pack:a", "pack:b"]);
});

test("switchList: one per pack (world), the services (world), channel icons (client)", () => {
  const list = I.switchList(PACK_SOURCES);
  assert.equal(list.filter((s) => s.kind === "pack").length, PACK_SOURCES.length);
  assert.ok(list.every((s) => s.kind === "client" ? s.scope === "client" : s.scope === "world"));
  assert.deepEqual(list.filter((s) => s.kind !== "pack").map((s) => s.key), ["localApi", "soundFilters", "channelIcons"]);
  assert.equal(new Set(list.map((s) => s.key)).size, list.length);
});

test("integrationOn: on before registration; world state and the client setting", () => {
  assert.equal(I.integrationOn("pack:psfx"), true);
  assert.equal(I.integrationOn("channelIcons"), true);
  settings.set(`${I.MODULE_ID}.${I.SETTING}`, { "pack:psfx": false });
  settings.set(`${I.MODULE_ID}.channelIcons`, false);
  assert.equal(I.integrationOn("pack:psfx"), false);
  assert.equal(I.packOn("psfx"), false);
  assert.equal(I.packOn("gab"), true);
  assert.equal(I.integrationOn("channelIcons"), false);
  settings.clear();
});

test("packState: active > readable (installed folder pack) > installed > missing", () => {
  const gab = sourceById("gab"), wfrp = sourceById("wfrp");
  const st = (map) => (id) => map[id] ?? "missing";
  assert.equal(packState(gab, st({ "gAudioBundle-2": "active", "gAudioBundle-3": "installed" })).state, "active");
  assert.equal(packState(gab, st({ "gAudioBundle-3": "installed" })).state, "installed");
  assert.equal(packState(gab, st({})).state, "missing");
  assert.equal(packState(gab, () => "unknown").state, "missing");
  assert.equal(packState(wfrp, st({ "wfrp4e-sounds": "installed" })).state, "readable");
  assert.deepEqual(packState(gab, st({ "gAudioBundle-1": "active" })).modules.map((m) => m.state), ["active", "missing", "missing", "missing"]);
});

test("availableSources: an active pack leaves the tabs when its switch is off, and comes back", () => {
  modules.set("psfx", { active: true });
  modules.set("tabletop-rpg-music", { active: true });
  modules.set("michaelghelfi", { active: false });
  try {
    assert.deepEqual(availableSources().map((s) => s.id), ["psfx", "trm"]);
    settings.set(`${I.MODULE_ID}.${I.SETTING}`, { "pack:psfx": false });
    assert.deepEqual(availableSources().map((s) => s.id), ["trm"]);
    settings.set(`${I.MODULE_ID}.${I.SETTING}`, {});
    assert.deepEqual(availableSources().map((s) => s.id), ["psfx", "trm"]);
  } finally {
    modules.clear(); settings.clear();
  }
});

test("packRows: one per PACK_SOURCES entry, status, parts of multi-module packs, counts, switch", () => {
  const status = (s) => packState(s, (id) => ({ psfx: "active", "gAudioBundle-1": "active", "gAudioBundle-2": "active", michaelghelfi: "installed" })[id] ?? "missing");
  const rows = packRows(PACK_SOURCES, { status, counts: (id) => (id === "psfx" ? { groups: 12, sounds: 340 } : {}), on: (k) => k !== "pack:gab" });
  assert.deepEqual(rows.map((r) => r.id), PACK_SOURCES.map((s) => s.id));
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by.psfx.state, "active");
  assert.equal(by.psfx.usable, true);
  assert.equal(by.psfx.groups, 12);
  assert.equal(by.psfx.sounds, 340);
  assert.equal(by.psfx.parts, "");
  assert.equal(by.gab.parts, "2/4");
  assert.equal(by.gab.on, false);
  assert.equal(by.gab.key, "pack:gab");
  assert.equal(by.ghelfi.state, "installed");
  assert.equal(by.ghelfi.usable, false);
  assert.equal(by.ghelfi.statusKey, "TAS.Info.Status.installed");
  assert.equal(by.trm.groups, null);
  assert.equal(by.trm.credit, sourceById("trm").credit);
  assert.equal(by.trm.link, sourceById("trm").link);
});

test("ttaSummary counts pads, their sounds and soundscapes (downloaded of all)", () => {
  const sum = ttaSummary(
    [{ id: "a", layerCount: 10, downloaded: true }, { id: "b", layerCount: 5, downloaded: false }, { id: "c", layerCount: 2 }],
    { tracks: [{ local: "x.mp3" }, { local: "y.mp3", downloaded: false }, {}] });
  assert.deepEqual(sum, { pads: 3, padsDownloaded: 2, sounds: 17, soundsDownloaded: 12, soundscapes: 3, soundscapesDownloaded: 1 });
  assert.deepEqual(ttaSummary(null, null), { pads: 0, padsDownloaded: 0, sounds: 0, soundsDownloaded: 0, soundscapes: 0, soundscapesDownloaded: 0 });
});

test("partnerRows: moinen-maps and Sound Filters with their switch and state", () => {
  const rows = partnerRows({ state: (id) => (id === "moinen-maps" ? "active" : "missing"), on: (k) => k !== "soundFilters", extra: () => "TAS.Info.Partner.mapsOn" });
  assert.deepEqual(rows.map((r) => [r.id, r.key, r.state, r.on]), [["moinen-maps", "localApi", "active", true], ["moinens-sound-filters", "soundFilters", "missing", false]]);
  assert.equal(rows[0].detail, "TAS.Info.Partner.mapsOn");
  assert.equal(rows[1].detail, null); // not active: no detail
  assert.ok(PARTNERS.every((p) => I.WORLD_SWITCHES.includes(p.key)));
});

test("every i18n key of the help and gear windows exists in en and pl", () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const keys = new Set();
  for (const f of ["../templates/help.hbs", "../templates/gear.hbs", "../scripts/integration-rows.mjs", "../scripts/info-windows.mjs", "../scripts/soundpad-app.mjs"]) {
    for (const m of read(f).matchAll(/"(TAS\.Info\.[A-Za-z.]+)"/g)) keys.add(m[1]);
    for (const m of read(f).matchAll(/'(TAS\.Info\.[A-Za-z.]+)'/g)) keys.add(m[1]);
  }
  for (const s of ["active", "readable", "installed", "missing", "unknown"]) keys.add(statusKey(s));
  for (const p of PARTNERS) { keys.add(p.name); keys.add(p.use); keys.add(`TAS.Info.Switch.${p.key}`); }
  for (const k of Object.keys(I.CLIENT_SWITCHES)) keys.add(`TAS.Info.Switch.${k}`);
  assert.ok(keys.size > 30, `found ${keys.size} keys`);
  for (const lang of ["en", "pl"]) {
    const dict = JSON.parse(read(`../lang/${lang}.json`));
    for (const k of keys) assert.ok(dict[k], `${lang}: ${k}`);
  }
  const en = JSON.parse(read("../lang/en.json")), pl = JSON.parse(read("../lang/pl.json"));
  assert.deepEqual(Object.keys(en).filter((k) => k.startsWith("TAS.Info.")).sort(), Object.keys(pl).filter((k) => k.startsWith("TAS.Info.")).sort());
});
