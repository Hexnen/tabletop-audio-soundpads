/**
 * Multi-hit sounds ("Shout x4": one file, several hits) outside the SoundPad.
 *
 * The pad plays such a layer as ONE random hit per trigger (layer.sprites, a list of {offset, duration} segments; engine.mjs).
 * A sound dragged out of the pad (drag.mjs) carries the same list as a flag, and this file makes Foundry's own playback of
 * those documents play one hit too:
 *   flags["tabletop-audio-soundpads"] = { sprites: [{offset, duration}...], spritePath: <path>, spriteSeed: <int> }
 * `spritePath` is the path the list belongs to: a sound whose path was changed afterwards (or one without the flag, e.g.
 * made by the earlier drag code) plays the whole file exactly as before.
 *
 * How (no libWrapper needed, composes with Moinen's Sound Filters which wraps the same method):
 *   - PlaylistSound#_createSound and AmbientSound#_createSound are wrapped; for a flagged document the Sound they return gets
 *     a few INSTANCE overrides (spriteize): play() turns any play request into one hit, using Foundry's own audio-sprite
 *     playback options (loopStart/loopEnd/offset/duration, Sound#play docs), so the hit ends NATURALLY and Foundry's normal
 *     "end" handling runs (a playlist moves on / stops the sound, exactly as at the end of a file).
 *   - Repeat (PlaylistSound.repeat, and AmbientSound which always loops) = a NEW random hit every period P (the longest
 *     hit + BREATH_S): like the pad's auto-repeat, not the same hit stuck in a loop, and never the whole file. Between hits
 *     the Sound waits with Foundry's own `delay` (state STARTING, so it still counts as playing and stop() cancels it).
 *   - Same hit on every client: a playlist play draws a seed when it starts (preUpdate hooks put it in the same update that
 *     sets playing:true, so every client reads it), hit i = pick(seed, i). An AmbientSound has no shared start, so it runs on
 *     the server clock: slot k = floor(serverTime / P) plays pick(hash(path), k); late joiners land on the same slot.
 *
 * The first part is pure (tested with node); the Foundry glue only touches globals when called.
 */

const MODULE_ID = "tabletop-audio-soundpads";
/** Silence after the longest hit before the next one when a multi-hit sound repeats. */
export const BREATH_S = 0.25;
/** A clock slot whose hit has less than this left is skipped (wait for the next one) instead of starting a blip. */
const MIN_REST_S = 0.1;
/** How long a map drop of a multi-hit sound waits for its AmbientSound to be created (the sheet may stay open). */
const DROP_TTL_MS = 30 * 60 * 1000;
const SPRITED = Symbol("tas-sprited");

/** Valid segments of a list ({offset >= 0, duration > 0}), as plain objects; [] when none. */
export function validSprites(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => Number.isFinite(s?.offset) && s.offset >= 0 && Number.isFinite(s?.duration) && s.duration > 0)
    .map(({ offset, duration }) => ({ offset, duration }));
}

/** One segment of a list for a random number r in [0, 1) (Math.random by default). THE pick, shared with the engine. */
export function pickSprite(sprites, r = Math.random()) {
  if (!sprites?.length) return null;
  return sprites[Math.min(sprites.length - 1, Math.max(0, Math.floor(r * sprites.length)))];
}

