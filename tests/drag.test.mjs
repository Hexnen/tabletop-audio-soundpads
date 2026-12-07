// node --test tests/drag.test.mjs
// Drag data of SoundPad sounds and groups (drag.mjs, pure part).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

globalThis.document = { createElement: () => ({ canPlayType: () => "" }) };
const { FADE_MS } = await import("../scripts/engine.mjs");
const { GROUP_TYPE, appendSorts, groupDragData, groupPlaylistMode, groupSoundsData, localPathOf, playlistSoundData, soundDragData } =
  await import("../scripts/drag.mjs");
const { OLD_PREFIX } = await import("../scripts/paths.mjs");

const loopLayer = {
  id: "bg_3", label: "Sm. Group Fight", type: "loop", loop: true, gain: 0.3,
  url: "https://sounds.tabletopaudio.com/combat2/sm_group.ogg", local: "tabletop-audio/combat/sm_group.ogg"
};
const shot = { id: "bg_9", label: "Sword", type: "oneshot", loop: false, gain: 0.7, url: "https://x/s.ogg", local: "tabletop-audio/combat/sword.ogg" };

test("a pad layer becomes PlaylistSound data with its LOCAL path, channel, loop and volume", () => {
  assert.deepEqual(playlistSoundData(loopLayer), {
    name: "Sm. Group Fight", path: "tabletop-audio/combat/sm_group.ogg", channel: "environment",
    repeat: true, volume: 0.3, fade: FADE_MS
  });
  assert.deepEqual(playlistSoundData(shot), {
    name: "Sword", path: "tabletop-audio/combat/sword.ogg", channel: "environment", repeat: false, volume: 0.7, fade: 0
  });
});

test("the tile's own volume and loop mode win over the layer defaults", () => {
  const d = playlistSoundData(shot, { gain: 0.25, loop: true });
  assert.equal(d.volume, 0.25);
  assert.equal(d.repeat, true);
  assert.equal(d.fade, FADE_MS);
  assert.equal(playlistSoundData(loopLayer, { loop: false }).repeat, false);
  assert.equal(playlistSoundData(shot, { gain: 3 }).volume, 1);
  assert.equal(playlistSoundData(shot, { gain: Number.NaN }).volume, 0.5);
  assert.equal(playlistSoundData(shot, { gain: 0.4000000000000001 }).volume, 0.4);
  assert.equal(playlistSoundData(shot, { gain: 0.22506 }).volume, 0.23);
});

test("channel follows the layer: pack channel, soundscape and music on Music", () => {
  assert.equal(playlistSoundData({ ...shot, channel: "music" }).channel, "music");
  assert.equal(playlistSoundData({ ...loopLayer, type: "soundscape", channel: undefined }).channel, "music");
});

test("no local file: nothing to drag (the CDN cannot be played from a document)", () => {
  const remote = { ...shot, local: undefined };
  assert.equal(localPathOf(remote), null);
  assert.equal(playlistSoundData(remote), null);
  assert.equal(soundDragData(remote), null);
});

test("old audio-cache paths are dragged as their new location", () => {
  assert.equal(localPathOf({ local: `${OLD_PREFIX}combat/sword.ogg` }), "tabletop-audio/combat/sword.ogg");
});

test("single sounds use Foundry's own parentless PlaylistSound drag data", () => {
  const d = soundDragData(shot);
  assert.equal(d.type, "PlaylistSound");
  assert.equal(d.uuid, undefined);
  assert.equal(d.data.path, "tabletop-audio/combat/sword.ogg");
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(d)));
});

test("groups are dragged by reference, resolved on drop", () => {
  assert.deepEqual(groupDragData("pk:psfx:fire", "Fire"), { type: GROUP_TYPE, padId: "pk:psfx:fire", name: "Fire" });
  assert.equal(groupDragData("combat").name, "combat");
});

test("a group drops every local sound in order, skipping ones already there and repeats", () => {
  const pad = { layers: [loopLayer, shot, { ...shot, id: "dup" }, { ...shot, id: "remote", local: null }, { ...shot, id: "x", local: "tabletop-audio/combat/x.ogg" }] };
  assert.deepEqual(groupSoundsData(pad).map((d) => d.path),
    ["tabletop-audio/combat/sm_group.ogg", "tabletop-audio/combat/sword.ogg", "tabletop-audio/combat/x.ogg"]);
  assert.deepEqual(groupSoundsData(pad, { skipPaths: ["tabletop-audio/combat/sword.ogg"] }).map((d) => d.path),
    ["tabletop-audio/combat/sm_group.ogg", "tabletop-audio/combat/x.ogg"]);
  assert.deepEqual(groupSoundsData(null), []);
});

test("a new playlist from a group: music plays in sequence, anything else together", () => {
  assert.equal(groupPlaylistMode({ layers: [{ type: "music" }, { type: "music" }] }), "SEQUENTIAL");
  assert.equal(groupPlaylistMode({ layers: [{ type: "music" }, { type: "loop" }] }), "SIMULTANEOUS");
  assert.equal(groupPlaylistMode({ layers: [] }), "SIMULTANEOUS");
});

test("appended sounds sort after the playlist's existing ones", () => {
  assert.deepEqual(appendSorts([0, 200000, 100000], 2), [300000, 400000]);
  assert.deepEqual(appendSorts([], 3), [100000, 200000, 300000]);
  assert.deepEqual(appendSorts([undefined, Number.NaN], 1), [100000]);
});

test("every shipped Tabletop Audio pad layer has a local path to drag", () => {
  const dir = new URL("../packs/pads/", import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "index.json")) {
    const pad = JSON.parse(readFileSync(new URL(f, dir), "utf8"));
    for (const l of pad.layers) assert.ok(playlistSoundData(l)?.path.startsWith("tabletop-audio/"), `${f} ${l.id}`);
  }
});
