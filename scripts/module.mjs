import { SoundPadEngine } from "./engine.mjs";
import { SoundPadApp } from "./soundpad-app.mjs";
import { installAudioResolver, installPathGuards, runPathMigration } from "./paths.mjs";

export const MODULE_ID = "tabletop-audio-soundpads";
export const SOCKET = `module.${MODULE_ID}`;
const PADS_PATH = `modules/${MODULE_ID}/packs/pads`;
const SOUNDSCAPES_PATH = `modules/${MODULE_ID}/packs/soundscapes.json`;
export const SOUNDSCAPE_PAD = "_soundscapes";
// This browser tab. Every socket message carries it: a reply can be addressed to
// the one tab that asked, and receivers know which tab of a GM started a repeater
// (one GM user may have two tabs open; userConnected never fires for one of them).
const TAB_ID = foundry.utils.randomID(16);
const TAB_STORE = `${MODULE_ID}.tab`;

// --- single sync points (cleanup C6) ------------------------------------------
// Settings read (S9) and hook bag (S10) of dev-shared/sync-primitives.md live only
// here, so the later moinen-sync migration swaps these instead of every call site.
// Semantics unchanged. Function declarations: soundpad-app.mjs imports this module
// in a cycle, and hoisted functions are usable before module.mjs finishes evaluating.

/** Every read of this module's settings (throws before registration, like game.settings.get). */
export function getSetting(key) {
  return game.settings.get(MODULE_ID, key);
}

/** Hook bag: on/once like Hooks.on/Hooks.once (return the id), dispose() unhooks all. */
function scope() {
  const hooks = [];
  return {
    on(name, fn) { const id = Hooks.on(name, fn); hooks.push([name, id]); return id; },
    once(name, fn) { const id = Hooks.once(name, fn); hooks.push([name, id]); return id; },
    dispose() { for (const [name, id] of hooks.splice(0)) Hooks.off(name, id); }
  };
}
/** Hooks for the life of the page (never unhooked, as before). */
const life = scope();

/** Module-wide singletons, reachable via game.modules.get(MODULE_ID).api */
export const TAS = {
  engine: null,
  index: [],
  padCache: new Map(),
  soundscapes: null, // { genres:[], tracks:[] }
  /** Load (and memoize) a single pad descriptor. */
  async getPad(padId) {
    if (this.padCache.has(padId)) return this.padCache.get(padId);
    const pad = await foundry.utils.fetchJsonWithTimeout(`${PADS_PATH}/${padId}.json`);
    this.padCache.set(padId, pad);
    return pad;
  },
  /** Synthesize an engine "layer" from a soundscape track. */
  soundscapeLayer(track) {
    return {
      id: `ss_${track.num}`,
      label: track.title,
      type: "soundscape",
      loop: true,
      gain: 0.6,
      url: track.url,
      ogg: track.url,
      mp3: track.mp3 ?? track.url,
      local: track.local
    };
  },
  preferLocal() {
    return getSetting("audioSource") === "local";
  },
  canBroadcast() {
    return game.user.isGM && getSetting("broadcast");
  }
};

// --- settings ---------------------------------------------------------------

function registerSettings() {
  const { StringField, BooleanField } = foundry.data.fields;

  game.settings.register(MODULE_ID, "audioSource", {
    name: "TAS.Settings.AudioSource.Name",
    hint: "TAS.Settings.AudioSource.Hint",
    scope: "world",
    config: true,
    type: new StringField({
      required: true,
      initial: "local",
      choices: { local: "TAS.Settings.AudioSource.Local", cdn: "TAS.Settings.AudioSource.Cdn" }
    })
  });

  game.settings.register(MODULE_ID, "broadcast", {
    name: "TAS.Settings.Broadcast.Name",
    hint: "TAS.Settings.Broadcast.Hint",
    scope: "world",
    config: true,
    type: new BooleanField({ initial: true }),
    // Going "GM only" sends no more clearRepeat/stopManual messages, so players
    // drop the mirrored one-shots/repeaters they are still running, and a
    // co-GM drops the ones it mirrored from another GM (its own mix stays).
    // Players also re-sync the live-mix loops: GM only silences them, Broadcast
    // brings them back from the GM's last saved position.
    onChange: (value) => {
      if (!value) {
        if (game.user.isGM) TAS.engine?.stopMirrored();
        else TAS.engine?.stopManual();
      }
      // Repeaters set while "GM only" was on were never sent: hand them over now.
      if (value && game.user.isGM) resendRepeaters();
      if (!game.user.isGM) {
        for (const s of TAS.engine?.playlist?.sounds ?? []) {
          try { s.sync(); } catch (err) { console.warn(`${MODULE_ID} | re-sync failed`, err); }
        }
      }
    }
  });

  // Version of the one-time path migration (audio-cache -> Data/tabletop-audio, see paths.mjs).
  game.settings.register(MODULE_ID, "pathsVersion", {
    scope: "world",
    config: false,
    type: new foundry.data.fields.NumberField({ required: true, nullable: false, integer: true, min: 0, initial: 0 })
  });

  // Remembers the last-opened pad so the window reopens where you left it.
  game.settings.register(MODULE_ID, "lastPad", {
    scope: "client",
    config: false,
    type: new StringField({ required: false, initial: "" })
  });
}

