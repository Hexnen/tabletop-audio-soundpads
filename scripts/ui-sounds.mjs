/**
 * UI SOUNDS: short interface cues another module plays for the ONE user who acted (a click on a sheet, an item dropped, ...).
 *
 * Reached as `game.modules.get("tabletop-audio-soundpads").api.ui` (set when the module's api object is, on "ready"); the hook
 * "tabletopAudioUiReady" (ui) fires once it is reachable there, so a consumer that started earlier can register then.
 *   v                          2 (1 + areas: the one click dispatcher, ui-press.mjs; a consumer that needs areas checks v >= 2)
 * SYSTEM-AGNOSTIC: this file knows no game system. Each system's module brings its own cue set (which file for which action) and
 * plays it from its own sheets; invincible-plus-ultra's sheet sounds are the first (the Invincible preset). Another system's module
 * registers the same way.
 *   register(owner, defs, about) -> CueSet  (re-registering an owner replaces its cues). `owner` = the registering module's id.
 *                              `about` = { name, use, icon } in the user's language: the module then shows in the SoundPads help (?)
 *                              and gear windows under "Modules using SoundPads", with a WORLD switch "ui:<owner>" (integrations.mjs);
 *                              while the GM has it off every play of that owner returns false. defs = { name: def }, def:
 *                                 module    the id of a sound pack module ON THE SERVER (installed; it need not be active nor made for
 *                                           this game system: its files are served either way; packs.mjs moduleOnServer). Not there
 *                                           -> that cue stays silent.
 *                                 files     path(s) inside that module; several = variants, picked at random (never the same twice
 *                                           in a row)
 *                                 level     target loudness in dBFS of the cue's attack (RMS of its first 250 ms after the start):
 *                                           the gain is computed per file from the decoded audio, so variants sound equally loud
 *                                 gain      a fixed gain instead (or, with level, a multiplier); never above maxGain (1)
 *                                 duration  seconds to play at most (from the start point), fadeOut ms before that end
 *                                 minGapMs  a repeat closer than this is dropped (rate limit; default 60)
 *                                 voices    at most this many of the cue at once; a new one stops the oldest (default 3)
 *                                 lead      false: play from the file's start (default: skip the leading silence, see leadIn)
 *                                 label     the cue's name in the user's language (the gear's volume slider; default: the key)
 *                              about.module: the module the row's status is read from when `owner` is not a module id (one module may
 *                              register several owners, each with its own switch: invincible-plus-ultra's sheets and its own UI)
 *   CueSet: { owner, names() (the cues that are playable), has(name), on() (the GM's switch), play(name, { event, gain }) -> bool,
 *             area(def) -> remover: a region of the page whose presses this owner answers (ui-press.mjs: ONE document listener for
 *                 every module; the innermost area decides; exactly one cue per press). Re-registering the owner drops its areas.
 *             ready (Promise: every file loaded and measured; it waits for the browser's audio unlock) }
 *   play(`${owner}.${name}`, opts)  the same from the api object
 *   volume(fullName)           the user's multiplier of that cue (1 = its default; set in the gear window)
 *   stats()                    { cues: [{ name, variants: [{ src, offset, gain, rmsDb, ready }] }], plays: the last 30 plays with
 *                                 their latency: inputMs (the event's timestamp -> the start call), outMs (the context's base +
 *                                 output latency), atMs (performance.now() of the start), areas, presses: the last 30 presses
 *                                 the dispatcher handled with its own cost in ms }
 *
 * VOLUME PER CUE (the owner, 2026-12-07): the gear window shows one slider per registered cue under its module's row (uiCueRows; built
 * from this registry, so another system's cue set gets its own sliders). CLIENT setting "uiVolumes" { "<owner>.<cue>": 0..2 }: a
 * multiplier of the cue's default gain (1 = 100% = the registering module's default), each user's own, like Foundry's Interface volume:
 * only the person who acts hears these sounds, so how loud they are is that person's choice. Applied on the next play (no re-register).
 * Playback is LOCAL (nothing is sent to other seats) on Foundry's Interface channel (game.audio.interface: the user's own Interface
 * volume applies) and goes through makeSound (local-mix.mjs: the one place a standalone Sound is made; Moinen's Sound Filters'
 * "everything" bar applies as to every one-shot of this module).
 * RESPONSIVENESS. Every file is loaded and decoded at registration (after the browser's audio unlock), its leading silence is measured
 * on the decoded samples and skipped (offset), and one loaded Sound per variant waits ready: Foundry's Sound#play of a loaded Sound
 * starts its buffer source synchronously (no await before AudioBufferSourceNode#start when there is no delay), so the sound starts in
 * the same task as the caller's event handler. The used Sound is replaced in the background.
 * Nothing plays before the audio unlock (game.audio.locked): such a play is dropped (returns false).
 */
