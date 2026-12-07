// node --test tests/packs.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  PACK_SOURCES, sourceById, packPadId, parsePadId, isPackPad, hashId, prettify,
  isAudioFile, folderPad, playlistPad, playlistSections, splitName, folderSections, joinPath, bareNameFixer
} from "../scripts/packs.mjs";

const MODULES = new URL("../../", import.meta.url);
const modPath = (id) => decodeURIComponent(new URL(`${id}/`, MODULES).pathname).replace(/^\/([A-Za-z]:)/, "$1");

test("every pack source is complete and ids are unique", () => {
  const ids = new Set();
  for (const s of PACK_SOURCES) {
    assert.ok(!ids.has(s.id)); ids.add(s.id);
    assert.ok(/^[a-z0-9]+$/.test(s.id), s.id);
    assert.ok(s.modules.length && s.label && s.icon && s.credit && s.channel);
    assert.ok(["playlists", "folders"].includes(s.kind));
    // "" = the module folder itself (SoundFx Library); never a leading/trailing slash.
    if (s.kind === "folders") assert.ok(typeof s.root === "string" && !/^\/|\/$/.test(s.root), s.id);
  }
  for (const key of PACK_SOURCES.map((s) => s.credit)) {
    for (const lang of ["en", "pl"]) {
      const dict = JSON.parse(readFileSync(new URL(`../lang/${lang}.json`, import.meta.url), "utf8"));
      assert.ok(dict[key], `${lang}: ${key}`);
    }
  }
});

test("pad ids round-trip, including compendium keys with colons and folder names with spaces", () => {
  const id = packPadId("gab", "gAudioBundle-1.GameAudioBundle1Playlists1:ikAjMAjYATLaoKyH");
  assert.ok(isPackPad(id));
  assert.deepEqual(parsePadId(id), { sourceId: "gab", groupKey: "gAudioBundle-1.GameAudioBundle1Playlists1:ikAjMAjYATLaoKyH" });
  assert.deepEqual(parsePadId(packPadId("psfx", "psfx/1st-level-spells")), { sourceId: "psfx", groupKey: "psfx/1st-level-spells" });
  assert.equal(parsePadId("dungeon"), null);
  assert.equal(isPackPad("_soundscapes"), false);
});

test("helpers: labels, audio files, stable hashes", () => {
  assert.equal(prettify("fire-bolt_v1-01.ogg"), "Fire Bolt V1 01");
  assert.equal(prettify("1st-level-spells"), "1st Level Spells");
  assert.ok(isAudioFile("a/b.OGG") && isAudioFile("x.mp3") && !isAudioFile("x.png") && !isAudioFile("LOCK"));
  assert.equal(hashId("abc"), hashId("abc"));
  assert.notEqual(hashId("a/b.ogg"), hashId("a/c.ogg"));
  assert.match(hashId("Ółź / ś.ogg"), /^[0-9a-z]+$/);
});

test("folderPad: sub-folders become categories, labels keep variations apart, paths are the module's own", () => {
  const src = sourceById("psfx");
  const pad = folderPad(src, {
    padId: "pk:psfx:psfx/cantrips", name: "Cantrips", base: "modules/psfx/library/cantrips",
    files: ["fire-bolt/v1/fire-bolt-01.ogg", "fire-bolt/v1/fire-bolt-02.ogg", "ray-of-frost/ray.ogg", "loose.ogg", "notes.txt"]
  });
  assert.deepEqual(pad.categories, ["fire-bolt", "ray-of-frost"]);
  assert.equal(pad.categoryLabels["fire-bolt"], "Fire Bolt");
  assert.equal(pad.layers.length, 4);
  const l = pad.layers.find((x) => x.local.endsWith("fire-bolt-02.ogg"));
  assert.equal(l.local, "modules/psfx/library/cantrips/fire-bolt/v1/fire-bolt-02.ogg");
  assert.equal(l.label, "V1 Fire Bolt 02");
  assert.equal(l.type, "oneshot");
  assert.equal(l.loop, false);
  assert.equal(l.channel, "environment");
  assert.equal(pad.layers.find((x) => x.local.endsWith("loose.ogg")).category, "all");
  assert.equal(new Set(pad.layers.map((x) => x.id)).size, 4);
  assert.equal(pad.credit, src.credit);
  assert.ok(pad.pack);
});