// --- socket -----------------------------------------------------------------

function wireSocket() {
  // Foundry relays module socket messages with the sender's user id appended.
  // Only a GM's mix is mirrored — ignore anything a player client emits.
  game.socket.on(SOCKET, async (msg, senderId) => {
    if (!msg || typeof msg !== "object") return;
    // A player who joined or reloaded asks for the running repeaters (they live
    // only in the GM's memory and were sent once, when set). Any user may ask.
    if (msg.action === "sync") {
      // Answer only the tab that asked: a broadcast would restart every other
      // client's repeater countdown (setRepeat begins a fresh random wait).
      if (game.user.isGM) resendRepeaters(msg.tab);
      return;
    }
    if (!game.users.get(senderId)?.isGM) return;
    // A reply meant for another tab (see "sync").
    if (msg.to && msg.to !== TAB_ID) return;
    const { action } = msg;
    const eng = TAS.engine;
    const preferLocal = TAS.preferLocal();

    switch (action) {
      // Looping layers sync natively via PlaylistSound documents — only the
      // transient one-shots and auto-repeats are mirrored over the socket.
      case "oneshot": {
        const layer = await resolveLayer(msg);
        if (layer) await eng.playOneShot(msg.padId, layer, { volume: msg.volume, preferLocal, owner: senderId });
        break;
      }
      case "repeat": {
        const layer = await resolveLayer(msg);
        if (layer) eng.setRepeat(msg.padId, layer, msg.interval, { volume: msg.volume, preferLocal, owner: senderId, tab: msg.tab });
        break;
      }
      // A GM tab was reloaded or closed: its repeaters died with it, drop the
      // copies it started (its user may still be connected in another tab).
      case "tabGone":
        if (msg.gone === TAB_ID) resendRepeaters(); // a duplicated tab reused our id: we are alive
        else eng.clearRepeatsOfTab(senderId, msg.gone);
        break;
      case "clearRepeat":
        eng.clearRepeat(msg.padId, msg.layerId);
        break;
      case "stopManual":
        eng.stopManual();
        break;
    }
  });
}

export function emit(payload) {
  game.socket.emit(SOCKET, { ...payload, tab: TAB_ID });
}

// GM: send every repeater this GM's mix is running to the players again
// (a receiver's setRepeat clears its own copy first, so a resend never doubles).
// With `to` (a tab id) only that tab takes it.
function resendRepeaters(to) {
  if (!TAS.canBroadcast()) return;
  for (const { padId, layer, interval, volume, owner } of TAS.engine?.repeaterList() ?? []) {
    if (owner) continue; // mirrored from another GM: that GM resends its own
    emit({ action: "repeat", padId, layerId: layer.id, layer, interval, volume, ...(to ? { to } : {}) });
  }
}

// GM: the repeaters a previous load of this tab started (sessionStorage survives
// a reload) or this tab when it closes are gone; tell the others to drop them.
function announceTab() {
  if (!game.user.isGM) return;
  let prev = null;
  try {
    prev = window.sessionStorage.getItem(TAB_STORE);
    window.sessionStorage.setItem(TAB_STORE, TAB_ID);
  } catch {}
  if (prev && prev !== TAB_ID) emit({ action: "tabGone", gone: prev });
  // Best effort: the socket may already be closing.
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) emit({ action: "tabGone", gone: TAB_ID });
  });
}

// A soundscape message carries its own layer; pad messages reference a layerId.
async function resolveLayer(msg) {
  if (msg.layer) return msg.layer;
  const pad = await TAS.getPad(msg.padId).catch(() => null);
  return pad?.layers.find((l) => l.id === msg.layerId) ?? null;
}

