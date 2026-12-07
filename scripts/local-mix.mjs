/**
 * LOCAL MIX: a small public playback service for OTHER modules (moinen-maps' weather first, its destruction later).
 *
 * Why a second path beside the engine: the pad's loops are GM-owned PlaylistSound documents (one DB write per change, the GM's
 * position decides), which suits a GM mixing by hand. A module whose sound is a pure function of shared state (the map's weather:
 * the scene flag + the shared clock) computes the same mix on every seat by itself; it needs LOCAL sounds whose gain it moves many
 * times a second, with no document and no socket. This file is that service; the pad's descriptors stay the catalogue.
 *
 * Reached as `game.modules.get("tabletop-audio-soundpads").api.local` (set on "ready"), version `v` 1:
 *   v                       1
 *   layer(padId, layerId)   -> Promise<{ src, label, gain, loop, type, sprites } | null>  a pad layer's LOCAL file (null: no pad, no
 *                           layer or no local copy - the CDN cannot be streamed, README). `gain` is the pad's raw default gain.
 *   mix(owner, { maxShots })-> a Mix (one per caller; `owner` names it in stats): see the class below.
 *   mixes()                 the live mixes (stats for checks)
 * Every sound goes to a Foundry audio channel (default "environment": each seat's own Environment volume is its personal loudness)
 * and follows Moinen's Sound Filters' "everything" bar like the pad's one-shots (makeSound).
 * Nothing here plays before the browser's audio unlock (game.audio.locked): beds wait for it, one-shots are dropped.
 * The owner can switch the service off for the world (the window's gear, integrations.mjs "localApi"): then `api.local` is null,
 * `api.localOff` is true and every mix is closed; switched on again, "tabletopAudioLocalReady" fires once more.
 */

const FILTERS_ID = "moinens-sound-filters";
/** The owner's switch for the Sound Filters hookup (integrations.mjs "soundFilters"; set by module.mjs, on when unset). */
let filtersAllowed = () => true;
export function setFiltersGate(fn) { filtersAllowed = typeof fn === "function" ? fn : () => true; }
/** A bed left at gain 0 this long is stopped (its buffer stays cached); it starts again when it is raised. */
const IDLE_STOP_MS = 4000;

/** The audio context of a channel ("environment" | "music" | "interface"). */
export function contextOf(channel = "environment") {
  const a = game.audio;
  return a?.[channel] ?? a?.environment ?? a?.music;
}

/**
 * THE one place a standalone Sound is made (the engine's one-shots and this service): not a singleton (overlapping plays), loaded,
 * then put on Moinen's Sound Filters' "everything" rack when that module is on. Only after a successful load: a failed Sound never
 * plays, so it never fires the stop/end that removes its rack (the rack would leak).
 */
export async function makeSound(src, context) {
  const sound = game.audio.create({ src, context, singleton: false, autoplay: false });
  await sound.load();
  try {
    if (!sound.failed && filtersAllowed() && game.modules.get(FILTERS_ID)?.active) game.modules.get(FILTERS_ID).api?.attachGlobal?.(sound);
  } catch (err) {
    console.warn("tabletop-audio-soundpads | sound filters unavailable", err);
  }
  return sound;
}

const ready = () => !!game.audio && !game.audio.locked;

/**
 * A BED: one looping file whose gain the caller moves (`to`). Starts on the first gain above 0 (at `offset` s into the file, so two
 * beds of one storm do not breathe together), stops after IDLE_STOP_MS at 0, never throws.
 */
