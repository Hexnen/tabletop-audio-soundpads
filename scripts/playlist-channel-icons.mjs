// Playlist channel icons: Foundry's Playlists sidebar draws the same note (fa-thin fa-music)
// in front of every sound, whatever channel it plays on (templates/sidebar/tabs/playlist/
// sound-partial.hbs). This swaps that icon for one that shows the sound's EFFECTIVE channel
// (the sound's own channel, or the playlist's when the sound's is blank, exactly as
// PlaylistSound#context resolves it), with a tooltip naming the channel in Foundry's own words
// (CONST.AUDIO_CHANNELS labels). Client setting "channelIcons" (on by default) turns it off;
// off re-renders the directory so Foundry's own icon comes back untouched.
// Pure DOM decoration after each render: no Foundry template or method is replaced.

const MODULE_ID = "tabletop-audio-soundpads";
const SETTING = "channelIcons";

/** Font Awesome glyph per channel (music keeps Foundry's note). */
export const CHANNEL_ICONS = Object.freeze({
  music: "fa-music",
  environment: "fa-tree",
  interface: "fa-bell"
});
/** Every class this module may put on the icon (removed before a new one is set). */
const ALL_GLYPHS = Object.values(CHANNEL_ICONS);
/** Foundry's original icon, for restoring a row in place. */
const ORIGINAL = { classes: ["fa-thin", "fa-music"] };

/** Effective channel of a sound: its own, else its playlist's, else "music" (as PlaylistSound#context). */
export function effectiveChannel(sound, playlist = sound?.parent) {
  return (sound?.channel || playlist?.channel) || "music";
}

/** Icon glyph for a channel (unknown channels fall back to the note). */
export function channelIcon(channel) {
  return CHANNEL_ICONS[channel] ?? CHANNEL_ICONS.music;
}

/** The channel's display name in Foundry's own localisation (AUDIO.CHANNELS.*). */
export function channelLabel(channel, { channels = globalThis.CONST?.AUDIO_CHANNELS, localize = (k) => game.i18n.localize(k) } = {}) {
  const key = channels?.[channel];
  return key ? localize(key) : channel;
}

/**
 * Decorate every sound row inside `root`. `resolve(playlistId, soundId)` returns
 * { channel, label } or null (row left as it is). Idempotent.
 * @returns {number} rows decorated
 */
export function decorateSoundRows(root, resolve) {
  let n = 0;
  for (const li of root?.querySelectorAll?.("li.sound[data-sound-id]") ?? []) {
    const icon = li.querySelector(":scope > header > i");
    if (!icon) continue;
    const info = resolve(li.dataset.playlistId, li.dataset.soundId);
    if (!info) continue;
    icon.classList.remove(...ALL_GLYPHS);
    icon.classList.add("fa-thin", "fa-fw", channelIcon(info.channel), "tas-channel-icon");
    icon.dataset.channel = info.channel;
    icon.dataset.tooltip = info.label;
    icon.setAttribute("aria-label", info.label);
    icon.setAttribute("role", "img");
    // Foundry marks it inert; an inert element gets no hover, so the tooltip would never show.
    icon.removeAttribute("inert");
    n++;
  }
  return n;
}

/** Put Foundry's own icon back on every decorated row inside `root`. */
export function restoreSoundRows(root) {
  for (const icon of root?.querySelectorAll?.("li.sound .tas-channel-icon") ?? []) {
    icon.classList.remove(...ALL_GLYPHS, "fa-fw", "tas-channel-icon");
    icon.classList.add(...ORIGINAL.classes);
    delete icon.dataset.channel;
    delete icon.dataset.tooltip;
    icon.removeAttribute("aria-label");
    icon.removeAttribute("role");
    icon.setAttribute("inert", "");
  }
}

// --- Foundry wiring -------------------------------------------------------------

function enabled() {
  try { return game.settings.get(MODULE_ID, SETTING); } catch { return true; }
}

function resolveRow(playlistId, soundId) {
  const playlist = game.playlists?.get(playlistId);
  const sound = playlist?.sounds.get(soundId);
  if (!sound) return null;
  const channel = effectiveChannel(sound, playlist);
  return { channel, label: channelLabel(channel) };
}

/** Every open Playlists directory: the sidebar tab and any popout of it. */
function directories() {
  const Dir = foundry.applications.sidebar.tabs.PlaylistDirectory;
  const out = new Set();
  if (ui.playlists) out.add(ui.playlists);
  for (const app of foundry.applications.instances.values()) if (app instanceof Dir) out.add(app);
  return [...out].filter((app) => app.element);
}

function decorateAll() {
  if (!enabled()) return;
  for (const app of directories()) decorateSoundRows(app.element, resolveRow);
}

// Wired only inside Foundry (the node tests import the pure helpers above).
if (globalThis.Hooks) {
  Hooks.once("init", () => {
    game.settings.register(MODULE_ID, SETTING, {
      name: "TAS.Settings.ChannelIcons.Name",
      hint: "TAS.Settings.ChannelIcons.Hint",
      scope: "client",
      config: true,
      type: new foundry.data.fields.BooleanField({ initial: true }),
      onChange: (value) => {
        if (value) return decorateAll();
        for (const app of directories()) restoreSoundRows(app.element);
      }
    });
  });

  // Every (partial) render of the sidebar tab or a popout: the "directory" part and the
  // "currently playing" part both draw sound rows.
  Hooks.on("renderPlaylistDirectory", (app, element) => {
    if (enabled()) decorateSoundRows(element, resolveRow);
  });

  // A channel change re-renders the directory already; decorating again here keeps the icon
  // right even if a render is skipped (closed/minimised sidebar, a later partial render).
  Hooks.on("updatePlaylist", (doc, changed) => { if ("channel" in changed) decorateAll(); });
  Hooks.on("updatePlaylistSound", (doc, changed) => { if ("channel" in changed) decorateAll(); });
}
