// node --test tests/playlist-channel-icons.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CHANNEL_ICONS, effectiveChannel, channelIcon, channelLabel, decorateSoundRows, restoreSoundRows
} from "../scripts/playlist-channel-icons.mjs";

// Minimal stand-in for the bits of the DOM the decorator touches.
function fakeIcon() {
  const classes = new Set(["fa-thin", "fa-music"]);
  const attrs = new Map([["inert", ""]]);
  return {
    dataset: {},
    classList: { add: (...c) => c.forEach((x) => classes.add(x)), remove: (...c) => c.forEach((x) => classes.delete(x)), has: (c) => classes.has(c) },
    setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k), hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => attrs.get(k) ?? null, classes, attrs
  };
}
function fakeRoot(rows) {
  const lis = rows.map(([playlistId, soundId]) => {
    const icon = fakeIcon();
    return { dataset: { playlistId, soundId }, icon, querySelector: (s) => (s === ":scope > header > i" ? icon : null) };
  });
  return {
    lis,
    querySelectorAll(sel) {
      if (sel === "li.sound[data-sound-id]") return lis;
      if (sel === "li.sound .tas-channel-icon") return lis.map((l) => l.icon).filter((i) => i.classes.has("tas-channel-icon"));
      return [];
    }
  };
}

test("effective channel: the sound's own, else the playlist's, else music", () => {
  const playlist = { channel: "environment" };
  assert.equal(effectiveChannel({ channel: "interface" }, playlist), "interface");
  assert.equal(effectiveChannel({ channel: "" }, playlist), "environment");
  assert.equal(effectiveChannel({ channel: "", parent: { channel: "interface" } }), "interface");
  assert.equal(effectiveChannel({ channel: "" }, { channel: "" }), "music");
  assert.equal(effectiveChannel(null), "music");
});

test("icons: music keeps the note, the others differ from it and from each other", () => {
  assert.equal(channelIcon("music"), "fa-music");
  assert.notEqual(channelIcon("environment"), "fa-music");
  assert.notEqual(channelIcon("interface"), "fa-music");
  assert.notEqual(channelIcon("environment"), channelIcon("interface"));
  assert.equal(channelIcon("bogus"), "fa-music");
});

test("labels come from Foundry's AUDIO_CHANNELS keys, and every Foundry channel has an icon", () => {
  const channels = { music: "AUDIO.CHANNELS.MUSIC.label", environment: "AUDIO.CHANNELS.ENVIRONMENT.label", interface: "AUDIO.CHANNELS.INTERFACE.label" };
  const localize = (k) => `<${k}>`;
  assert.equal(channelLabel("environment", { channels, localize }), "<AUDIO.CHANNELS.ENVIRONMENT.label>");
  assert.equal(channelLabel("x", { channels, localize }), "x");
  for (const ch of Object.keys(channels)) assert.ok(CHANNEL_ICONS[ch], ch);
});

test("decorate sets icon, tooltip, aria and drops inert; idempotent; restore puts Foundry's icon back", () => {
  const map = { s1: "music", s2: "environment", s3: "interface" };
  const resolve = (p, s) => (map[s] ? { channel: map[s], label: `L-${map[s]}` } : null);
  const root = fakeRoot([["p", "s1"], ["p", "s2"], ["p", "s3"], ["p", "gone"]]);
  assert.equal(decorateSoundRows(root, resolve), 3);
  assert.equal(decorateSoundRows(root, resolve), 3);
  const [a, b, c, d] = root.lis.map((l) => l.icon);
  assert.ok(a.classes.has("fa-music") && !a.classes.has("fa-tree"));
  assert.ok(b.classes.has("fa-tree") && !b.classes.has("fa-music"));
  assert.ok(c.classes.has("fa-bell") && !c.classes.has("fa-music"));
  assert.equal(b.dataset.tooltip, "L-environment");
  assert.equal(b.getAttribute("aria-label"), "L-environment");
  assert.equal(b.dataset.channel, "environment");
  assert.ok(!b.hasAttribute("inert"));
  assert.ok(d.classes.has("fa-music") && d.hasAttribute("inert") && !d.classes.has("tas-channel-icon"), "unresolved row untouched");
  // channel change: re-decorate swaps the glyph, no leftovers
  map.s2 = "interface";
  decorateSoundRows(root, resolve);
  assert.ok(b.classes.has("fa-bell") && !b.classes.has("fa-tree"));
  restoreSoundRows(root);
  for (const i of [a, b, c]) {
    assert.deepEqual([...i.classes].sort(), ["fa-music", "fa-thin"]);
    assert.ok(i.hasAttribute("inert"));
    assert.equal(i.dataset.tooltip, undefined);
    assert.equal(i.getAttribute("aria-label"), null);
  }
});

test("module.mjs imports it, and both languages carry the setting labels", () => {
  const src = readFileSync(new URL("../scripts/module.mjs", import.meta.url), "utf8");
  assert.match(src, /import "\.\/playlist-channel-icons\.mjs";/);
  for (const l of ["en", "pl"]) {
    const j = JSON.parse(readFileSync(new URL(`../lang/${l}.json`, import.meta.url), "utf8"));
    assert.ok(j["TAS.Settings.ChannelIcons.Name"] && j["TAS.Settings.ChannelIcons.Hint"], l);
  }
});