// GM: delete a stopped module-created sound after its fade.
function cleanupStopped(doc) {
  if (!game.user.isGM || !doc) return;
  if (!doc.parent?.getFlag?.(MODULE_ID, "managed")) return;
  // Only sounds this module created (they carry a key flag) — a track the GM
  // added to the live-mix playlist by hand must not be deleted when stopped.
  if (!doc.getFlag(MODULE_ID, "key")) return;
  // Re-check: the layer may have been re-toggled on during the fade, or the
  // document already removed (by another GM / stopAll).
  window.setTimeout(() => {
    if (doc.playing || !doc.parent?.sounds.has(doc.id)) return;
    doc.delete().catch(() => {});
  }, 700);
}

// --- scene controls (the toolbar button) ------------------------------------

life.on("getSceneControlButtons", (controls) => {
  if (!game.user.isGM) return;
  // v13+ controls is a record keyed by control name.
  const sounds = controls.sounds ?? controls.find?.((c) => c.name === "sounds");
  if (!sounds) return;
  const tool = {
    name: "tas-soundpad",
    title: "TAS.OpenPad",
    icon: "fa-solid fa-record-vinyl",
    button: true,
    // v13+ sorts tools by `order`; without it the sort compares NaN.
    order: Array.isArray(sounds.tools) ? sounds.tools.length : Object.keys(sounds.tools ?? {}).length,
    // v13+ calls onChange; a legacy onClick would ALSO be called (with a
    // deprecation warning), opening the window twice.
    onChange: () => SoundPadApp.open()
  };
  if (Array.isArray(sounds.tools)) sounds.tools.push(tool);
  else sounds.tools[tool.name] = tool;
});

// --- lifecycle --------------------------------------------------------------

/** Re-render every SoundPad window (or only those already on screen). */
function rerenderApps({ renderedOnly = false } = {}) {
  for (const app of foundry.applications.instances.values()) {
    if (app instanceof SoundPadApp && (!renderedOnly || app.rendered)) app.render();
  }
}

// "GM only" (Broadcast off): loops, music and soundscapes are PlaylistSounds in the
// shared live-mix playlist, which Foundry plays on every client. A player client
// keeps that playlist silent while Broadcast is off (the GM still hears it).
function installGmOnlyGate() {
  const proto = CONFIG.PlaylistSound?.documentClass?.prototype;
  if (!proto?.sync) return;
  const sync = proto.sync;
  proto.sync = function (...args) {
    if (game.user && !game.user.isGM && this.parent?.getFlag?.(MODULE_ID, "managed")
      && !getSetting("broadcast")) {
      if (this.sound?.playing) this.sound.stop({ fade: this.fadeDuration, volume: 0 });
      return;
    }
    return sync.apply(this, args);
  };
}

// Foundry v14 PlaylistSound#_onUpdate (path/channel change) and #sync (a playing
// sound without a Sound yet) call _createSound, which THROWS while this client's
// audio is still locked (no click yet). The document data is already updated, but
// the throw aborts the remaining update callbacks of that batch on that client.
// The path migration rewrites playing sounds' paths, and the position saver
// updates playing loops every 10 s, so locked clients would hit it. While locked,
// give no Sound instead: sync() then does nothing, and Foundry's playlist
// collection syncs every playing sound itself once audio unlocks.
function installLockedCreateGuard() {
  const proto = CONFIG.PlaylistSound?.documentClass?.prototype;
  if (!proto?._createSound || proto._createSound.tasLocked) return;
  const create = proto._createSound;
  const guarded = function (...args) {
    if (game.audio?.locked) return null;
    return create.apply(this, args);
  };
  guarded.tasLocked = true;
  proto._createSound = guarded;
}

life.once("init", () => {
  registerSettings();
  installGmOnlyGate();
  installLockedCreateGuard();
  installPathGuards();
  installAudioResolver();
  TAS.engine = new SoundPadEngine();
});