/** FNV-1a hash of a string (uint32). */
export function hashString(str) {
  let h = 0x811c9dc5;
  for (const ch of String(str)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** murmur3's 32-bit finaliser: every input bit flips about half the output bits. */
function fmix32(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Deterministic number in [0, 1) for (seed, i): the same on every client, unrelated for neighbouring i. */
export function seededRandom(seed, i = 0) {
  return fmix32(((seed >>> 0) ^ fmix32((i + 0x9e3779b9) >>> 0)) >>> 0) / 4294967296;
}

/** A fresh random seed (uint32). */
export function newSeed() {
  return Math.floor(Math.random() * 4294967296) >>> 0;
}

/** The segment holding file time t, or null. */
export function segmentAt(sprites, t) {
  if (!Number.isFinite(t)) return null;
  return sprites.find((s) => t >= s.offset && t < s.offset + s.duration) ?? null;
}

/** Time between hit starts when a multi-hit sound repeats. */
export function periodOf(sprites) {
  return Math.max(0.2, ...sprites.map((s) => s.duration)) + BREATH_S;
}

/** Flags a dragged sound carries for a layer with segments (null when it has none). */
export function spriteFlags(layer, path) {
  const sprites = validSprites(layer?.sprites);
  return sprites.length && path ? { sprites, spritePath: path } : null;
}

/** The segments a PlaylistSound/AmbientSound document plays as hits, or null (whole file). */
export function spritesOf(doc) {
  const f = doc?.flags?.[MODULE_ID];
  if (!f || !doc.path || f.spritePath !== doc.path) return null;
  const sprites = validSprites(f.sprites);
  return sprites.length ? sprites : null;
}

/**
 * Hit i of a playlist play with `seed`. `resumeAt` (a file time, the document's pausedTime) resumes inside the hit holding it.
 * Hits after the first wait so that each starts one period after the previous one started (`prev` = the previous segment).
 */
export function playlistHit(sprites, seed, i, { resumeAt, prev } = {}) {
  if (i === 0 && resumeAt > 0) {
    const seg = segmentAt(sprites, resumeAt);
    if (seg) return { seg, within: resumeAt - seg.offset, delay: 0 };
  }
  const seg = pickSprite(sprites, seededRandom(seed, i));
  const delay = prev ? Math.max(0, periodOf(sprites) - prev.duration) : 0;
  return { seg, within: 0, delay };
}

/** The hit of a shared-clock loop at time t (s): inside the current slot's hit, else the next slot's after a delay. */
export function clockHit(sprites, seed, t) {
  const P = periodOf(sprites);
  const k = Math.floor(t / P);
  const within = t - k * P;
  const seg = pickSprite(sprites, seededRandom(seed, k));
  if (within < seg.duration - MIN_REST_S) return { seg, within, delay: 0, slot: k };
  return { seg: pickSprite(sprites, seededRandom(seed, k + 1)), within: 0, delay: (k + 1) * P - t, slot: k + 1 };
}

/**
 * Make a Sound play hits. `planner.first(options)` plans the hit of a play request (options as given to Sound#play),
 * `planner.next(prevSeg)` the next hit while looping. Instance overrides only:
 *   play         one hit via the audio-sprite options; `loop` is remembered, never passed (each hit ends on its own)
 *   loop         get/set the remembered loop (PlaylistSound#sync compares and sets it; off = this hit ends, then "end")
 *   fade         remembers the last target volume (a natural end stops at volume 0; the next hit restores this one)
 *   dispatchEvent  while looping, a hit's natural "end" starts the next hit instead of ending the sound
 * A streamed (non-buffer, > 10 min) file plays whole: sprite offsets need the buffer. Idempotent.
 */
export function spriteize(sound, planner) {
  if (!sound || sound[SPRITED]) return sound;
  const st = { loop: false, vol: undefined, seg: null };
  const basePlay = sound.play;
  const baseFade = sound.fade;
  const baseDispatch = sound.dispatchEvent;

  const playHit = (snd, { seg, within = 0, delay = 0 }, options) => {
    st.seg = seg;
    return basePlay.call(snd, {
      ...options,
      loop: false,
      loopStart: seg.offset,
      loopEnd: seg.offset + seg.duration,
      offset: seg.offset + within,
      duration: seg.duration - within,
      delay
    });
  };

  Object.defineProperty(sound, SPRITED, { value: true });
  Object.defineProperty(sound, "loop", {
    configurable: true,
    get: () => st.loop,
    set: (v) => { st.loop = !!v; }
  });
  sound.fade = function (volume, ...rest) {
    if (Number.isFinite(volume)) st.vol = volume;
    return baseFade.call(this, volume, ...rest);
  };
  sound.play = function (options = {}) {
    if (options.loop !== undefined) st.loop = !!options.loop;
    if (Number.isFinite(options.volume)) st.vol = options.volume;
    if (!this.buffer) {
      st.seg = null;
      return basePlay.call(this, options);
    }
    let plan;
    try {
      plan = planner.first(options);
    } catch (err) {
      console.warn(`${MODULE_ID} | multi-hit plan failed, playing the whole file`, err);
    }
    if (!plan?.seg) {
      st.seg = null;
      return basePlay.call(this, options);
    }
    return playHit(this, plan, options);
  };
  sound.dispatchEvent = function (event) {
    if (event?.type === "end" && st.loop && st.seg) {
      try {
        const plan = planner.next(st.seg);
        if (plan?.seg) {
          playHit(this, plan, { volume: st.vol, fade: 0 });
          return true;
        }
      } catch (err) {
        console.warn(`${MODULE_ID} | multi-hit repeat failed`, err);
      }
    }
    return baseDispatch.call(this, event);
  };
  return sound;
}

/** Planner of a PlaylistSound: hit i of the play's seed (read when each play starts). */
export function playlistPlanner(sprites, seedOf) {
  let i = 0;
  let seed = 0;
  return {
    first(options) {
      i = 0;
      seed = seedOf();
      return playlistHit(sprites, seed, 0, { resumeAt: Number(options?.offset) });
    },
    next(prev) {
      i += 1;
      return playlistHit(sprites, seed, i, { prev });
    }
  };
}

/** Planner of an AmbientSound: the shared clock (seconds from `now()`). */
export function clockPlanner(sprites, seed, now) {
  return { first: () => clockHit(sprites, seed, now()), next: () => clockHit(sprites, seed, now()) };
}

// --- Foundry glue ---------------------------------------------------------------

/** Map drops waiting for their AmbientSound: path -> {sprites, at}. */
const pendingDrops = new Map();
/** One hit-playing Sound per path for AmbientSounds (Foundry shares one per path too; ours stays out of its singleton cache). */
const ambientSounds = new Map();

function wrapCreateSound(cls, label, wrap) {
  const proto = cls?.prototype;
  const original = proto?._createSound;
  if (typeof original !== "function" || original[SPRITED]) return;
  const wrapped = function (...args) {
    try {
      const out = wrap.call(this, original, args);
      if (out !== undefined) return out;
    } catch (err) {
      console.warn(`${MODULE_ID} | multi-hit ${label} failed, playing the whole file`, err);
    }
    return original.apply(this, args);
  };
  Object.defineProperty(wrapped, SPRITED, { value: true });
  proto._createSound = wrapped;
}

function serverSeconds() {
  const ms = game.time?.serverTime;
  return (Number.isFinite(ms) ? ms : Date.now()) / 1000;
}

/** Wire hit playback for PlaylistSound + AmbientSound documents carrying segments (call on "init", every client). */
export function installSpritePlayback() {
  wrapCreateSound(CONFIG.PlaylistSound?.documentClass, "playlist sound", function (original, args) {
    const sprites = spritesOf(this);
    if (!sprites) return undefined;
    const sound = original.apply(this, args);
    if (!sound) return sound;
    return spriteize(sound, playlistPlanner(sprites, () => {
      const seed = Number(this.getFlag(MODULE_ID, "spriteSeed"));
      return Number.isFinite(seed) ? seed : hashString(this.uuid);
    }));
  });

  wrapCreateSound(CONFIG.AmbientSound?.objectClass, "ambient sound", function () {
    const doc = this.document;
    const sprites = spritesOf(doc);
    if (!sprites || !this.id) return undefined;
    const known = ambientSounds.get(doc.path);
    if (known) return known;
    const sound = game.audio.create({ src: doc.path, context: game.audio.environment, singleton: false });
    spriteize(sound, clockPlanner(sprites, hashString(doc.path), serverSeconds));
    ambientSounds.set(doc.path, sound);
    return sound;
  });

  // A play start draws the seed of the hits, in the SAME update that sets playing:true (every client reads it).
  const seedIfStarting = (sound, change) => {
    if (change?.playing !== true || sound?.playing || !spritesOf(sound)) return;
    foundry.utils.setProperty(change, `flags.${MODULE_ID}.spriteSeed`, newSeed());
  };
  Hooks.on("preUpdatePlaylist", (playlist, changed) => {
    if (!Array.isArray(changed?.sounds)) return;
    for (const u of changed.sounds) seedIfStarting(playlist.sounds.get(u?._id), u);
  });
  Hooks.on("preUpdatePlaylistSound", (sound, changed) => seedIfStarting(sound, changed));
  Hooks.on("preCreatePlaylistSound", (sound, data) => {
    if (data?.playing && spritesOf(sound)) sound.updateSource({ [`flags.${MODULE_ID}.spriteSeed`]: newSeed() });
  });

  // AmbientSounds: Foundry's map drop keeps only path + volume of the dragged sound, so remember the segments of a
  // multi-hit drop and put them on the AmbientSound created from it (same path, when its sheet is saved).
  Hooks.on("dropCanvasData", (canvas, data) => {
    if (data?.type !== "PlaylistSound") return;
    const src = data.data ?? (data.uuid ? foundry.utils.fromUuidSync(data.uuid) : null);
    const sprites = spritesOf(src);
    if (sprites) pendingDrops.set(src.path, { sprites, at: Date.now() });
  });
  Hooks.on("preCreateAmbientSound", (doc) => {
    if (doc.flags?.[MODULE_ID]?.sprites) return;
    const p = pendingDrops.get(doc.path);
    if (!p) return;
    pendingDrops.delete(doc.path);
    if (Date.now() - p.at > DROP_TTL_MS) return;
    doc.updateSource({ [`flags.${MODULE_ID}`]: { sprites: p.sprites, spritePath: doc.path } });
  });
}