import { makeSound, contextOf } from "./local-mix.mjs";
import { addPartner, integrationOn, uiKey } from "./integrations.mjs";
import { moduleOnServer } from "./packs.mjs";
import { addArea, removeAreas, cancelHeld, pressStats } from "./ui-press.mjs";

const MODULE_ID = "tabletop-audio-soundpads";
const CHANNEL = "interface";
const PLAYS_KEPT = 30;

/* ---------------------------------------------------------------- pure (node tests) */

const dbOf = (x) => 20 * Math.log10(Math.max(1e-9, x));

/**
 * Where the audible part of a decoded file starts: the first sample whose magnitude reaches `relDb` below the file's peak (any
 * channel), minus `preRollMs` so the attack's own rise is kept. -> { offset (s), peak (linear) }. Silence -> offset 0.
 */
export function leadIn(channels, sampleRate, { relDb = -24, preRollMs = 15 } = {}) {
  let peak = 0;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) { const a = Math.abs(ch[i]); if (a > peak) peak = a; }
  if (!(peak > 0) || !(sampleRate > 0)) return { offset: 0, peak: 0 };
  const th = peak * 10 ** (relDb / 20);
  let first = Infinity;
  for (const ch of channels) {
    for (let i = 0; i < ch.length && i < first; i++) if (Math.abs(ch[i]) >= th) { first = i; break; }
  }
  if (!Number.isFinite(first)) return { offset: 0, peak };
  return { offset: Math.max(0, first / sampleRate - preRollMs / 1000), peak };
}

/** The RMS (dBFS, channels averaged) of `windowMs` from `offset` s: the loudness of the cue's attack. */
export function attackDb(channels, sampleRate, offset = 0, windowMs = 250) {
  if (!channels.length || !(sampleRate > 0)) return -Infinity;
  const i0 = Math.max(0, Math.floor(offset * sampleRate)), n = Math.max(1, Math.floor(windowMs / 1000 * sampleRate));
  let sum = 0, count = 0;
  for (const ch of channels) {
    const end = Math.min(ch.length, i0 + n);
    for (let i = i0; i < end; i++) { sum += ch[i] * ch[i]; count++; }
  }
  return count ? dbOf(Math.sqrt(sum / count)) : -Infinity;
}

/** The gain of one file: `level` (target dBFS) against its measured attack, times `gain`; never above maxGain, never below 0. */
export function gainFor({ level = null, gain = 1, rmsDb = null, maxGain = 1 } = {}) {
  let g = Number.isFinite(Number(gain)) ? Number(gain) : 1;
  if (level !== null && level !== undefined && Number.isFinite(Number(level)) && Number.isFinite(rmsDb)) g *= 10 ** ((Number(level) - rmsDb) / 20);
  return Math.max(0, Math.min(maxGain, g));
}

/** A def as this file uses it (defaults filled, files as an array, the src paths built). null: no module or no file. */
export function normalizeDef(def) {
  if (!def || typeof def !== "object" || typeof def.module !== "string" || !def.module) return null;
  const files = (Array.isArray(def.files) ? def.files : [def.files]).filter((f) => typeof f === "string" && f);
  if (!files.length) return null;
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    module: def.module,
    srcs: files.map((f) => `modules/${def.module}/${f.replace(/^\/+/, "")}`),
    level: def.level === undefined || def.level === null ? null : num(def.level, null),
    gain: num(def.gain, 1),
    duration: def.duration === undefined || def.duration === null ? null : Math.max(0.05, num(def.duration, 0)),
    fadeOut: Math.max(0, num(def.fadeOut, 0)),
    minGapMs: Math.max(0, num(def.minGapMs, 60)),
    voices: Math.max(1, Math.floor(num(def.voices, 3))),
    lead: def.lead !== false,
    label: typeof def.label === "string" && def.label ? def.label : null
  };
}