life.once("ready", async () => {
  wireSocket();
  announceTab();
  // Ask the GM(s) for the repeaters already running (joined late or reloaded).
  // A co-GM asks too: it mirrors the other GM's repeaters.
  emit({ action: "sync" });
  try {
    const idx = await foundry.utils.fetchJsonWithTimeout(`${PADS_PATH}/index.json`);
    TAS.index = idx.pads ?? [];
  } catch (err) {
    console.error(`${MODULE_ID} | could not load pad index`, err);
    TAS.index = [];
  }

  try {
    TAS.soundscapes = await foundry.utils.fetchJsonWithTimeout(SOUNDSCAPES_PATH);
  } catch (err) {
    TAS.soundscapes = { genres: [], tracks: [] };
  }

  const mod = game.modules.get(MODULE_ID);
  if (mod) mod.api = { TAS, open: () => SoundPadApp.open() };

  // The scene-control button exists before "ready" (initializeUI runs while the
  // canvas is still loading), so a window opened that early rendered with no
  // pads/soundscapes — refresh it now that the data is in.
  rerenderApps({ renderedOnly: true });

  // GM, once per world: rewrite stored old audio paths (audio-cache moved out of the module).
  try {
    await runPathMigration(MODULE_ID);
  } catch (err) {
    console.error(`${MODULE_ID} | path migration failed`, err);
  }

  // Ensure the managed playlist exists (GM). Foundry then plays/syncs/resumes
  // every looping layer from its documents — including across reloads and for
  // players after the GM disconnects. Nothing else to restore.
  try {
    TAS.engine.initPlaylist();
    TAS.engine.startPositionSaver(); // GM: keep pausedTime fresh for resume + re-sync
    // A stopped sound's delayed delete (cleanupStopped) is lost if the GM reloads
    // or closes the tab within its fade window (e.g. Stop all, then F5): sweep
    // those leftovers once. cleanupStopped re-checks after the fade, so a sound
    // another GM is creating right now (created stopped, then played) survives.
    if (game.users.activeGM?.isSelf) {
      for (const s of TAS.engine.playlist?.sounds ?? []) {
        // A paused layer (playing:false + pausedTime) is kept for resume.
        if (!s.playing && !s.pausedTime) cleanupStopped(s);
      }
    }
  } catch (err) {
    console.error(`${MODULE_ID} | could not init playlist`, err);
  }

  // Keep the open window in step with native playlist sync on every client.
  const rerender = (doc) => {
    if (!doc?.parent?.getFlag?.(MODULE_ID, "managed")) return;
    rerenderApps();
  };
  // create/delete hooks receive (doc, options, userId) — no change diff.
  life.on("createPlaylistSound", (doc) => rerender(doc));
  life.on("deletePlaylistSound", (doc) => rerender(doc));
  // The 10s position-saver only touches pausedTime — don't re-render for that.
  const onlyPosition = (changes) =>
    !!changes && Object.keys(changes).every((k) => k === "pausedTime" || k === "_id");
  // One handler: re-render (above), then tidy up managed sounds once they stop
  // (manual stop or a one-shot that reached its end) — delete after the fade so
  // it doesn't cut off. Stops normally arrive as an updatePlaylist sounds diff
  // (see below); a direct PlaylistSound update to playing:false is handled here.
  // A pause (Playlists sidebar: playing:false + pausedTime) is not a stop: keep
  // the layer so it can be resumed.
  life.on("updatePlaylistSound", (doc, changes) => {
    if (!onlyPosition(changes)) rerender(doc);
    if (changes?.playing === false && !changes.pausedTime) cleanupStopped(doc);
  });
  // Playlist#playSound / #stopSound / #stopAll and a sound ending on its own
  // (Playlist#_onSoundEnd) all update the PARENT playlist with a `sounds` diff,
  // so they fire updatePlaylist only — never updatePlaylistSound.
  // Foundry's own playlist Stop (Playlist#stopAll) sends {playing:false} without
  // pausedTime; the position saver keeps a pausedTime on every playing loop, and
  // PlaylistSound#sync stops with no fade when pausedTime is set (a hard cut). Mark
  // such a stop as a stop (pausedTime:null), as Playlist#stopSound does, so it fades.
  life.on("preUpdatePlaylist", (playlist, changes) => {
    if (!playlist?.getFlag?.(MODULE_ID, "managed") || !Array.isArray(changes?.sounds)) return;
    for (const c of changes.sounds) {
      if (c?.playing === false && !("pausedTime" in c)) c.pausedTime = null;
    }
  });
  life.on("updatePlaylist", (playlist, changes) => {
    if (!playlist?.getFlag?.(MODULE_ID, "managed") || !Array.isArray(changes?.sounds)) return;
    for (const c of changes.sounds) {
      if (c?.playing === false) cleanupStopped(playlist.sounds.get(c._id));
    }
    if (changes.sounds.every(onlyPosition) && Object.keys(changes).every((k) => k === "sounds" || k === "_id")) return;
    rerenderApps();
  });

  // Mirrored repeaters live only in memory on each player; when a GM leaves
  // (or reloads) the GM-side repeaters are gone and nothing would ever send a
  // clearRepeat, so players stop their mirrored transient sounds too.
  // Only the sounds that GM started: another GM's mix keeps playing. A co-GM
  // mirrors that GM's sounds too, so it drops them the same way.
  life.on("userConnected", (user, connected) => {
    if (connected || !user?.isGM || user.isSelf) return;
    TAS.engine?.stopManual(user.id);
  });

  console.log(`${MODULE_ID} | ready — ${TAS.index.length} pads`);
});
