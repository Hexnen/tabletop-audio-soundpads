// node --test tests/paths.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { OLD_PREFIX, NEW_PREFIX, migratePath, migrateValue } from "../scripts/paths.mjs";

const OLD = `${OLD_PREFIX}vampire/rain2.ogg`;

test("migratePath maps an old local path and leaves everything else alone", () => {
  assert.equal(migratePath(OLD), "tabletop-audio/vampire/rain2.ogg");
  assert.equal(migratePath(`/${OLD}`), "/tabletop-audio/vampire/rain2.ogg");
  assert.equal(migratePath("tabletop-audio/vampire/rain2.ogg"), "tabletop-audio/vampire/rain2.ogg");
  assert.equal(migratePath("https://sounds.tabletopaudio.com/x.ogg"), "https://sounds.tabletopaudio.com/x.ogg");
  assert.equal(migratePath("modules/tabletop-audio-soundpads/packs/pads/x.json"), "modules/tabletop-audio-soundpads/packs/pads/x.json");
  assert.equal(migratePath(null), null);
  assert.equal(migratePath(5), 5);
});

test("migrateValue rewrites nested data, counts every occurrence, keeps untouched references", () => {
  const src = {
    name: "Light Rain",
    path: OLD,
    flags: { x: { list: [OLD, "keep", { deep: `<audio src="${OLD}"></audio> ${OLD}` }] } },
    n: 3
  };
  const { value, count } = migrateValue(src);
  assert.equal(count, 4);
  assert.equal(value.path, `${NEW_PREFIX}vampire/rain2.ogg`);
  assert.equal(value.flags.x.list[0], `${NEW_PREFIX}vampire/rain2.ogg`);
  assert.equal(value.flags.x.list[1], "keep");
  assert.ok(!JSON.stringify(value).includes(OLD_PREFIX));
  assert.equal(src.path, OLD, "input is not mutated");
  const clean = { a: "b", c: [1, 2] };
  const r = migrateValue(clean);
  assert.equal(r.count, 0);
  assert.equal(r.value, clean);
});

test("pad descriptors and soundscapes no longer point into the module folder", () => {
  const dir = new URL("../packs/pads/", import.meta.url);
  const files = readdirSync(dir).map((f) => new URL(f, dir));
  files.push(new URL("../packs/soundscapes.json", import.meta.url));
  for (const f of files) {
    const s = readFileSync(f, "utf8");
    assert.ok(!s.includes("audio-cache"), `${f.pathname} still has audio-cache`);
  }
});

test("scrapers write to Data/tabletop-audio", () => {
  for (const name of ["scrape_pads.mjs", "scrape_soundscapes.mjs"]) {
    const s = readFileSync(new URL(`../tools/${name}`, import.meta.url), "utf8");
    assert.ok(!s.includes("audio-cache"), `${name} still mentions audio-cache`);
    assert.ok(s.includes("tabletop-audio"), `${name} has no tabletop-audio path`);
  }
});