test("playlistPad: sort, repeat -> loop, fixed gain for GAB, music type for music packs", () => {
  const sounds = [
    { _id: "b", name: "Two", path: "modules/x/2.ogg", sort: 2, volume: 0.04, repeat: false },
    { _id: "a", name: "One", path: "modules/x/1.ogg", sort: 1, volume: 0.04, repeat: true },
    { _id: "c", name: "No path" }
  ];
  const gab = playlistPad(sourceById("gab"), { padId: "pk:gab:p:x", name: "X", sounds });
  assert.deepEqual(gab.layers.map((l) => l.id), ["ps_a", "ps_b"]);
  assert.equal(gab.layers[0].type, "loop");
  assert.equal(gab.layers[1].type, "oneshot");
  assert.equal(gab.layers[1].gain, 0.5);
  const trm = playlistPad(sourceById("trm"), { padId: "pk:trm:p:x", name: "X", sounds });
  assert.ok(trm.layers.every((l) => l.type === "music" && l.loop && l.channel === "music"));
  assert.equal(trm.layers[0].gain, 0.04);
});

test("playlistSections: one section per pack and compendium folder", () => {
  const folders = new Map([["f1", { name: "Battle", sort: 1 }]]);
  const sections = playlistSections("ivan", [{
    collection: "ivan-duch-music-packs.music", title: "Ivan Duch", folders,
    index: [{ _id: "p2", name: "Zeta", sort: 0 }, { _id: "p1", name: "Alpha", sort: 0 }, { _id: "p3", name: "War", folder: "f1" }]
  }]);
  assert.deepEqual(sections.map((s) => s.title), ["Ivan Duch", "Ivan Duch › Battle"]);
  assert.deepEqual(sections[0].groups.map((g) => g.name), ["Alpha", "Zeta"]);
  assert.equal(sections[1].groups[0].padId, "pk:ivan:ivan-duch-music-packs.music:p3");
});

test("playlistSections: a folder holding only a same-named playlist joins the pack section, in folder order", () => {
  const folders = new Map([["f1", { name: "Steel & Fury", sort: 200 }], ["f2", { name: "Taverns & Trails", sort: 100 }], ["f3", { name: "Battle", sort: 300 }]]);
  const sections = playlistSections("minstrel", [{
    collection: "m.playlists", title: "Playlists", folders,
    index: [{ _id: "a", name: "Steel & Fury", folder: "f1" }, { _id: "b", name: "Taverns & Trails", folder: "f2" },
      { _id: "c", name: "War", folder: "f3" }]
  }]);
  assert.deepEqual(sections.map((s) => s.title), ["Playlists", "Playlists › Battle"]);
  assert.deepEqual(sections[0].groups.map((g) => g.name), ["Taverns & Trails", "Steel & Fury"]);
});

test("splitName / splitNames sections (Ivan Duch's \"Moods_calm\" names)", () => {
  assert.deepEqual(splitName("02 Loops_Peaceful"), { section: "Loops", name: "Peaceful" });
  assert.deepEqual(splitName("01 Ambiances"), { section: "Ambiances", name: "Ambiances" });
  assert.deepEqual(splitName("Scenes_your party enters the wizard's tower"), { section: "Scenes", name: "Your party enters the wizard's tower" });
  const sections = playlistSections("ivan", [{
    collection: "ivan.p", title: "Ivan", folders: new Map(),
    index: [{ _id: "a", name: "Moods_calm" }, { _id: "b", name: "02 Loops_Sad" }, { _id: "c", name: "01 Ambiances" }, { _id: "d", name: "03 Loops_Happy" }, { _id: "e", name: "Moods_angry" }]
  }], { splitNames: true });
  assert.deepEqual(sections.map((s) => s.title), ["Ambiances", "Loops", "Moods"]);
  assert.deepEqual(sections[1].groups.map((g) => g.name), ["Sad", "Happy"]);
  assert.deepEqual(sections[2].groups.map((g) => g.name), ["Angry", "Calm"]);
});