class Bed {
  constructor(mix, id, src, { channel = "environment", offset = 0 } = {}) {
    Object.assign(this, { mix, id, src, channel, offset });
    this.sound = null; this.loading = null; this.target = 0; this.zeroSince = 0; this.failed = false; this.dead = false;
  }
  /** Ramp to raw gain `g` over `ms` (linear, on the audio clock). */
  to(g, ms = 250) {
    const v = Math.max(0, Number(g) || 0);
    this.target = v;
    if ( this.dead || this.failed ) return;
    if ( v <= 0.0001 ) {
      if ( !this.sound?.playing ) return;
      this.zeroSince ||= performance.now();
      this.#fade(0, ms);
      if ( performance.now() - this.zeroSince > IDLE_STOP_MS ) this.#stop(0);
      return;
    }
    this.zeroSince = 0;
    if ( this.sound?.playing ) { this.#fade(v, ms); return; }
    this.#start(ms);
  }
  #fade(v, ms) { try { this.sound.fade(v, { duration: Math.max(20, ms) }); } catch {} }
  async #start(ms) {
    if ( this.loading || !ready() ) return;
    this.loading = (async () => {
      try {
        this.sound ??= await makeSound(this.src, contextOf(this.channel));
        if ( this.sound.failed ) { this.failed = true; return; }
        if ( this.dead || this.target <= 0.0001 || this.sound.playing ) return;
        const dur = this.sound.duration || 0;
        await this.sound.play({ loop: true, volume: 0, offset: dur ? this.offset % dur : 0 });
        if ( !this.dead ) this.#fade(this.target, ms);
      } catch (err) { this.failed = true; console.warn(`tabletop-audio-soundpads | local bed ${this.id}`, err); }
      finally { this.loading = null; }
    })();
  }
  #stop(fadeMs) {
    const s = this.sound;
    if ( !s?.playing ) return;
    try { if ( fadeMs > 0 ) s.stop({ fade: fadeMs }); else s.stop(); } catch {}
  }
  /** Fade out and forget. */
  end(fadeMs = 600) { this.dead = true; this.target = 0; this.#stop(fadeMs); }
  /** What is really heard now: the audio graph's gain, not the target. */
  stats() { return { id: this.id, src: this.src, target: +this.target.toFixed(4), gain: +(Number(this.sound?.gain?.value) || 0).toFixed(4), playing: !!this.sound?.playing, failed: this.failed }; }
}

/**
 * A MIX: one caller's beds and one-shots, so the caller can end everything at once (scene change, its switch off).
 *   bed(id, src, { channel, offset })   the bed of that id (made once; `src` fixed at first call)
 *   shot(src, { delay ms, offset s, duration s, gain, fadeOut ms, prio, key, channel })  a one-shot `delay` ms from now (a negative
 *       delay = late: it starts that far into the file, or is dropped when nothing of it is left). At most `maxShots` at once: a new
 *       one with a prio not above every playing one is dropped, else the lowest-prio oldest playing one fades out. -> Promise<bool>
 *   preload(srcs)                       load (and cache) files ahead, so the first shot is on time
 *   cut(key, { delay ms, fade ms })     cut that one-shot later (the caller's own limit decided it after it started) -> bool
 *   end(fadeMs)                         every bed and shot out
 *   stats()                             { owner, beds: [...], shots: [{ key, src, prio, gain, playing }] }
 */
