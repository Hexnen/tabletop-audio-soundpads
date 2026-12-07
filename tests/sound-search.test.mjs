// node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { normalize, buildEntries, buildGroupEntries, makeEntry, searchSounds, trailText } from "../scripts/sound-search.mjs";

const pads = [
  {
    id: "dungeon", name: "Dark Dungeon",
    layers: [
      { id: "bg_1", label: "Dripping Water", category: "backgrounds" },
      { id: "ev_1", label: "Heavy Gate", category: "events" },
      { id: "cr_1", label: "Skeleton Rattle", category: "creatures", tags: ["undead"] }
    ]
  },
  {
    id: "zamek", name: "Zamek Łódź",
    layers: [
      { id: "ev_1", label: "Żuraw skrzypi", category: "events" },
      { id: "bg_1", label: "Gate Wind", category: "backgrounds" }
    ]
  }
];
const pl = { backgrounds: "Tła", events: "Zdarzenia", creatures: "Stwory" };
const entries = buildEntries(pads, (c) => pl[c] ?? "");
const labels = (q, limit) => searchSounds(entries, q, limit).results.map((r) => `${r.padId}/${r.layer.id}`);

test("normalize: case, Polish diacritics incl. ł, punctuation", () => {
  assert.equal(normalize("  Żółć ŁÓDŹ!  "), "zolc lodz");
  assert.equal(normalize("Bow-Wash  Light"), "bow wash light");
  assert.equal(normalize(null), "");
});

test("empty / whitespace query returns nothing", () => {
  assert.deepEqual(searchSounds(entries, "   "), { results: [], total: 0 });
});

test("matches sound name case- and diacritic-insensitively", () => {
  assert.deepEqual(labels("zuraw"), ["zamek/ev_1"]);
  assert.deepEqual(labels("ŻURAW"), ["zamek/ev_1"]);
});

test("matches set name (with ł) and returns its sounds", () => {
  assert.deepEqual(labels("lodz").sort(), ["zamek/bg_1", "zamek/ev_1"]);
});

test("matches category (key and localized label) and tags", () => {
  assert.deepEqual(labels("stwory"), ["dungeon/cr_1"]);
  assert.deepEqual(labels("creatures"), ["dungeon/cr_1"]);
  assert.deepEqual(labels("undead"), ["dungeon/cr_1"]);
});

test("all words must match (AND), across fields", () => {
  assert.deepEqual(labels("gate dungeon"), ["dungeon/ev_1"]);
  assert.deepEqual(labels("gate nothing"), []);
});

test("query words match word starts only (\"rain\" is not in \"Trains\")", () => {
  const lib = buildEntries([{ id: "p", name: "Station", layers: [{ id: "a", label: "Trains" }, { id: "b", label: "Heavy Rain" }, { id: "c", label: "Drain" }] }]);
  assert.deepEqual(searchSounds(lib, "rain").results.map((e) => e.layer.id), ["b"]);
  assert.deepEqual(searchSounds(lib, "tra").results.map((e) => e.layer.id), ["a"]);
  assert.equal(searchSounds(lib, "stat").total, 3); // via the set name
});

test("ranking: name prefix before word prefix before set-only match", () => {
  // "gate": "Gate Wind" starts with it; "Heavy Gate" has a word starting with it.
  assert.deepEqual(labels("gate"), ["zamek/bg_1", "dungeon/ev_1"]);
  // "dark" matches only via the set name — still listed.
  assert.equal(labels("dark").length, 3);
});

test("limit caps results but total counts every hit", () => {
  const r = searchSounds(entries, "d", 2); // "Dark Dungeon" (3 sounds), "Dripping Water"
  assert.equal(r.results.length, 2);
  assert.ok(r.total > 2);
});

test("full library: every sound is findable by its own name, search stays fast", () => {
  const dir = new URL("../packs/pads/", import.meta.url);
  const all = readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "index.json")
    .map((f) => JSON.parse(readFileSync(new URL(f, dir), "utf8")));
  const lib = buildEntries(all);
  assert.ok(lib.length > 500, `library has ${lib.length} sounds`);
  for (const e of lib) {
    const { results } = searchSounds(lib, e.layer.label, 10000);
    assert.ok(results.includes(e), `${e.padId}/${e.layer.id} "${e.layer.label}"`);
  }
  // Worst case: a one-letter query hits nearly everything.
  const t0 = performance.now();
  for (let i = 0; i < 50; i++) searchSounds(lib, "e");
  const ms = (performance.now() - t0) / 50;
  assert.ok(ms < 6, `one-letter search took ${ms.toFixed(2)} ms`);
});

test("trail: every level above a sound is searched and kept for display", () => {
  const lib = buildEntries(pads, () => "", (pad) => ["Tab", pad.id === "zamek" ? "Zamki" : "", pad.name]);
  const r = searchSounds(lib, "zamki gate").results;
  assert.deepEqual(r.map((e) => `${e.padId}/${e.layer.id}`), ["zamek/bg_1"]);
  assert.deepEqual(r[0].trail, ["Tab", "Zamki", "Zamek Łódź"]); // empty levels dropped
  assert.equal(trailText(r[0].trail), "Tab › Zamki › Zamek Łódź");
  assert.equal(trailText(r[0].trail, 1), "Zamki › Zamek Łódź");
  assert.equal(trailText(undefined), "");
});

test("catLabel gets the pad (packs name their own categories)", () => {
  const lib = buildEntries([{ id: "p", name: "P", categoryLabels: { "fire-bolt": "Fire Bolt" }, layers: [{ id: "a", label: "One", category: "fire-bolt" }] }],
    (c, pad) => pad.categoryLabels[c]);
  assert.equal(searchSounds(lib, "bolt").total, 1);
});

test("group entries: found by name first, then by the levels above", () => {
  const groups = buildGroupEntries([
    { padId: "a", name: "Rain And Thunder", trail: ["Game Audio Bundle", "Pack 3"] },
    { padId: "b", name: "Tavern", trail: ["Game Audio Bundle", "Rainy Day"] },
    { padId: "c", name: "Forest", trail: ["PSFX", ""] }
  ]);
  assert.deepEqual(searchSounds(groups, "rain").results.map((g) => g.padId), ["a", "b"]);
  assert.deepEqual(searchSounds(groups, "psfx").results.map((g) => g.padId), ["c"]);
  assert.equal(searchSounds(groups, "rain").results[0].name, "Rain And Thunder");
});

test("makeEntry keeps its payload and normalizes label and extra text", () => {
  const e = makeEntry("Żuraw", ["Zamek Łódź", ""], { num: 7 });
  assert.equal(e.num, 7);
  assert.equal(e.label, "zuraw");
  assert.ok(e.hay.includes("lodz"));
});