/** The variant to play: random, never the index played last when there is a choice. */
export function pickVariant(count, last = -1, rnd = Math.random) {
  if (count <= 1) return 0;
  let i = Math.floor(rnd() * (count - 1));
  if (i >= last && last >= 0) i++;
  return Math.min(count - 1, i);
}

/* ---------------------------------------------------------------- Foundry */

const unlocked = () => !!globalThis.game?.audio && !game.audio.locked;
/* the GM's switch of an owner, cached: game.settings.get of a world setting searches every Setting and may build a document, too much
   for every click. Dropped when any switch changes (module.mjs fires "tabletopAudioIntegrationsChanged" on every client). */
const SWITCHES = new Map();
const switchOn = (key) => { let v = SWITCHES.get(key); if (v === undefined) { v = integrationOn(key); SWITCHES.set(key, v); } return v; };
const PLAYS = [];

class Variant {
  constructor(cue, src) { Object.assign(this, { cue, src }); this.offset = 0; this.gain = cue.def.gain; this.rmsDb = null; this.ready = null; this.failed = false; this.measured = false; }
  /** Load (decode) once, measure, keep one loaded Sound waiting. */
  prepare() {
    this.preparing ??= (async () => {
      try {
        // the pack must be on the server (installed; it need not be active, nor made for this game system): else silently nothing
        if (!(await moduleOnServer(this.cue.def.module))) { this.failed = true; return; }
        // the Interface context exists only after the audio unlock (before it, contextOf would hand back nothing and the Sound
        // would fall to the music context)
        if (game.audio.locked) await game.audio.unlock;
        const s = await makeSound(this.src, contextOf(CHANNEL));
        if (s.failed) { this.failed = true; return; }
        if (!this.measured) this.#measure(s);
        if (this.cue.dead) return;
        this.ready = s;
      } catch (err) { this.failed = true; console.warn(`${MODULE_ID} | ui sound ${this.src}`, err); }
      finally { this.preparing = null; }
    })();
    return this.preparing;
  }
  #measure(s) {
    this.measured = true;
    const b = s.buffer, d = this.cue.def;
    if (!b?.getChannelData) { this.gain = gainFor({ gain: d.gain }); return; }      // a long file streamed by an element: no samples to read
    const chans = Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i));
    const off = d.lead ? leadIn(chans, b.sampleRate).offset : 0;
    this.offset = Math.min(off, Math.max(0, b.duration - 0.05));
    this.rmsDb = attackDb(chans, b.sampleRate, this.offset);
    this.gain = gainFor({ level: d.level, gain: d.gain, rmsDb: this.rmsDb });
  }
  /** Start now; false when nothing could start synchronously (a fresh Sound is then made and started as soon as it is loaded). */
  play(volume, t0) {
    const d = this.cue.def;
    let s = this.ready;
    this.ready = null;
    const start = (sound) => {
      const left = Math.max(0.05, (sound.duration || 0) - this.offset);
      const dur = d.duration ? Math.min(d.duration, left) : null;
      const opts = { loop: false, volume: this.gain * volume, offset: this.offset };
      if (dur) opts.duration = dur;
      sound.play(opts).catch(() => {});
      if (dur && d.fadeOut > 0 && dur * 1000 > d.fadeOut) sound.schedule?.(() => { try { sound.fade(0, { duration: d.fadeOut }); } catch {} }, this.offset + dur - d.fadeOut / 1000);
      this.cue.track(sound);
      const ctx = contextOf(CHANNEL);
      PLAYS.push({ cue: this.cue.name, src: this.src, sync: sound === s, inputMs: t0.event, startMs: +(performance.now() - t0.call).toFixed(2),
        outMs: +((((ctx?.baseLatency) || 0) + ((ctx?.outputLatency) || 0)) * 1000).toFixed(1), atMs: +performance.now().toFixed(1), gain: +opts.volume.toFixed(3) });
      if (PLAYS.length > PLAYS_KEPT) PLAYS.shift();
    };
    if (s && !s.failed && s.loaded && !s.playing) {
      start(s);
      this.prepare();      // the next one, in the background (the buffer is cached: no fetch, no decode)
      return true;
    }
    makeSound(this.src, contextOf(CHANNEL)).then((fresh) => { if (!fresh.failed && !this.cue.dead) start(fresh); }).catch(() => {});
    this.prepare();
    return false;
  }
}