test("GAB loop pattern: ambience playlists and '... Loop NN' sounds loop by default, one-shots stay one-shots", () => {
  const gab = sourceById("gab");
  const sounds = [{ _id: "a", name: "Rath-Rain Hard Loop 08", path: "x/a.ogg" }, { _id: "b", name: "Thunder Clap 04", path: "x/b.ogg" }];
  const rain = playlistPad(gab, { padId: "pk:gab:p:1", name: "Rain And Thunder", sounds });
  assert.deepEqual(rain.layers.map((l) => l.loop), [true, false]);
  const amb = playlistPad(gab, { padId: "pk:gab:p:2", name: "Ambiences Lisbon", sounds });
  assert.deepEqual(amb.layers.map((l) => l.type), ["loop", "loop"]);
  assert.equal(playlistPad(gab, { padId: "pk:gab:p:3", name: "Trains", sounds: [{ _id: "t", name: "Floop Door", path: "x" }] }).layers[0].loop, false);
});

test("joinPath drops an empty root", () => {
  assert.equal(joinPath("modules/soundfxlibrary", "", "Combat"), "modules/soundfxlibrary/Combat");
  assert.equal(joinPath("modules/ggg", "assets/sounds", "ovani-sounds/Air"), "modules/ggg/assets/sounds/ovani-sounds/Air");
});

test("folderSections: depth 1 skips ignored folders; depth 2 makes an author section, a lone folder is its own group", () => {
  const sfx = folderSections(sourceById("sfxlib"), "soundfxlibrary",
    [{ name: "Town" }, { name: "lang" }, { name: "Combat" }]);
  assert.equal(sfx.length, 1);
  assert.deepEqual(sfx[0].groups.map((g) => g.name), ["Combat", "Town"]);
  assert.equal(sfx[0].groups[0].padId, "pk:sfxlib:soundfxlibrary/Combat");
  const ggg = folderSections(sourceById("ggg"), "ggg", [
    { name: "ovani-sounds", subs: ["Magic II", "Air"] },
    { name: "Frostnox", subs: [] }
  ]);
  assert.deepEqual(ggg.map((s) => s.title), ["Frostnox", "Ovani Sounds"]);
  assert.deepEqual(ggg[0].groups.map((g) => g.padId), ["pk:ggg:ggg/Frostnox"]);
  assert.deepEqual(ggg[1].groups.map((g) => g.name), ["Air", "Magic II"]);
  assert.deepEqual(parsePadId(ggg[1].groups[1].padId), { sourceId: "ggg", groupKey: "ggg/ovani-sounds/Magic II" });
});

test("folder loopMatch: SoundFx Library Loops/ and GGG '... Loop' files loop by default", () => {
  const sfx = folderPad(sourceById("sfxlib"), {
    padId: "pk:sfxlib:soundfxlibrary/Nature", name: "Nature", base: "modules/soundfxlibrary/Nature",
    files: ["Loops/Rain.ogg", "Single/Thunder.ogg"]
  });
  assert.deepEqual(sfx.layers.map((l) => [l.category, l.type, l.loop]), [["Loops", "loop", true], ["Single", "oneshot", false]]);
  const named = folderPad(sourceById("sfxlib"), { padId: "pk:sfxlib:x/N", name: "N", base: "b", files: ["Loops/Forest Day/forest-day-1.mp3", "Loops/Ocean/surf-2.mp3"] });
  assert.deepEqual(named.layers.map((l) => l.label), ["Forest Day 1", "Ocean Surf 2"]);
  const ggg = folderPad(sourceById("ggg"), {
    padId: "pk:ggg:ggg/ovani-sounds/Air", name: "Air", base: "modules/ggg/assets/sounds/ovani-sounds/Air",
    files: ["Ghostly/Hollow Wind High Loop.ogg", "Magic/Air_Loop_B.ogg", "Magic/Gust Floop.ogg", "Magic/Loopy.ogg"]
  });
  // Sorted: Hollow Wind High Loop, Air_Loop_B, Gust Floop, Loopy.
  assert.deepEqual(ggg.layers.map((l) => l.loop), [true, true, false, false]);
  assert.ok(ggg.layers.every((l) => l.channel === "environment"));
});