class Mix {
  constructor(owner, { maxShots = 4 } = {}) {
    this.owner = owner; this.maxShots = maxShots; this.beds = new Map(); this.shots = []; this.dead = false; this.dropped = 0;
  }
  bed(id, src, opts = {}) {
    let b = this.beds.get(id);
    if ( !b || b.dead ) { b = new Bed(this, id, src, opts); this.beds.set(id, b); }
    return b;
  }
  async preload(srcs = []) {
    if ( !ready() ) return;
    await Promise.all([...new Set(srcs)].filter(Boolean).map(async (src) => {
      try { if ( !game.audio.buffers?.getBuffer?.(src) ) await makeSound(src, contextOf()); } catch {}
    }));
  }
  async shot(src, { delay = 0, offset = 0, duration = null, gain = 1, fadeOut = 0, prio = 0, key = src, channel = "environment" } = {}) {
    if ( this.dead || !src || !ready() ) return false;
    const live = this.shots.filter((s) => s.sound.playing || s.pending);
    if ( live.length >= this.maxShots ) {
      const low = live.reduce((a, s) => (s.prio < a.prio || (s.prio === a.prio && s.t0 < a.t0) ? s : a));
      if ( prio <= low.prio ) { this.dropped++; return false; }
      try { low.sound.stop({ fade: 300 }); } catch {}
      low.pending = false;
    }
    const entry = { key, src, prio, gain, t0: performance.now(), pending: true, sound: null };
    this.shots.push(entry);
    try {
      const sound = entry.sound = await makeSound(src, contextOf(channel));
      if ( sound.failed || this.dead ) { entry.pending = false; return false; }
      // (late: the time spent loading counts too)
      const late = -(delay - (performance.now() - entry.t0));
      let off = Math.max(0, Number(offset) || 0), dur = duration;
      if ( late > 0 ) { off += late / 1000; if ( dur !== null ) dur -= late / 1000; }
      const left = (sound.duration || 0) - off;
      if ( left <= 0.05 || (dur !== null && dur <= 0.05) ) { entry.pending = false; this.dropped++; return false; }
      const opts = { loop: false, volume: gain, offset: off, delay: Math.max(0, -late) / 1000 };
      if ( dur !== null ) opts.duration = Math.min(dur, left);
      const playFor = opts.duration ?? left;
      sound.play(opts).then(() => {
        entry.pending = false;
        if ( fadeOut > 0 && playFor * 1000 > fadeOut ) sound.schedule?.(() => { try { sound.fade(0, { duration: fadeOut }); } catch {} }, off + playFor - fadeOut / 1000);
      }).catch(() => { entry.pending = false; });
      const drop = () => { const i = this.shots.indexOf(entry); if ( i >= 0 ) this.shots.splice(i, 1); };
      sound.addEventListener?.("stop", drop, { once: true });
      sound.addEventListener?.("end", drop, { once: true });
      return true;
    } catch (err) {
      entry.pending = false;
      console.warn(`tabletop-audio-soundpads | local shot ${src}`, err);
      return false;
    }
  }
  /** Cut the one-shot(s) of `key` `delay` ms from now with a fade (a caller's own voice limit decided it after the shot started). */
  cut(key, { delay = 0, fade = 300 } = {}) {
    const hit = this.shots.filter((s) => s.key === key);
    for ( const s of hit ) {
      const go = () => { try { if ( s.sound?.playing ) s.sound.stop({ fade }); } catch {} };
      clearTimeout(s.cutTimer);
      if ( delay > 0 ) s.cutTimer = setTimeout(go, delay); else go();
    }
    return hit.length > 0;
  }
  end(fadeMs = 600) {
    for ( const s of this.shots ) clearTimeout(s.cutTimer);
    for ( const b of this.beds.values() ) b.end(fadeMs);
    this.beds.clear();
    for ( const s of this.shots ) { try { s.sound?.stop({ fade: fadeMs }); } catch {} }
    this.shots = [];
  }
  close(fadeMs = 600) { this.end(fadeMs); this.dead = true; MIXES.delete(this); }
  stats() {
    return { owner: this.owner, dropped: this.dropped, beds: [...this.beds.values()].map((b) => b.stats()),
      shots: this.shots.map((s) => ({ key: s.key, src: s.src, prio: s.prio, gain: +(Number(s.sound?.gain?.value) || 0).toFixed(4), playing: !!s.sound?.playing, pending: s.pending })) };
  }
}

const MIXES = new Set();

/** End and close every caller's mix (the service was switched off): a caller that keeps its Mix gets silence, not an error. */
export function closeAllMixes(fadeMs = 600) {
  for ( const m of [...MIXES] ) m.close(fadeMs);
}

/** The service object for `api.local`; `getPad(padId)` = the module's pad loader (TAS.getPad), `localSrc(layer)` its local path. */
export function createLocalApi({ getPad, localSrc }) {
  return Object.freeze({
    v: 1,
    async layer(padId, layerId) {
      try {
        const pad = await getPad(padId), l = pad?.layers?.find((x) => x.id === layerId);
        const src = l ? localSrc(l) : null;
        if ( !src ) return null;
        return { src, label: l.label ?? l.id, gain: Number(l.gain) || 0.5, loop: l.loop !== false && l.type !== "oneshot", type: l.type, sprites: l.sprites ?? null };
      } catch { return null; }
    },
    mix(owner, opts) { const m = new Mix(String(owner ?? "?"), opts); MIXES.add(m); return m; },
    mixes: () => [...MIXES].map((m) => m.stats())
  });
}
