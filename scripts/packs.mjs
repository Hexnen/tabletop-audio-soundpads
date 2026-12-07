/**
 * Sound packs from other installed modules (PSFX, Game Audio Bundle, Tabletop RPG
 * Music, Ivan Duch's Music Packs), each shown as its own tab of the SoundPad picker.
 *
 * Nothing of a pack is copied into this module: its sounds are read at runtime
 * from the installed module (compendium playlists or audio folders) and played
 * from their own path under modules/<id>/.
 *
 * One shared adapter for every pack; a pack is a small descriptor (PACK_SOURCES).
 * A tab exists only while at least one of the pack's modules is ACTIVE in the
 * world: a merely installed module has no compendium packs on the client
 * (game.packs only holds active packages' packs), and Manage Modules stays the one
 * switch the owner already uses for every other pack.
 *
 * Everything is lazy: the tab lists groups (playlists / top folders) from the
 * compendium indexes or one folder listing, a group's sounds load when it is
 * opened (one compendium document or one folder walk), and nothing is decoded
 * until a sound is hovered or played.
 *
 * A group becomes a "virtual pad" with the same shape as a Tabletop Audio pad
 * descriptor ({id, name, categories, layers}), so the board, the engine, the
 * now-playing drawer and the player mirroring work unchanged. Its pad id is
 * `pk:<source>:<group>` (PACK_PREFIX).
 *
 * The first part of this file is pure (tested with node); the Foundry glue only
 * touches globals when called.
 */

export const PACK_PREFIX = "pk:";

/** File extensions the adapter treats as audio (folder sources). */
export const AUDIO_EXT = ["ogg", "mp3", "wav", "flac", "webm", "m4a", "opus", "aac"];

/**
 * The pack descriptors. Fields:
 *   id        tab id (stable: part of pad ids stored in playing sounds' flags)
 *   modules   module ids that feed this tab (any active one shows it)
 *   label     tab label (proper name, the same in every language)
 *   icon      Font Awesome class of the tab
 *   kind      "playlists" (the modules' Playlist compendiums) or "folders" (an audio folder tree)
 *   root      folders: path inside the module whose sub-folders are the groups
 *   type      engine layer type of every sound: "music" (one track at a time) or "loop"/"oneshot" via loopDefault
 *   channel   Foundry audio bus: "music" or "environment"
 *   loop      default loop mode of a tile when the sound itself does not say (playlists: PlaylistSound.repeat wins)
 *   loopMatch playlists: a regex on "<playlist> <sound>" that marks a tile as a loop by default (ambiences, "... Loop 08")
 *   splitNames playlists: names are "<Section>_<name>" (Ivan Duch: "Moods_calm"); split them into sections
 *   gain      fixed starting volume (raw gain) of every tile; omit to use the sound's own volume (else 0.5)
 *   credit    i18n key of the attribution shown in the tab and on its boards (null = none)
 *   link      where the credit points (the pack's own page)
 */
export const PACK_SOURCES = [
  {
    id: "psfx",
    modules: ["psfx"],
    label: "PSFX",
    icon: "fa-solid fa-wand-sparkles",
    kind: "folders",
    root: "library",
    type: "oneshot",
    channel: "environment",
    loop: false,
    credit: "TAS.Packs.Credit.psfx",
    link: "https://foundryvtt.com/packages/psfx"
  },
  {
    id: "gab",
    modules: ["gAudioBundle-1", "gAudioBundle-2", "gAudioBundle-3", "gAudioBundle-4"],
    label: "Game Audio Bundle",
    icon: "fa-solid fa-boxes-stacked",
    kind: "playlists",
    type: "loop",
    channel: "environment",
    loop: false,
    // The bundle stores volume 0.04 on every sound (an old volume scale): nearly silent.
    gain: 0.5,
    // Nothing in the bundle is marked to repeat; ambience beds and "... Loop NN" files are meant to.
    loopMatch: /\b(loops?|ambiences?|ambiances?|atmospheres?|room ?tones?)\b/i,
    credit: "TAS.Packs.Credit.gab",
    link: "https://github.com/datdamnzotz/FoundryVTT-Game-Audio-Bundle-1"
  },
  {
    id: "trm",
    modules: ["tabletop-rpg-music"],
    label: "Tabletop RPG Music",
    icon: "fa-solid fa-music",
    kind: "playlists",
    type: "music",
    channel: "music",
    loop: true,
    credit: "TAS.Packs.Credit.trm",
    link: "https://www.patreon.com/tabletoprpgmusic"
  },
  {
    id: "ivan",
    modules: ["ivan-duch-music-packs"],
    label: "Ivan Duch",
    icon: "fa-solid fa-guitar",
    kind: "playlists",
    type: "music",
    channel: "music",
    loop: true,
    splitNames: true,
    credit: "TAS.Packs.Credit.ivan",
    link: "https://ivanduch.com/music-for-foundryvtt/"
  }
];