test("music packs: ambience playlists (Michael Ghelfi) become looping beds on the Environment bus", () => {
  const src = sourceById("ghelfi");
  const sounds = [{ _id: "a", name: "Jungle", path: "modules/michaelghelfi/ambience/Jungle.ogg", repeat: true, volume: 0.35 }];
  const amb = playlistPad(src, { padId: "pk:ghelfi:p:1", name: "Michael Ghelfi Ambience", sounds });
  assert.deepEqual([amb.layers[0].type, amb.layers[0].loop, amb.layers[0].channel, amb.layers[0].gain], ["loop", true, "environment", 0.35]);
  const mus = playlistPad(src, { padId: "pk:ghelfi:p:2", name: "Michael Ghelfi Music", sounds });
  assert.deepEqual([mus.layers[0].type, mus.layers[0].channel], ["music", "music"]);
});

test("Hammer Home: location ambiences loop on the Environment bus at a usable volume", () => {
  const pad = playlistPad(sourceById("hammerhome"), {
    padId: "pk:hammerhome:p:1", name: "Hammer Home",
    sounds: [{ _id: "a", name: "Docks Of Hammer Home", path: "x/docks.ogg", repeat: false, volume: 0.04 }]
  });
  assert.deepEqual([pad.layers[0].type, pad.layers[0].loop, pad.layers[0].gain, pad.layers[0].channel], ["loop", true, 0.5, "environment"]);
});

test("a bare sound file name is resolved into the folder of the playlist's other sounds", () => {
  const sounds = [
    { _id: "a", name: "A", path: "modules/adventuremusic/backgrounds/A.mp3" },
    { _id: "b", name: "B", path: "modules/adventuremusic/backgrounds/B.mp3" },
    { _id: "c", name: "Something Below", path: "Something%20Below.mp3" }
  ];
  const pad = playlistPad(sourceById("advmusic"), { padId: "pk:advmusic:p:1", name: "Background", sounds });
  assert.equal(pad.layers.find((l) => l.id === "ps_c").local, "modules/adventuremusic/backgrounds/Something%20Below.mp3");
  assert.equal(bareNameFixer([{ path: "x.ogg" }])("x.ogg"), "x.ogg");   // nothing to go by: unchanged
});

test("only WFRP4e Sounds is shown while merely installed, and only folder packs may be", () => {
  assert.deepEqual(PACK_SOURCES.filter((s) => s.installed).map((s) => s.id), ["wfrp"]);
  assert.ok(PACK_SOURCES.filter((s) => s.installed).every((s) => s.kind === "folders"));
});

// --- installed packs (skipped when a pack is not installed next to this module) ---

function walk(dir, rel = "") {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, rel ? `${rel}/${name}` : name));
    else out.push(rel ? `${rel}/${name}` : name);
  }
  return out;
}

test("installed PSFX: every library group builds a pad whose files exist", { skip: !existsSync(modPath("psfx")) }, () => {
  const lib = join(modPath("psfx"), "library");
  let total = 0;
  for (const group of readdirSync(lib)) {
    const files = walk(join(lib, group));
    const pad = folderPad(sourceById("psfx"), { padId: packPadId("psfx", `psfx/${group}`), name: prettify(group), base: `modules/psfx/library/${group}`, files });
    assert.equal(new Set(pad.layers.map((l) => l.id)).size, pad.layers.length, `${group}: duplicate layer ids`);
    for (const l of pad.layers) assert.ok(existsSync(join(modPath("psfx"), "..", "..", l.local)), l.local);
    total += pad.layers.length;
  }
  assert.ok(total > 400, `only ${total} sounds`);
});

