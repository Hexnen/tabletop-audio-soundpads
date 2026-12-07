/**
 * Sound packs from other installed modules (PSFX, Game Audio Bundle, Tabletop RPG
 * Music, Ivan Duch's Music Packs, SoundFx Library, GGG, Michael Ghelfi, ...), each
 * shown as its own tab of the SoundPad picker.
 *
 * Nothing of a pack is copied into this module: its sounds are read at runtime
 * from the installed module (compendium playlists or audio folders) and played
 * from their own path under modules/<id>/.
 *
 * One shared adapter for every pack; a pack is a small descriptor (PACK_SOURCES).
 * A tab exists only while at least one of the pack's modules is ACTIVE in the
 * world: a merely installed module has no compendium packs on the client
 * (game.packs only holds active packages' packs), and Manage Modules stays the one
 * switch the owner already uses for every other pack. The one exception is a
 * folder pack marked `installed` (WFRP4e Sounds): it can never be active outside
 * its own game system, but its files are plain files Foundry serves either way.
 * Foundry leaves a module that requires another game system out of game.modules
 * altogether, so "installed" is probed once per session (HEAD of its module.json).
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
 * Searching a tab (or the All tab) reads every group of it once, in the background
 * and only when a query is typed (loadSourceIndex): a playlist pack in ONE request
 * per compendium (its index with the sounds' fields), a folder pack by walking its
 * groups a few at a time. The groups found that way also open instantly afterwards.
 *
 * The first part of this file is pure (tested with node); the Foundry glue only
 * touches globals when called.
 */

