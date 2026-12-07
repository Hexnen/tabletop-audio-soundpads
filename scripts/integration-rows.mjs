/**
 * The rows of the help (?) and gear windows, built from the one list of packs (PACK_SOURCES), the pad index, the soundscape list
 * and the switches (integrations.mjs). Pure: every Foundry read comes in as an argument (node tests).
 */

import { packKey } from "./integrations.mjs";

/** Modules SoundPads works with (not sound packs): id, what it uses, its switch. */
export const PARTNERS = Object.freeze([
  Object.freeze({ id: "moinen-maps", key: "localApi", name: "TAS.Info.Partner.mapsName", icon: "fa-solid fa-cloud-bolt", use: "TAS.Info.Partner.maps" }),
  Object.freeze({ id: "moinens-sound-filters", key: "soundFilters", name: "TAS.Info.Partner.filtersName", icon: "fa-solid fa-sliders", use: "TAS.Info.Partner.filters" })
]);

/** i18n key of a status ("active" | "readable" | "installed" | "missing" | "unknown"). */
export const statusKey = (state) => `TAS.Info.Status.${state === "unknown" ? "missing" : state}`;

/**
 * One row per pack, in PACK_SOURCES order.
 *   status(source) -> { state, modules:[{id,state}] }   counts(id) -> { groups, sounds }   on(key) -> bool
 * A pack with several modules (Game Audio Bundle 1-4) also says how many of them are active ("2/4").
 */
export function packRows(sources, { status, counts, on }) {
  return sources.map((s) => {
    const st = status(s);
    const active = st.modules.filter((m) => m.state === "active").length;
    const c = counts(s.id) ?? {};
    const key = packKey(s.id);
    return {
      id: s.id, key, label: s.label, icon: s.icon, credit: s.credit, link: s.link ?? null,
      state: st.state, statusKey: statusKey(st.state),
      parts: s.modules.length > 1 ? `${active}/${s.modules.length}` : "",
      modules: st.modules.map((m) => m.id).join(", "),
      on: on(key),
      // A tab can be shown at all (its modules are there): only then is the switch meaningful now.
      usable: st.state === "active" || st.state === "readable",
      groups: c.groups ?? null, sounds: c.sounds ?? null
    };
  });
}

/** Tabletop Audio's own content: pads (downloaded of all, their sounds) and soundscapes (downloaded of all). */
export function ttaSummary(index, soundscapes) {
  const pads = Array.isArray(index) ? index : [];
  const tracks = Array.isArray(soundscapes?.tracks) ? soundscapes.tracks : [];
  const got = pads.filter((p) => p.downloaded !== false);
  return {
    pads: pads.length,
    padsDownloaded: got.length,
    sounds: pads.reduce((n, p) => n + (Number(p.layerCount) || 0), 0),
    soundsDownloaded: got.reduce((n, p) => n + (Number(p.layerCount) || 0), 0),
    soundscapes: tracks.length,
    soundscapesDownloaded: tracks.filter((t) => t.downloaded !== false && t.local).length
  };
}

/**
 * The partner modules' rows. `state(id)` -> "active" | "installed" | "missing"; `on(key)` the switch; `extra(id)` an optional
 * detail key (moinen-maps: whether its weather sounds are on).
 */
export function partnerRows({ state, on, extra = () => null, registered = [], cues = () => null }) {
  // `cues(partner)`: a registered partner's per-cue volume rows (ui-sounds.mjs uiCueRows), or null
  // `registered`: the partners that announced themselves at run time (integrations.mjs addPartner), after the written ones
  const known = new Set(PARTNERS.map((p) => p.key));
  return [...PARTNERS, ...registered.filter((p) => !known.has(p.key))].map((p) => {
    const st = state(p.module ?? p.id);      // a registered owner that is not itself a module id: its module's state
    return { ...p, state: st, statusKey: statusKey(st), switchHint: p.switchHint ?? `TAS.Info.Switch.${p.key}`, on: on(p.key), detail: st === "active" ? extra(p.id) : null, cues: cues(p) ?? null };
  });
}
