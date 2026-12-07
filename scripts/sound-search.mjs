// Flat sound and group search across every SoundPad and sound-pack tab. Pure functions (no Foundry globals)
// so the matching logic can be unit-tested in node (tests/sound-search.test.mjs).

/** Lower-case, strip diacritics (incl. Polish ł, which NFD does not split), collapse punctuation. */
export function normalize(text) {
  return String(text ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/ł/g, "l")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Joins the levels of a search hit's place ("Game Audio Bundle › Pack 1 › Rain"). */
export const TRAIL_SEP = " › ";

/**
 * One searchable entry: `label` is what ranks highest (the sound or group name),
 * `extra` every other text it is found by (its set, section, tab, categories, tags).
 * `data` rides along unchanged (padId, layer, trail, ...).
 */
export function makeEntry(label, extra, data = {}) {
  const l = normalize(label);
  return { ...data, label: l, hay: `${l} ${normalize(extra.join(" "))}` };
}

/**
 * Flatten pads into searchable entries, one per sound (layer).
 * @param {Array<{id:string,name:string,layers:object[]}>} pads
 * @param {(category:string, pad:object)=>string} [catLabel] localized category name (searched too)
 * @param {(pad:object, layer:object)=>string[]} [trail] where a sound sits, outermost first (tab,
 *   section, group, sub-folder); every level is searched and shown on the hit. Default: the pad name.
 */
export function buildEntries(pads, catLabel = () => "", trail = (pad) => [pad.name]) {
  const entries = [];
  for (const pad of pads) {
    if (!pad?.layers) continue;
    for (const layer of pad.layers) {
      const where = trail(pad, layer).filter(Boolean);
      entries.push(makeEntry(layer.label,
        [pad.name, ...where, layer.category, catLabel(layer.category, pad), ...(layer.tags ?? [])],
        { padId: pad.id, padName: pad.name, layer, trail: where }));
    }
  }
  return entries;
}

/**
 * Group entries (SoundPads, playlists, folders), found by their own name and by
 * every level above them. `groups` = [{ padId, name, trail: [outer levels] }].
 */
export function buildGroupEntries(groups) {
  return groups.map((g) => makeEntry(g.name, g.trail ?? [], { ...g, padName: (g.trail ?? []).join(TRAIL_SEP) }));
}

/** The place of a hit as text, leaving out the first `skip` levels (the tab it is shown in). */
export function trailText(trail, skip = 0) {
  return (trail ?? []).slice(skip).filter(Boolean).join(TRAIL_SEP);
}

/**
 * Every query word must START a word somewhere (sound or group name, set, section,
 * tab, sub-folder, category, tags): "rain" finds "Rain And Thunder" but not "Trains"
 * (on the All tab mid-word hits buried the real ones). Ranked: the name starts with
 * the query > every query word starts a word of the name > matched via the levels above.
 * Works on any makeEntry entries (sounds and groups).
 * @returns {{results: object[], total: number}}
 */
export function searchSounds(entries, query, limit = 60) {
  const q = normalize(query);
  if (!q) return { results: [], total: 0 };
  // hay is space-separated normalized words: " w" marks a word start.
  const starts = q.split(" ").map((w) => ` ${w}`);
  const hits = [];
  for (const e of entries) {
    const hay = ` ${e.hay}`;
    if (!starts.every((w) => hay.includes(w))) continue;
    const label = ` ${e.label}`;
    const rank = e.label.startsWith(q) ? 0 : starts.every((w) => label.includes(w)) ? 1 : 2;
    hits.push({ e, rank });
  }
  // Labels are already normalized (lower case, no diacritics): a plain code-point compare
  // orders them like localeCompare at a fraction of the cost (14k hits on the All tab).
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  hits.sort(
    (a, b) =>
      a.rank - b.rank ||
      cmp(a.e.label, b.e.label) ||
      cmp(String(a.e.padName ?? ""), String(b.e.padName ?? ""))
  );
  return { results: hits.slice(0, limit).map((h) => h.e), total: hits.length };
}