test("installed Game Audio Bundles: every playlist's sounds point at files in the module", { skip: !existsSync(modPath("gAudioBundle-1")) }, () => {
  let sounds = 0, missing = [];
  for (const id of sourceById("gab").modules) {
    const db = join(modPath(id), "packs", "playlist1.db");
    if (!existsSync(db)) continue;
    for (const line of readFileSync(db, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const doc = JSON.parse(line);
      const pad = playlistPad(sourceById("gab"), { padId: packPadId("gab", `${id}.x:${doc._id}`), name: doc.name, sounds: doc.sounds });
      for (const l of pad.layers) {
        sounds++;
        if (!existsSync(join(modPath(id), "..", "..", l.local))) missing.push(l.local);
      }
    }
  }
  assert.ok(sounds > 3000, `only ${sounds} sounds`);
  // Reported, not failed: a broken path in a third-party pack is the pack's bug.
  if (missing.length) console.log(`GAB: ${missing.length} of ${sounds} sound paths have no file, e.g. ${missing.slice(0, 3).join(" | ")}`);
});

const AUDIO_ROOT = join(modPath("psfx"), "..", "..");   // Data/: pad paths are relative to it
const subDirs = (dir) => readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory());

// Every installed folder pack: list it the way loadSections does, build every group's pad, check the files.
for (const src of PACK_SOURCES.filter((s) => s.kind === "folders" && s.id !== "psfx")) {
  const mod = src.modules[0];
  test(`installed ${src.label}: every group builds a pad whose files exist`, { skip: !existsSync(modPath(mod)) }, () => {
    const root = join(modPath(mod), src.root);
    const tops = subDirs(root).map((name) => ({ name, subs: (src.depth ?? 1) >= 2 ? subDirs(join(root, name)) : [] }));
    let total = 0;
    for (const sec of folderSections(src, mod, tops)) {
      for (const g of sec.groups) {
        const group = parsePadId(g.padId).groupKey.split("/").slice(1).join("/");
        const base = joinPath(`modules/${mod}`, src.root, group);
        const pad = folderPad(src, { padId: g.padId, name: g.name, base, files: walk(join(root, group)) });
        assert.ok(pad.layers.length, `${g.padId}: no sounds`);
        assert.equal(new Set(pad.layers.map((l) => l.id)).size, pad.layers.length, `${g.padId}: duplicate layer ids`);
        for (const l of pad.layers) assert.ok(existsSync(join(AUDIO_ROOT, l.local)), l.local);
        total += pad.layers.length;
      }
    }
    // Every audio file of the pack is reachable from some group (nothing dropped by depth/ignore).
    const all = walk(root).filter(isAudioFile).length;
    assert.equal(total, all, `${src.id}: ${total} of ${all} files in groups`);
  });
}

// Every installed NeDB playlist pack (.db: the last line of an _id wins): each sound's file exists.
for (const src of PACK_SOURCES.filter((s) => s.kind === "playlists" && !["gab", "trm", "ivan"].includes(s.id))) {
  const mod = src.modules[0];
  const manifest = existsSync(join(modPath(mod), "module.json")) ? JSON.parse(readFileSync(join(modPath(mod), "module.json"), "utf8")) : null;
  const dbs = (manifest?.packs ?? []).filter((p) => p.type === "Playlist" && p.path.endsWith(".db"))
    .map((p) => join(modPath(mod), p.path.replace(/^\.?\//, "")));
  test(`installed ${src.label}: playlist sounds point at files in the module`, { skip: !dbs.length }, () => {
    let sounds = 0; const missing = [];
    for (const db of dbs) {
      const docs = new Map();
      for (const line of readFileSync(db, "utf8").split("\n")) if (line.trim()) { const d = JSON.parse(line); docs.set(d._id, d); }
      for (const doc of docs.values()) {
        if (doc.$$deleted) continue;
        const pad = playlistPad(src, { padId: packPadId(src.id, `${mod}.x:${doc._id}`), name: doc.name, sounds: doc.sounds });
        for (const l of pad.layers) { sounds++; if (!existsSync(join(AUDIO_ROOT, decodeURIComponent(l.local)))) missing.push(l.local); }
      }
    }
    assert.ok(sounds > 0);
    // Reported, not failed (as for GAB): a file the pack never shipped is the pack's bug.
    if (missing.length) console.log(`${src.id}: ${missing.length} of ${sounds} sound paths have no file: ${missing.join(" | ")}`);
    assert.ok(missing.length <= 1, `${src.id}: ${missing.length} missing`);
  });
}