export function sourceById(id) {
  return PACK_SOURCES.find((s) => s.id === id) ?? null;
}

/** The pad id of a pack group. Group keys never contain ":" past the first (see parsePadId). */
export function packPadId(sourceId, groupKey) {
  return `${PACK_PREFIX}${sourceId}:${groupKey}`;
}

export function isPackPad(padId) {
  return typeof padId === "string" && padId.startsWith(PACK_PREFIX);
}

/** "pk:gab:gAudioBundle-1.GameAudioBundle1Playlists1:abc" -> { sourceId:"gab", groupKey:"gAudioBundle-1...:abc" } */
export function parsePadId(padId) {
  if (!isPackPad(padId)) return null;
  const rest = padId.slice(PACK_PREFIX.length);
  const i = rest.indexOf(":");
  if (i <= 0) return null;
  return { sourceId: rest.slice(0, i), groupKey: rest.slice(i + 1) };
}

/** Short stable id for a string (layer ids must be stable and safe inside a CSS attribute selector). */
export function hashId(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export function isAudioFile(path) {
  const ext = String(path).split("?")[0].split(".").pop()?.toLowerCase();
  return AUDIO_EXT.includes(ext);
}

/** "fire-bolt_v1-01.ogg" -> "Fire Bolt V1 01" (folder and file names as labels). */
export function prettify(name) {
  let s = decodeURIComponent(String(name ?? ""));
  s = s.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return s.replace(/(^|\s)(\p{Ll})/gu, (m, sp, c) => sp + c.toUpperCase());
}

/** Shared layer fields for one sound of a source. */
function packLayer(source, { id, label, path, category = "all", loop, gain }) {
  return {
    id,
    label,
    category,
    type: source.type === "music" ? "music" : (loop ? "loop" : "oneshot"),
    loop: loop ?? source.loop,
    gain: source.gain ?? (typeof gain === "number" ? gain : 0.5),
    channel: source.channel,
    // The pack's own file, served by Foundry: same path for every audio source setting.
    local: path,
    url: path,
    ogg: path,
    mp3: path
  };
}

/**
 * A virtual pad from a folder group. `files` are paths relative to the group
 * folder ("fire-bolt/v1/fire-bolt-01.ogg"), `base` the group folder path.
 * Categories = first sub-folder (files straight in the group go to "all" only).
 */
export function folderPad(source, { padId, name, base, files }) {
  const cats = new Map();
  const layers = [];
  const sorted = [...files].filter(isAudioFile).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const rel of sorted) {
    const parts = rel.split("/");
    const file = parts.pop();
    const catKey = parts.length ? parts[0] : null;
    if (catKey && !cats.has(catKey)) cats.set(catKey, prettify(catKey));
    // Label: the folders below the category plus the file name, so variations stay apart.
    const label = prettify([...parts.slice(1), file].join(" ")) || prettify(file);
    layers.push(packLayer(source, {
      id: `f_${hashId(rel)}`,
      label,
      path: `${base}/${rel}`,
      category: catKey ?? "all",
      loop: source.loop
    }));
  }
  const categories = [...cats.keys()];
  return {
    id: padId, name, source: source.id, credit: source.credit, link: source.link,
    categories, categoryLabels: Object.fromEntries(cats), layers, pack: true
  };
}