class Cue {
  constructor(name, def, key) {
    this.name = name; this.def = def; this.key = key; this.dead = false; this.last = -Infinity; this.lastVariant = -1; this.live = [];
    this.variants = def.srcs.map((src) => new Variant(this, src));
  }
  get playable() { return this.variants.some((v) => !v.failed); }
  play({ event = null, gain = 1 } = {}) {
    if (this.dead || !unlocked() || !switchOn(this.key)) return false;
    const now = performance.now();
    if (now - this.last < this.def.minGapMs) return false;
    const ok = this.variants.filter((v) => !v.failed);
    if (!ok.length) return false;
    this.last = now;
    cancelHeld();      // a dialog's / context menu's click waiting to sound: this cue (its action's own) is the press's one sound
    const idx = pickVariant(ok.length, this.lastVariant);
    this.lastVariant = idx;
    const inputMs = event && Number.isFinite(event.timeStamp) ? +(now - event.timeStamp).toFixed(2) : null;
    ok[idx].play(Math.max(0, Number(gain) || 0) * cueVolume(this.name), { call: now, event: inputMs });
    return true;
  }
  /** Keep at most `voices` playing: the oldest stops with a short fade. */
  track(sound) {
    this.live = this.live.filter((s) => s.playing);
    this.live.push(sound);
    while (this.live.length > this.def.voices) { const old = this.live.shift(); try { old.stop({ fade: 40 }); } catch {} }
  }
  end() {
    this.dead = true;
    for (const s of this.live) { try { s.stop({ fade: 40 }); } catch {} }
    this.live = [];
    for (const v of this.variants) v.ready = null;
  }
  stats() {
    return { name: this.name, module: this.def.module, variants: this.variants.map((v) => ({ src: v.src, offset: +v.offset.toFixed(4), gain: +v.gain.toFixed(3),
      rmsDb: v.rmsDb === null ? null : +v.rmsDb.toFixed(1), ready: !!v.ready, failed: v.failed })) };
  }
}

const CUES = new Map();      // `${owner}.${name}` -> Cue

/* ---------------------------------------------------------------- the user's volume per cue (client setting "uiVolumes") */
export const VOLUME_SETTING = "uiVolumes";
export const VOLUME_MAX = 2;
/** A stored multiplier as used: a number in 0..VOLUME_MAX, anything else = 1 (the default). Pure. */
export function volumeOf(stored, name) {
  const v = stored && typeof stored === "object" ? Number(stored[name]) : NaN;
  return Number.isFinite(v) ? Math.max(0, Math.min(VOLUME_MAX, v)) : 1;
}
/** A new stored object with `name` at `v` (1 removes the entry: only changes are kept). Never mutates. Pure. */
export function withVolume(stored, name, v) {
  const next = { ...(stored && typeof stored === "object" ? stored : {}) };
  const x = Math.max(0, Math.min(VOLUME_MAX, Number(v)));
  if (!Number.isFinite(x) || Math.abs(x - 1) < 1e-6) delete next[name]; else next[name] = +x.toFixed(3);
  return next;
}
/* read once, then kept by the setting's onChange: a play never parses the stored object (hot path: every click) */
let volumesCache = null;
const storedVolumes = () => {
  if (volumesCache) return volumesCache;
  try { return (volumesCache = game.settings.get(MODULE_ID, VOLUME_SETTING) ?? {}); } catch { return {}; }
};
export const cueVolume = (name) => volumeOf(storedVolumes(), name);
export function setCueVolume(name, v) { return game.settings.set(MODULE_ID, VOLUME_SETTING, withVolume(storedVolumes(), name, v)); }
/** The gear's slider rows of one registering module: [{ name, label, pct, isDefault }], in registration order. */
export function uiCueRows(owner) {
  return [...CUES.values()].filter((c) => c.name.startsWith(`${owner}.`) && !c.dead).map((c) => {
    const pct = Math.round(cueVolume(c.name) * 100);
    return { name: c.name, label: c.def.label ?? c.name.slice(owner.length + 1), pct, isDefault: pct === 100, playable: c.playable };
  });
}