import { buildEntries, buildGroupEntries } from "./sound-search.mjs";
import { packOn } from "./integrations.mjs";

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
 *   root      folders: path inside the module whose sub-folders are the groups ("" = the module folder itself)
 *   ignore    folders: top folder names that are not sound groups (e.g. "lang")
 *   depth     folders: 2 = the top folders are sections and THEIR sub-folders the groups (GGG: <author>/<pack>);
 *             a top folder without sub-folders is then one group of its own. Default 1.
 *   installed folders: also show the tab while the module is merely installed (it cannot be active in this world)
 *   type      engine layer type of every sound: "music" (one track at a time) or "loop"/"oneshot" via loopDefault
 *   channel   Foundry audio bus: "music" or "environment"
 *   loop      default loop mode of a tile when the sound itself does not say (playlists: PlaylistSound.repeat wins)
 *   loopMatch a regex that marks a tile as a loop by default: playlists test "<playlist> <sound>" (ambiences,
 *             "... Loop 08"), folders test the file path inside the group ("Loops/rain.ogg")
 *   ambienceMatch music packs: a regex on the playlist name whose sounds are ambience beds, not music
 *             (looping layers on the Environment bus, several at once)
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
  },
  {
    id: "sfxlib",
    modules: ["soundfxlibrary"],
    label: "SoundFx Library",
    icon: "fa-solid fa-volume-high",
    kind: "folders",
    // Combat/, Creatures/, Misc/, ... sit in the module folder itself; each holds Loops/ and Single/.
    root: "",
    ignore: ["lang"],
    type: "oneshot",
    channel: "environment",
    loop: false,
    loopMatch: /(^|\/)loops\//i,
    credit: "TAS.Packs.Credit.sfxlib",
    link: "https://github.com/MaterialFoundry/SoundFxLibrary"
  },
  {
    id: "ggg",
    modules: ["ggg"],
    label: "GGG",
    icon: "fa-solid fa-burst",
    kind: "folders",
    root: "assets/sounds",
    depth: 2,
    type: "oneshot",
    channel: "environment",
    loop: false,
    // "Hollow Wind High Loop.ogg", "Crafting Sound FX/Loops/..." (\b fails next to "_", so spell the edges out).
    loopMatch: /(^|[^a-z])loops?([^a-z]|$)/i,
    credit: "TAS.Packs.Credit.ggg",
    link: "https://github.com/ChasarooniZ/GGG-Sequencer-Sound-DB-Collection"
  },
  {
    id: "wfrp",
    modules: ["wfrp4e-sounds"],
    label: "WFRP4e Sounds",
    icon: "fa-solid fa-skull",
    kind: "folders",
    root: "sounds",
    // Needs the WFRP4e system (and wfrp4e-tools) to be enabled, so it can never be active here.
    installed: true,
    type: "oneshot",
    channel: "environment",
    loop: false,
    credit: "TAS.Packs.Credit.wfrp",
    link: "https://github.com/nPocToI4eJI/wfrp4e-sounds"
  },
  {
    id: "zoty",
    modules: ["sounds"],
    label: "Sounds by Zoty",
    icon: "fa-solid fa-book-open",
    kind: "folders",
    root: "assets",
    type: "oneshot",
    channel: "environment",
    loop: false,
    credit: "TAS.Packs.Credit.zoty",
    link: "https://github.com/RPG-Made-Simple/FVTT-Code"
  },
  {
    id: "ghelfi",
    modules: ["michaelghelfi"],
    label: "Michael Ghelfi",
    icon: "fa-solid fa-headphones",
    kind: "playlists",
    type: "music",
    channel: "music",
    loop: true,
    // "Michael Ghelfi Ambience": 38 ambience beds next to the music playlist.
    ambienceMatch: /\bambi[ea]nces?\b/i,
    credit: "TAS.Packs.Credit.ghelfi",
    link: "https://michaelghelfi.com/"
  },
  {
    id: "minstrel",
    modules: ["minstrel-packs-music-01"],
    label: "Minstrel",
    icon: "fa-solid fa-feather",
    kind: "playlists",
    type: "music",
    channel: "music",
    loop: true,
    credit: "TAS.Packs.Credit.minstrel",
    link: "https://github.com/Sayshal/minstrel-packs-music-01"
  },
  {
    id: "advmusic",
    modules: ["adventuremusic"],
    label: "Adventure Music",
    icon: "fa-solid fa-compass",
    kind: "playlists",
    type: "music",
    channel: "music",
    loop: true,
    credit: "TAS.Packs.Credit.advmusic",
    link: "https://www.patreon.com/adventuremusicjr"
  },
  {
    id: "md20",
    modules: ["music-d20-sampler"],
    label: "Music d20",
    icon: "fa-solid fa-dice-d20",
    kind: "playlists",
    type: "music",
    channel: "music",
    loop: true,
    credit: "TAS.Packs.Credit.md20",
    link: "https://www.patreon.com/musicd20"
  },
  {
    id: "dragonbane",
    modules: ["dragonbane-official-soundtrack"],
    label: "Dragonbane",
    icon: "fa-solid fa-dragon",
    kind: "playlists",
    type: "music",
    channel: "music",
    loop: true,
    credit: "TAS.Packs.Credit.dragonbane",
    link: "https://github.com/pafvel/dragonbane-official-soundtrack"
  },
  {
    id: "hammerhome",
    modules: ["dndAudioBundleHammerHome"],
    label: "Hammer Home",
    icon: "fa-solid fa-hammer",
    kind: "playlists",
    type: "loop",
    channel: "environment",
    // Eight location ambiences (inns, docks, market, forest...): beds meant to run on.
    loop: true,
    // Same packager as the Game Audio Bundle: volume 0.04 on every sound.
    gain: 0.5,
    credit: "TAS.Packs.Credit.hammerhome",
    link: "https://github.com/datdamnzotz/FoundryVTT-DnD-Audio-Bundle-Hammer-Home"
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

/**
 * Shared layer fields for one sound of a source. `ambience` turns a music pack's
 * sound into a looping ambience bed on the Environment bus (ambienceMatch).
 */
function packLayer(source, { id, label, path, category = "all", loop, gain, ambience = false }) {
  const music = source.type === "music" && !ambience;
  return {
    id,
    label,
    category,
    type: music ? "music" : (ambience || loop ? "loop" : "oneshot"),
    loop: ambience ? true : (loop ?? source.loop),
    gain: source.gain ?? (typeof gain === "number" ? gain : 0.5),
    channel: ambience ? "environment" : source.channel,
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
    // Label: the folders below the category plus the file name, so variations stay apart;
    // a folder the file name already repeats is left out ("Forest Day/forest-day-1" -> "Forest Day 1").
    const fileLabel = prettify(file).toLowerCase();
    const dirs = parts.slice(1).filter((d) => !fileLabel.startsWith(prettify(d).toLowerCase()));
    const label = prettify([...dirs, file].join(" ")) || prettify(file);
    layers.push(packLayer(source, {
      id: `f_${hashId(rel)}`,
      label,
      path: `${base}/${rel}`,
      category: catKey ?? "all",
      loop: source.loopMatch?.test(rel) ? true : source.loop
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
  const ambience = !!source.ambienceMatch?.test(name);
  const fix = bareNameFixer(sounds);
  const sorted = [...(sounds ?? [])]
    .filter((s) => s?.path)
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
  for (const s of sorted) {
    layers.push(packLayer(source, {
      id: `ps_${s._id ?? hashId(s.path)}`,
      label: s.name || prettify(String(s.path).split("/").pop()),
      path: fix(s.path),
      // A sound marked to repeat (or matching the pack's loop pattern) loops; otherwise the pack's default.
      loop: s.repeat === true || !!source.loopMatch?.test(`${name} ${s.name}`) ? true : source.loop,
      gain: s.volume,
      ambience
    }));
  }
  return { id: padId, name, source: source.id, credit: source.credit, link: source.link, categories: [], categoryLabels: {}, layers, pack: true };
}

/**
 * Some packs store a few sounds as a bare file name ("Something%20Below.mp3": Adventure
 * Music, 14 of 57), which Foundry cannot play either. Such a name is resolved into the
 * folder most of the playlist's other sounds live in, where those files sit.
 */
export function bareNameFixer(sounds) {
  const dirs = new Map();
  for (const s of sounds ?? []) {
    const i = String(s?.path ?? "").lastIndexOf("/");
    if (i > 0) { const d = s.path.slice(0, i); dirs.set(d, (dirs.get(d) ?? 0) + 1); }
  }
  const dir = [...dirs].sort((a, b) => b[1] - a[1])[0]?.[0];
  return (path) => (dir && path && !String(path).includes("/") ? `${dir}/${path}` : path);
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

/** The board name of a playlist: "<Section> › <name>" for packs with splitNames (Ivan Duch). */
export function playlistName(source, name) {
  if (!source.splitNames) return name;
  const { section, name: n } = splitName(name);
  return section === n ? n : `${section} › ${n}`;
}

/**
 * Group entries of one tab: every group, found by its name, its section and the tab.
 * `sections` = [{ title, groups: [{ padId, name }] }] (playlistSections / folderSections).
 */
export function sourceGroupEntries(source, sections) {
  return buildGroupEntries(sections.flatMap((sec) =>
    sec.groups.map((g) => ({ padId: g.padId, name: g.name, trail: [source.label, sec.title], icon: source.icon }))));
}

/**
 * Sound entries of some loaded groups (pads) of one tab. Each sound is found by its
 * name and every level above it: sub-folders (categories, and the folders kept in
 * its label), group, section, tab. Its place (trail) ends with its sub-folder, so
 * "Hit › Funny › Damage Soaked 1" and "Hit › Damage Soaked 1" stay apart.
 */
export function sourceSoundEntries(source, sections, pads) {
  const at = new Map(sections.flatMap((sec) => sec.groups.map((g) => [g.padId, [sec.title, g.name]])));
  return buildEntries(pads, (c, pad) => pad.categoryLabels?.[c] ?? "",
    (pad, layer) => [source.label, ...(at.get(pad.id) ?? ["", pad.name]), pad.categoryLabels?.[layer.category]]);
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
    // A folder holding just one playlist of its own name (Minstrel: a folder per album)
    // adds nothing: that playlist joins the pack's own section, in the folder's place.
    for (const [key, g] of byFolder) {
      if (!g.folder || g.items.length !== 1 || g.items[0].name !== g.folder.name) continue;
      if (!byFolder.has("")) byFolder.set("", { folder: null, items: [] });
      byFolder.get("").items.push({ ...g.items[0], sort: g.folder.sort ?? g.items[0].sort });
      byFolder.delete(key);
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

/** "modules/x" + "" -> "modules/x"; "modules/x" + "assets/sounds" -> "modules/x/assets/sounds". */
export function joinPath(...parts) {
  return parts.filter((p) => p).join("/");
}

const byName = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });

/**
 * Sections of one module of a folder tab. `tops` = [{ name, subs: [names] }] are the
 * folders under the source root (subs only matter for depth 2). Depth 1: one
 * untitled section, a group per top folder. Depth 2: a section per top folder, a
 * group per sub-folder; a top folder without sub-folders is a group of its own.
 */
export function folderSections(source, mod, tops) {
  const ignore = new Set((source.ignore ?? []).map((n) => n.toLowerCase()));
  const kept = tops.filter((t) => !ignore.has(t.name.toLowerCase())).sort((a, b) => byName(a.name, b.name));
  const group = (rel) => ({ padId: packPadId(source.id, `${mod}/${rel}`), name: prettify(rel.split("/").pop()) });
  if ((source.depth ?? 1) < 2) return [{ title: "", groups: kept.map((t) => group(t.name)) }];
  return kept.map((t) => ({
    title: prettify(t.name),
    groups: t.subs?.length ? [...t.subs].sort(byName).map((sub) => group(`${t.name}/${sub}`)) : [group(t.name)]
  }));
}

/**
 * A pack's status from its modules' states (`look(id)` -> "active" | "installed" | "missing" | "unknown"):
 *   "active"    at least one of its modules is active (the tab can show)
 *   "readable"  none active, but a folder pack marked `installed` is on the server (WFRP4e Sounds: its tab shows anyway)
 *   "installed" installed, but not active in this world
 *   "missing"   none of its modules is on the server ("unknown" counts as missing)
 * Returns { state, modules: [{ id, state }] }.
 */
export function packState(source, look) {
  const modules = source.modules.map((id) => ({ id, state: look(id) }));
  const any = (st) => modules.some((m) => m.state === st);
  let state = "missing";
  if (any("active")) state = "active";
  else if (any("installed")) state = source.installed && source.kind === "folders" ? "readable" : "installed";
  return { state, modules };
}

// --- Foundry glue ---------------------------------------------------------------

/** id -> Promise<bool>: is that module's folder on the server (one HEAD of its module.json per session, cached). */
const onServer = new Map();

/**
 * Is a module on the server at all, active or not: game.modules knows the installed ones of this system; a module made for another
 * game system (WFRP4e Sounds) is not in it, so its module.json is asked for once. Never rejects. Also used by ui-sounds.mjs (a cue's pack).
 */
export function moduleOnServer(id) {
  if (game.modules.get(id)) return Promise.resolve(true);
  if (!onServer.has(id)) {
    const route = globalThis.foundry?.utils?.getRoute ?? ((p) => p);
    onServer.set(id, fetch(route(`modules/${id}/module.json`), { method: "HEAD" }).then((res) => res.ok).catch(() => false));
  }
  return onServer.get(id);
}

/** id -> true/false: modules of `installed` sources found on the server (probeInstalled). */
const installedFound = new Map();
let installedProbe = null;

/**
 * Find out once per session which modules of `installed` sources are on the server.
 * Needed because a module made for another game system is not in game.modules at
 * all. One HEAD request per such module; resolves when known (never rejects).
 */
export function probeInstalled() {
  installedProbe ??= Promise.all(PACK_SOURCES.filter((s) => s.installed).flatMap((s) => s.modules).map(async (id) => {
    installedFound.set(id, await moduleOnServer(id));
  }));
  return installedProbe;
}

/**
 * The modules that feed a source's tab (in descriptor order): the active ones, plus
 * the merely installed ones for a source marked `installed` (after probeInstalled).
 */
export function activeModules(source) {
  return source.modules.filter((id) => game.modules.get(id)?.active
    || (source.installed && source.kind === "folders" && installedFound.get(id) === true));
}

/** Sources with at least one usable module and not switched off (the gear): the pack tabs to show. */
export function availableSources() {
  return PACK_SOURCES.filter((s) => packOn(s.id) && activeModules(s).length);
}

/** id -> true/false: is a pack module on the server at all (probeModules; game.modules misses other systems' modules). */
const moduleFound = new Map();
let moduleProbe = null;

/**
 * Find out once per session which pack modules are on the server (help and gear windows): game.modules knows the
 * installed ones of this system; a module made for another system needs a HEAD of its module.json. Never rejects.
 */
export function probeModules() {
  moduleProbe ??= (async () => {
    await probeInstalled();
    await Promise.all(PACK_SOURCES.flatMap((s) => s.modules).map(async (id) => {
      if (game.modules.get(id) || installedFound.get(id)) return moduleFound.set(id, true);
      if (installedFound.has(id)) return moduleFound.set(id, false);
      moduleFound.set(id, await moduleOnServer(id));
    }));
  })();
  return moduleProbe;
}

/** A pack module's state now: "active" | "installed" | "missing" | "unknown" (not probed yet). */
export function moduleState(id) {
  const mod = game.modules.get(id);
  if (mod?.active) return "active";
  if (mod || installedFound.get(id) === true || moduleFound.get(id) === true) return "installed";
  return moduleFound.has(id) || installedFound.has(id) ? "missing" : "unknown";
}

/** The status of a pack in this world (packState with the live module states). */
export function sourceStatus(source) {
  return packState(source, moduleState);
}

/** What is known of a pack's size without loading anything: { groups, sounds } (null = not counted yet this session). */
const counted = new Map();
export function knownCounts(sourceId) {
  return { groups: null, sounds: null, ...(counted.get(sourceId) ?? {}) };
}
function count(sourceId, part) {
  counted.set(sourceId, { ...(counted.get(sourceId) ?? {}), ...part });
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

/** The last segment of a browse() path, decoded ("modules/x/Fire%20SFX/" -> "Fire SFX"). */
function baseName(path) {
  return decodeURIComponent(String(path).replace(/\/$/, "").split("/").pop());
}

/** Every audio file under `path`, relative to it. Sub-folders are listed in parallel. */
async function walk(path) {
  const out = [];
  const visit = async (dir, rel) => {
    const { dirs, files } = await browse(dir);
    for (const f of files) {
      const name = baseName(f);
      if (isAudioFile(name)) out.push(rel ? `${rel}/${name}` : name);
    }
    await Promise.all(dirs.map((d) => {
      const name = baseName(d);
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
        const base = joinPath(`modules/${mod}`, source.root);
        const names = (await browse(base)).dirs.map(baseName);
        // Depth 2 lists each top folder too (one browse per author folder, in parallel).
        const tops = await Promise.all(names.map(async (name) => ({
          name,
          subs: (source.depth ?? 1) >= 2 ? (await browse(`${base}/${name}`)).dirs.map(baseName) : []
        })));
        sections.push(...folderSections(source, mod, tops));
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
  job.then((sections) => count(source.id, { groups: sections.reduce((n, sec) => n + sec.groups.length, 0) }), () => sectionCache.delete(source.id));
  sectionCache.set(source.id, job);
  return job;
}

/** The virtual pad of a pack group (memoized). Rejects for an unknown or inactive source. */
export function loadPackPad(padId) {
  if (padCache.has(padId)) return padCache.get(padId);
  const job = (async () => {
    await probeInstalled();
    const parsed = parsePadId(padId);
    const source = parsed && sourceById(parsed.sourceId);
    if (!source) throw new Error(`unknown pack pad ${padId}`);
    if (source.kind === "folders") {
      const [mod, ...rest] = parsed.groupKey.split("/");
      const group = rest.join("/");
      if (!activeModules(source).includes(mod)) throw new Error(`${mod} is not active`);
      const base = joinPath(`modules/${mod}`, source.root, group);
      const files = await walk(base);
      return folderPad(source, { padId, name: group.split("/").map(prettify).join(" › "), base, files });
    }
    const i = parsed.groupKey.lastIndexOf(":");
    const pack = game.packs.get(parsed.groupKey.slice(0, i));
    if (!pack) throw new Error(`pack ${parsed.groupKey.slice(0, i)} is not available`);
    const doc = await pack.getDocument(parsed.groupKey.slice(i + 1));
    if (!doc) throw new Error(`playlist ${padId} not found`);
    return playlistPad(source, { padId, name: playlistName(source, doc.name), sounds: doc.sounds.map((s) => s.toObject()) });
  })();
  job.catch(() => padCache.delete(padId));
  padCache.set(padId, job);
  return job;
}

/** The sound fields a playlist pack's index carries for searching (everything playlistPad reads). */
const SOUND_FIELDS = ["sounds._id", "sounds.name", "sounds.path", "sounds.repeat", "sounds.volume", "sounds.sort"];
const seededPacks = new Map();

/**
 * Every playlist of one compendium with its sounds, in ONE request (its index
 * with SOUND_FIELDS), stored as ready pads so loadPackPad needs no further fetch.
 * Game Audio Bundle: 4 requests for 778 playlists / 3510 sounds instead of 778.
 */
function seedPlaylistPack(source, pack) {
  if (seededPacks.has(pack.collection)) return seededPacks.get(pack.collection);
  const job = (async () => {
    const index = await pack.getIndex({ fields: ["folder", "sort", ...SOUND_FIELDS] });
    for (const e of index) {
      const padId = packPadId(source.id, `${pack.collection}:${e._id}`);
      if (!padCache.has(padId) && Array.isArray(e.sounds)) {
        padCache.set(padId, Promise.resolve(playlistPad(source, { padId, name: playlistName(source, e.name), sounds: e.sounds })));
      }
    }
  })();
  job.catch(() => seededPacks.delete(pack.collection));
  seededPacks.set(pack.collection, job);
  return job;
}

/** Group loads running at once across every tab (each folder group walks its own tree in parallel). */
const POOL_SIZE = 6;
let poolBusy = 0;
const poolWaiting = [];
async function pooled(task) {
  if (poolBusy >= POOL_SIZE) await new Promise((resolve) => poolWaiting.push(resolve));
  poolBusy++;
  try { return await task(); } finally {
    poolBusy--;
    poolWaiting.shift()?.();
  }
}

const indexCache = new Map();

/**
 * The search index of one tab, built once per session in the background:
 * { groups, sounds, loaded, total, done, promise }. `groups` (group entries) is
 * there as soon as the tab's list is; `sounds` grows as groups load (a playlist
 * compendium at a time, folder groups a few at a time) and `listener(source, st)`
 * runs after each step. Nothing is decoded: only names and paths are read.
 */
export function loadSourceIndex(source, listener) {
  let st = indexCache.get(source.id);
  if (!st) {
    st = { groups: [], sounds: [], loaded: 0, total: 0, done: false, listeners: new Set() };
    indexCache.set(source.id, st);
    const notify = () => {
      for (const fn of st.listeners) { try { fn(source, st); } catch (err) { console.error(err); } }
    };
    st.promise = (async () => {
      await probeInstalled();
      const sections = await loadSections(source);
      const groups = sections.flatMap((sec) => sec.groups);
      st.groups = sourceGroupEntries(source, sections);
      st.total = groups.length;
      notify();
      const packs = new Map(source.kind === "playlists" ? playlistPacks(source).map((p) => [p.collection, p]) : []);
      let fresh = [];
      const flush = () => {
        // Appended in batches: a whole playlist compendium lands at once.
        st.sounds = st.sounds.concat(sourceSoundEntries(source, sections, fresh));
        fresh = [];
        notify();
      };
      await Promise.all(groups.map((g) => pooled(async () => {
        try {
          if (source.kind === "playlists") {
            const key = parsePadId(g.padId).groupKey;
            const pack = packs.get(key.slice(0, key.lastIndexOf(":")));
            if (pack) await seedPlaylistPack(source, pack);
          }
          // Await first: `fresh.push(await ...)` would push into the batch a flush already replaced.
          const pad = await loadPackPad(g.padId);
          fresh.push(pad);
        } catch (err) {
          console.warn(`tabletop-audio-soundpads | search skipped ${g.padId}`, err);
        }
        st.loaded++;
        if (fresh.length >= 12) flush();
      })));
      st.done = true;
      flush();
      count(source.id, { sounds: st.sounds.length });
    })().catch((err) => {
      console.error(`tabletop-audio-soundpads | could not index sound pack ${source.id}`, err);
      st.done = true;
      notify();
      indexCache.delete(source.id); // the next search tries again
    });
  }
  if (listener) st.listeners.add(listener);
  return st;
}