/**
 * A virtual pad from a Playlist (compendium document data or a plain object with
 * name + sounds[{_id, name, path, repeat, volume}]).
 */
export function playlistPad(source, { padId, name, sounds }) {
  const layers = [];
  const sorted = [...(sounds ?? [])]
    .filter((s) => s?.path)
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
  for (const s of sorted) {
    layers.push(packLayer(source, {
      id: `ps_${s._id ?? hashId(s.path)}`,
      label: s.name || prettify(String(s.path).split("/").pop()),
      path: s.path,
      // A sound marked to repeat (or matching the pack's loop pattern) loops; otherwise the pack's default.
      loop: s.repeat === true || !!source.loopMatch?.test(`${name} ${s.name}`) ? true : source.loop,
      gain: s.volume
    }));
  }
  return { id: padId, name, source: source.id, credit: source.credit, link: source.link, categories: [], categoryLabels: {}, layers, pack: true };
}

/** "02 Loops_Peaceful" -> { section: "Loops", name: "Peaceful" }; "01 Ambiances" -> { section: "Ambiances", name: "Ambiances" }. */
export function splitName(name) {
  const raw = String(name ?? "");
  const i = raw.indexOf("_");
  const head = (i > 0 ? raw.slice(0, i) : raw).replace(/^\d+\s*/, "").trim();
  const tail = (i > 0 ? raw.slice(i + 1) : raw.replace(/^\d+\s*/, "")).trim();
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  return { section: cap(head || raw), name: cap(tail || raw) };
}

/**
 * Sections of a playlist tab from compendium indexes: one per pack (and
 * compendium folder), playlists sorted inside. `packs` = [{ collection, title,
 * folders: Map(id -> {name, sort}), index: [{_id, name, sort, folder}] }].
 * With `splitNames`, a "<Section>_<name>" playlist name makes the section instead.
 */
export function playlistSections(sourceId, packs, { splitNames = false } = {}) {
  if (splitNames) return splitSections(sourceId, packs);
  const sections = [];
  for (const p of packs) {
    const byFolder = new Map();
    for (const e of p.index) {
      const f = e.folder && p.folders?.get?.(e.folder);
      const key = f ? e.folder : "";
      if (!byFolder.has(key)) byFolder.set(key, { folder: f ?? null, items: [] });
      byFolder.get(key).items.push(e);
    }
    const groups = [...byFolder.values()].sort((a, b) =>
      (a.folder ? 1 : 0) - (b.folder ? 1 : 0) || (a.folder?.sort ?? 0) - (b.folder?.sort ?? 0)
      || String(a.folder?.name ?? "").localeCompare(String(b.folder?.name ?? "")));
    for (const g of groups) {
      g.items.sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
      sections.push({
        title: g.folder ? `${p.title} › ${g.folder.name}` : p.title,
        groups: g.items.map((e) => ({ padId: packPadId(sourceId, `${p.collection}:${e._id}`), name: e.name }))
      });
    }
  }
  return sections;
}

function splitSections(sourceId, packs) {
  const bySection = new Map();
  const entries = packs.flatMap((p) => p.index.map((e) => ({ p, e })))
    .sort((a, b) => String(a.e.name).localeCompare(String(b.e.name), undefined, { numeric: true }));
  for (const { p, e } of entries) {
    const { section, name } = splitName(e.name);
    if (!bySection.has(section)) bySection.set(section, []);
    bySection.get(section).push({ padId: packPadId(sourceId, `${p.collection}:${e._id}`), name });
  }
  return [...bySection].map(([title, groups]) => ({ title, groups }));
}

// --- Foundry glue ---------------------------------------------------------------

/** Active modules of a source (in descriptor order). */
export function activeModules(source) {
  return source.modules.filter((id) => game.modules.get(id)?.active);
}

/** Sources with at least one active module: the pack tabs to show. */
export function availableSources() {
  return PACK_SOURCES.filter((s) => activeModules(s).length);
}

const sectionCache = new Map();
const padCache = new Map();

