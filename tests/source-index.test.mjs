// node --test tests/source-index.test.mjs
// loadSourceIndex (packs.mjs glue) against stubbed Foundry globals: a folder pack whose
// groups load in random order, and a playlist pack read in one index request per compendium.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSourceIndex, sourceById, packPadId } from "../scripts/packs.mjs";
import { searchSounds } from "../scripts/sound-search.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// psfx/library: 30 groups, each with sub-folders 3 deep; 2 files per folder.
const tree = new Map();
const add = (dir, dirs, files) => tree.set(dir, { dirs: dirs.map((d) => `${dir}/${d}`), files: files.map((f) => `${dir}/${f}`) });
const groups = Array.from({ length: 30 }, (_, i) => `group-${i}`);
add("modules/psfx/library", groups, []);
for (const g of groups) {
  add(`modules/psfx/library/${g}`, ["outer"], [`${g}-a.ogg`, "readme.txt"]);
  add(`modules/psfx/library/${g}/outer`, ["inner"], [`${g}-b.ogg`]);
  add(`modules/psfx/library/${g}/outer/inner`, [], [`${g}-c.ogg`, `${g}-d.ogg`]);
}

const indexCalls = [];
const playlists = Array.from({ length: 40 }, (_, i) => ({
  _id: `pl${i}`, name: `Playlist ${i}`, sort: i,
  sounds: [{ _id: `s${i}a`, name: `Rain ${i}`, path: `modules/gAudioBundle-1/src/r${i}.ogg` }, { _id: `s${i}b`, name: `Wind ${i}`, path: `modules/gAudioBundle-1/src/w${i}.ogg` }]
}));
const pack = {
  collection: "gAudioBundle-1.p1", title: "Bundle 1", documentName: "Playlist", metadata: { packageName: "gAudioBundle-1" }, folders: new Map(),
  async getIndex({ fields }) {
    indexCalls.push(fields);
    await sleep(5);
    return playlists.map((p) => (fields.includes("sounds.path") ? { ...p } : { _id: p._id, name: p.name, sort: p.sort }));
  },
  async getDocument() { throw new Error("search must not load playlists one by one"); }
};

globalThis.game = {
  modules: new Map([["psfx", { active: true }], ["gAudioBundle-1", { active: true }]]),
  packs: Object.assign([pack], { get: (id) => (id === pack.collection ? pack : undefined) })
};
globalThis.foundry = {
  applications: { apps: { FilePicker: { implementation: {
    async browse(_src, path) {
      await sleep(Math.random() * 15); // groups finish in random order
      const t = tree.get(decodeURIComponent(path));
      if (!t) throw new Error(`no ${path}`);
      return { dirs: t.dirs.map(encodeURI), files: t.files.map(encodeURI) };
    }
  } } } },
  utils: { getRoute: (p) => p }
};
globalThis.fetch = async () => ({ ok: false });

test("folder pack: every sound of every group lands in the index, whatever order groups finish in", async () => {
  const src = sourceById("psfx");
  const steps = [];
  const st = loadSourceIndex(src, (_s, state) => steps.push(state.sounds.length));
  assert.equal(loadSourceIndex(src), st, "memoized per source");
  await st.promise;
  assert.equal(st.done, true);
  assert.equal(st.total, 30);
  assert.equal(st.loaded, 30);
  assert.equal(st.groups.length, 30);
  assert.equal(st.sounds.length, 30 * 4, `index has ${st.sounds.length} sounds`);
  assert.equal(new Set(st.sounds.map((e) => e.padId)).size, 30);
  assert.ok(steps.length >= 3, "listeners hear the index grow");
  assert.equal(steps.at(-1), 120);
  // Nested folders are searchable: "inner" only reaches the two deepest files of each group.
  const inner = searchSounds(st.sounds, "group 7 inner", 100).results.filter((e) => e.padName === "Group 7");
  assert.deepEqual(inner.map((e) => e.layer.local.split("/").pop()).sort(), ["group-7-c.ogg", "group-7-d.ogg"]);
  assert.deepEqual(inner[0].trail, ["PSFX", "Group 7", "Outer"]);
});

test("playlist pack: one index request with the sounds' fields, no document per playlist", async () => {
  const st = loadSourceIndex(sourceById("gab"));
  await st.promise;
  assert.equal(st.total, 40);
  assert.equal(st.sounds.length, 80);
  assert.ok(indexCalls.some((f) => f.includes("sounds.path")), "index asked for the sounds");
  assert.ok(indexCalls.length <= 2, `${indexCalls.length} index requests`);
  const hit = searchSounds(st.sounds, "rain 12").results[0];
  assert.equal(hit.padId, packPadId("gab", "gAudioBundle-1.p1:pl12"));
  assert.deepEqual(hit.trail, ["Game Audio Bundle", "Bundle 1", "Playlist 12"]);
  assert.equal(hit.layer.gain, 0.5);
});
