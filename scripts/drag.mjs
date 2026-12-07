/**
 * Drag sounds out of the SoundPad onto a playlist or the map.
 *
 * A single sound (a tile on a board or in search results, a soundscape card) is
 * dragged as Foundry's own drag data for a PlaylistSound without a parent,
 * `{type: "PlaylistSound", data}`, the same shape PlaylistSound#toDragData gives
 * for a document that is not stored. Foundry's handlers then do everything:
 *   - Playlists sidebar (and its popout): PlaylistDirectory#_onDrop creates the
 *     sound in the playlist it was dropped on (only users who may create
 *     playlists can drop there at all, and the server checks the rest);
 *   - map: Canvas#onDrop -> SoundsLayer#_onDropData places an AmbientSound
 *     preview at the drop point and opens its sheet, refusing users who may
 *     not create AmbientSounds.
 *
 * A whole group (a SoundPad, a sound pack's playlist or folder) has no Foundry
 * drag type. It is dragged as `{type: GROUP_TYPE, padId, name}` and handled here
 * on the Playlists sidebar: dropped on a playlist (or one of its sounds) it adds
 * every sound of the group that the playlist does not hold yet; dropped anywhere
 * else in the list (a folder, the empty space) it makes a new playlist named
 * after the group. The map ignores it (one sound per map point), with a hint.
 *
 * A multi-hit sound (layer.sprites: "Shout x4") carries its segments as a flag and plays ONE random hit per play
 * on a playlist and on the map, like on the pad (sprite-playback.mjs, wired from installSoundDrops).
 *
 * Paths are always the LOCAL copy (a Tabletop Audio download in Data/, or the
 * pack module's own file): the CDN cannot be played from a document.
 *
 * The first part of this file is pure (tested with node); the Foundry glue only
 * touches globals when called.
 */

import { migratePath } from "./paths.mjs";
import { FADE_MS, channelOf } from "./engine.mjs";
import { installSpritePlayback, spriteFlags } from "./sprite-playback.mjs";

export const GROUP_TYPE = "tas-group";
const MODULE_ID = "tabletop-audio-soundpads";

/** The local file of a layer (old audio-cache paths mapped), or null. */
export function localPathOf(layer) {
  return typeof layer?.local === "string" && layer.local ? migratePath(layer.local) : null;
}

/**
 * PlaylistSound data for one layer. `gain` is a raw volume (the tile's slider,
 * else the layer's own), `loop` the tile's loop mode (else the layer's).
 * Null when the layer has no local file.
 */
export function playlistSoundData(layer, { gain, loop } = {}) {
  const path = localPathOf(layer);
  if (!path) return null;
  const repeat = !!(loop ?? layer.loop);
  const vol = Number(gain ?? layer.gain ?? 0.5);
  const hits = spriteFlags(layer, path);
  const data = {
    name: String(layer.label || layer.id || path.split("/").pop()),
    path,
    channel: channelOf(layer),
    repeat,
    // Two decimals, as Foundry stores it (AlphaField step 0.01).
    volume: Math.round(Math.min(1, Math.max(0, Number.isFinite(vol) ? vol : 0.5)) * 100) / 100,
    // No fade on hits: it would eat a short hit's attack (a repeating multi-hit sound starts every hit with it).
    fade: repeat && !hits ? FADE_MS : 0
  };
  if (hits) data.flags = { [MODULE_ID]: hits };
  return data;
}

/** Foundry drag data of one sound, or null when it cannot be dragged. */
export function soundDragData(layer, opts) {
  const data = playlistSoundData(layer, opts);
  return data ? { type: "PlaylistSound", data } : null;
}

/** Drag data of a whole group (resolved on drop: its sounds may not be loaded yet). */
export function groupDragData(padId, name) {
  return { type: GROUP_TYPE, padId: String(padId), name: String(name ?? padId) };
}

/**
 * PlaylistSound data of every sound of a group, in board order, with each
 * layer's default loop and volume. Layers without a local file and paths
 * already present (`skipPaths`, or earlier in the group) are left out.
 */
export function groupSoundsData(pad, { skipPaths = [] } = {}) {
  const seen = new Set(skipPaths);
  const out = [];
  for (const layer of pad?.layers ?? []) {
    const data = playlistSoundData(layer);
    if (!data || seen.has(data.path)) continue;
    seen.add(data.path);
    out.push(data);
  }
  return out;
}