function browser() {
  return foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
}

async function browse(path) {
  const res = await browser().browse("data", path);
  return { dirs: res?.dirs ?? [], files: res?.files ?? [] };
}

/** Every audio file under `path`, relative to it. Sub-folders are listed in parallel. */
async function walk(path) {
  const out = [];
  const visit = async (dir, rel) => {
    const { dirs, files } = await browse(dir);
    for (const f of files) {
      const name = decodeURIComponent(f.split("/").pop());
      if (isAudioFile(name)) out.push(rel ? `${rel}/${name}` : name);
    }
    await Promise.all(dirs.map((d) => {
      const name = decodeURIComponent(d.replace(/\/$/, "").split("/").pop());
      return visit(`${dir}/${name}`, rel ? `${rel}/${name}` : name);
    }));
  };
  await visit(path, "");
  return out;
}

/** The compendium Playlist packs of a source's active modules. */
function playlistPacks(source) {
  const mods = new Set(activeModules(source));
  return game.packs.filter((p) => p.documentName === "Playlist" && mods.has(p.metadata.packageName))
    .sort((a, b) => source.modules.indexOf(a.metadata.packageName) - source.modules.indexOf(b.metadata.packageName)
      || String(a.title).localeCompare(String(b.title), undefined, { numeric: true }));
}

/**
 * The tab's sections [{title, groups:[{padId, name}]}], loaded once per source
 * (compendium indexes or one folder listing). Reset when modules change (reload).
 */
export function loadSections(source) {
  if (sectionCache.has(source.id)) return sectionCache.get(source.id);
  const job = (async () => {
    if (source.kind === "folders") {
      const sections = [];
      for (const mod of activeModules(source)) {
        const base = `modules/${mod}/${source.root}`;
        const { dirs } = await browse(base);
        const groups = dirs.map((d) => decodeURIComponent(d.replace(/\/$/, "").split("/").pop()))
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
          .map((name) => ({ padId: packPadId(source.id, `${mod}/${name}`), name: prettify(name) }));
        sections.push({ title: "", groups });
      }
      return sections;
    }
    const packs = [];
    for (const pack of playlistPacks(source)) {
      const index = await pack.getIndex({ fields: ["folder", "sort"] });
      packs.push({ collection: pack.collection, title: pack.title, folders: pack.folders, index: [...index] });
    }
    return playlistSections(source.id, packs, { splitNames: !!source.splitNames });
  })();
  job.catch(() => sectionCache.delete(source.id));
  sectionCache.set(source.id, job);
  return job;
}

/** The virtual pad of a pack group (memoized). Rejects for an unknown or inactive source. */
export function loadPackPad(padId) {
  if (padCache.has(padId)) return padCache.get(padId);
  const job = (async () => {
    const parsed = parsePadId(padId);
    const source = parsed && sourceById(parsed.sourceId);
    if (!source) throw new Error(`unknown pack pad ${padId}`);
    if (source.kind === "folders") {
      const [mod, ...rest] = parsed.groupKey.split("/");
      const group = rest.join("/");
      if (!activeModules(source).includes(mod)) throw new Error(`${mod} is not active`);
      const base = `modules/${mod}/${source.root}/${group}`;
      const files = await walk(base);
      return folderPad(source, { padId, name: prettify(group), base, files });
    }
    const i = parsed.groupKey.lastIndexOf(":");
    const pack = game.packs.get(parsed.groupKey.slice(0, i));
    if (!pack) throw new Error(`pack ${parsed.groupKey.slice(0, i)} is not available`);
    const doc = await pack.getDocument(parsed.groupKey.slice(i + 1));
    if (!doc) throw new Error(`playlist ${padId} not found`);
    const name = source.splitNames ? (({ section, name: n }) => section === n ? n : `${section} › ${n}`)(splitName(doc.name)) : doc.name;
    return playlistPad(source, { padId, name, sounds: doc.sounds.map((s) => s.toObject()) });
  })();
  job.catch(() => padCache.delete(padId));
  padCache.set(padId, job);
  return job;
}
