// Flat sound search across every SoundPad. Pure functions (no Foundry globals)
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

/**
 * Flatten pads into searchable entries.
 * @param {Array<{id:string,name:string,layers:object[]}>} pads
 * @param {(category:string)=>string} [catLabel] localized category name (searched too)
 */
export function buildEntries(pads, catLabel = () => "") {
  const entries = [];
  for (const pad of pads) {
    if (!pad?.layers) continue;
    for (const layer of pad.layers) {
      const label = normalize(layer.label);
      const extra = normalize(
        [pad.name, layer.category, catLabel(layer.category), ...(layer.tags ?? [])].join(" ")
      );
      entries.push({
        padId: pad.id,
        padName: pad.name,
        layer,
        label,
        labelWords: label.split(" "),
        hay: `${label} ${extra}`
      });
    }
  }
  return entries;
}

/**
 * Every query word must appear somewhere (sound name, set name, category, tags).
 * Ranked: sound name starts with the query > a sound-name word starts with a query
 * word > all words in the sound name > matched only via set/category.
 * @returns {{results: object[], total: number}}
 */
export function searchSounds(entries, query, limit = 60) {
  const q = normalize(query);
  if (!q) return { results: [], total: 0 };
  const words = q.split(" ");
  const hits = [];
  for (const e of entries) {
    if (!words.every((w) => e.hay.includes(w))) continue;
    let rank;
    if (e.label.startsWith(q)) rank = 0;
    else if (words.every((w) => e.labelWords.some((lw) => lw.startsWith(w)))) rank = 1;
    else if (words.every((w) => e.label.includes(w))) rank = 2;
    else rank = 3;
    hits.push({ e, rank });
  }
  hits.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.e.label.localeCompare(b.e.label) ||
      a.e.padName.localeCompare(b.e.padName)
  );
  return { results: hits.slice(0, limit).map((h) => h.e), total: hits.length };
}