/**
 * Playback mode of a playlist made from a group: music tracks one after another,
 * anything with ambience or effects as layers that play together.
 */
export function groupPlaylistMode(pad) {
  const layers = pad?.layers ?? [];
  return layers.length && layers.every((l) => l.type === "music") ? "SEQUENTIAL" : "SIMULTANEOUS";
}

/** Sort values for `n` sounds appended after `existing` sort values. */
export function appendSorts(existing, n, step = 100000) {
  let last = Math.max(0, ...existing.filter(Number.isFinite));
  return Array.from({ length: n }, () => (last += step));
}

// --- Foundry glue ---------------------------------------------------------------

/** Put drag data on a dragstart event (Foundry reads text/plain JSON). */
export function setDragData(event, data) {
  event.dataTransfer.setData("text/plain", JSON.stringify(data));
  event.dataTransfer.effectAllowed = "copy";
}

function dropData(event) {
  try {
    return foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
  } catch {
    return null;
  }
}

/**
 * Wire the group drop on the Playlists sidebar and its popouts, and the map hint.
 * `getPad(padId)` loads a group, `hasLocal(padId)` says whether its files exist locally.
 */
export function installSoundDrops({ getPad, hasLocal, moduleId }) {
  installSpritePlayback();
  const wired = new WeakSet();
  Hooks.on("renderPlaylistDirectory", (app, element) => {
    const root = element instanceof HTMLElement ? element : app.element;
    if (!root || wired.has(root)) return;
    wired.add(root);
    root.addEventListener("drop", (event) => {
      if (!event.target?.closest?.(".directory-list")) return;
      const data = dropData(event);
      if (data?.type !== GROUP_TYPE) return;
      event.preventDefault();
      dropGroup(event, data, { getPad, hasLocal }).catch((err) => {
        console.error(`${moduleId} | group drop failed`, err);
        ui.notifications.error(err?.message ?? String(err));
      });
    });
  });
  // One AmbientSound is one sound: a group on the map says so instead of doing nothing.
  Hooks.on("dropCanvasData", (canvas, data) => {
    if (data?.type !== GROUP_TYPE) return;
    ui.notifications.info("TAS.Drop.GroupOnMap", { localize: true });
    return false;
  });
}

async function dropGroup(event, { padId, name }, { getPad, hasLocal }) {
  if (!hasLocal(padId)) return ui.notifications.warn("TAS.Drop.NotLocal", { localize: true });
  const pad = await getPad(padId);
  const SoundCls = getDocumentClass("PlaylistSound");
  const target = event.target.closest(".sound, .playlist");

  if (target) {
    const playlist = game.playlists.get(target.dataset.entryId || target.dataset.playlistId);
    if (!playlist) return;
    const list = groupSoundsData(pad, { skipPaths: playlist.sounds.map((s) => s.path) });
    if (!list.length) {
      return ui.notifications.info(game.i18n.format("TAS.Drop.None", { playlist: playlist.name }));
    }
    if (!new SoundCls(list[0], { parent: playlist }).canUserModify(game.user, "create")) {
      return ui.notifications.warn("PERMISSION.WarningNoCreate", { format: { document: SoundCls.documentName } });
    }
    const sorts = appendSorts(playlist.sounds.map((s) => s.sort), list.length);
    await playlist.createEmbeddedDocuments("PlaylistSound", list.map((d, i) => ({ ...d, sort: sorts[i] })));
    return ui.notifications.info(game.i18n.format("TAS.Drop.Added", { count: list.length, playlist: playlist.name }));
  }

  const PlaylistCls = getDocumentClass("Playlist");
  if (!PlaylistCls.canUserCreate(game.user)) {
    return ui.notifications.warn("PERMISSION.WarningNoCreate", { format: { document: PlaylistCls.documentName } });
  }
  const sounds = groupSoundsData(pad);
  if (!sounds.length) return ui.notifications.warn("TAS.Drop.NotLocal", { localize: true });
  const folderEl = event.target.closest(".directory-item.folder");
  const folder = folderEl ? await foundry.utils.fromUuid(folderEl.dataset.uuid) : null;
  const sorts = appendSorts([], sounds.length);
  await PlaylistCls.create({
    name: pad?.name || name,
    folder: folder?.id ?? null,
    mode: CONST.PLAYLIST_MODES[groupPlaylistMode(pad)],
    sounds: sounds.map((d, i) => ({ ...d, sort: sorts[i] }))
  });
}