function register(owner, defs = {}, about = {}) {
  owner = String(owner ?? "?");
  const key = uiKey(owner);
  addPartner({ id: owner, key, module: about?.module, name: about?.name, use: about?.use, icon: about?.icon });
  for (const [k, c] of [...CUES]) if (k.startsWith(`${owner}.`)) { c.end(); CUES.delete(k); }
  removeAreas(owner);
  const mine = new Map();
  for (const [name, raw] of Object.entries(defs ?? {})) {
    const def = normalizeDef(raw);
    if (!def) continue;      // (a pack that is not on the server: its variants fail their probe in prepare, the cue stays silent)
    const cue = new Cue(`${owner}.${name}`, def, key);
    CUES.set(cue.name, cue);
    mine.set(name, cue);
  }
  // load + measure (each load waits for the audio unlock by itself)
  const ready = Promise.all([...mine.values()].flatMap((c) => c.variants.map((v) => v.prepare()))).then(() => undefined);
  return Object.freeze({
    owner,
    ready,
    names: () => [...mine].filter(([, c]) => c.playable && !c.dead).map(([n]) => n),
    has: (name) => !!mine.get(name)?.playable,
    on: () => switchOn(key),
    play: (name, opts) => mine.get(name)?.play(opts) ?? false,
    area: (def) => addArea(owner, def, (name, event) => mine.get(name)?.play({ event }) ?? false)
  });
}

export const UI = Object.freeze({
  v: 2,
  register,
  play: (fullName, opts) => CUES.get(fullName)?.play(opts) ?? false,
  volume: cueVolume,      // the user's multiplier of a cue ("owner.name"), 1 = its default
  stats: () => ({ cues: [...CUES.values()].map((c) => c.stats()), plays: PLAYS.slice(), ...pressStats() })
});

/* ---------------------------------------------------------------- reachable as api.ui
   module.mjs builds the api object on "ready" (after its own awaits) and may build it again: whatever object is set as the module's
   `api` gets `ui`, and the hook says so once (after "ready"). Nothing in module.mjs has to know about this file. */
let announced = false;
function attach(api) {
  if (!api || typeof api !== "object" || Object.isFrozen(api)) return;
  if (!("ui" in api)) { try { api.ui = UI; } catch { return; } }
  if (announced) return;
  announced = true;
  const fire = () => Hooks.callAll("tabletopAudioUiReady", UI);
  if (game.ready) fire(); else Hooks.once("ready", fire);
}

Hooks.on?.("tabletopAudioIntegrationsChanged", () => SWITCHES.clear());
Hooks.once("init", () => {
  try {
    game.settings.register(MODULE_ID, VOLUME_SETTING, { scope: "client", config: false, type: Object, default: {},
      onChange: (v) => { volumesCache = v && typeof v === "object" ? v : {}; } });
  } catch (err) { console.warn(`${MODULE_ID} | ui sounds: volume setting`, err); }
  const mod = game.modules.get(MODULE_ID);
  if (!mod) return;
  let api = mod.api;
  try {
    Object.defineProperty(mod, "api", { configurable: true, enumerable: true, get: () => api, set: (v) => { api = v; attach(v); } });
  } catch (err) { console.warn(`${MODULE_ID} | ui sounds: api not reachable`, err); }
  attach(api);
});
