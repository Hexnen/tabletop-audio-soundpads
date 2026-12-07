/**
 * INTEGRATION SWITCHES: what the SoundPad is connected to, and the owner's on/off for each (the gear in the window header).
 *
 * The switches (every one ON by default):
 *   pack:<id>      a sound-pack tab (PACK_SOURCES). WORLD: what the table's sound board offers is the GM's call. Off hides the tab
 *                  and leaves it out of the All tab; sounds of it already playing (or mirrored to players) keep playing.
 *   localApi       the local mix service other modules use (api.local; moinen-maps' weather sounds). WORLD: every seat computes the
 *                  same weather mix by itself, so all seats must agree whether it exists. Off: api.local is null and
 *                  api.localOff is true, every running mix ends; moinen-maps then shows its sound switch unavailable.
 *   soundFilters   Moinen's Sound Filters on the sounds SoundPads makes itself (one-shots, repeaters, the local mix). WORLD: the GM's
 *                  filter is heard by everyone, so one seat silently skipping it would break "everyone hears the same".
 *                  (Loops are PlaylistSounds: Sound Filters handles those itself, this switch does not reach them.)
 *   ui:<module>    a module's interface sounds (api.ui, ui-sounds.mjs; e.g. invincible-plus-ultra's sheet sounds), one switch per
 *                  registered module, listed only once that module registered (addPartner below). WORLD: the GM decides for
 *                  the table whether the integration sounds at all; each seat's own loudness is its Interface volume.
 *   channelIcons   the Playlists sidebar's channel icons: the EXISTING client setting (playlist-channel-icons.mjs), shown here
 *                  too. CLIENT: pure decoration of one person's sidebar.
 *
 * Storage: the world switches share one hidden world setting `integrations` holding only what is OFF ({ "pack:psfx": false }),
 * so a new pack or switch is on without a migration. The channel-icons switch keeps its own setting (one source of truth).
 * The first part is pure (node tests); Foundry is only touched inside functions.
 */

export const MODULE_ID = "tabletop-audio-soundpads";
export const SETTING = "integrations";
export const PACK_KEY = "pack:";
/** The world switches that are not packs, in display order. */
export const WORLD_SWITCHES = Object.freeze(["localApi", "soundFilters"]);
/** Client switches: key -> the module setting that IS the switch. */
export const CLIENT_SWITCHES = Object.freeze({ channelIcons: "channelIcons" });

export const packKey = (sourceId) => `${PACK_KEY}${sourceId}`;

/** Is `key` on in a stored state (anything not stored as false is on). */
export function isOn(state, key) {
  return !(state && typeof state === "object" && state[key] === false);
}

/** A new state with `key` switched; on removes the entry (only offs are stored). Never mutates `state`. */
export function withSwitch(state, key, on) {
  const next = { ...(state && typeof state === "object" ? state : {}) };
  if (on) delete next[key];
  else next[key] = false;
  return next;
}

/** The keys whose on/off differs between two states (for onChange: what to react to). */
export function changedKeys(before, after) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter((k) => isOn(before, k) !== isOn(after, k));
}

/* --- registered partners: modules that announce themselves at run time (api.ui.register, ui-sounds.mjs) -------------------------
   A partner row of the help (?) and gear windows that is not written into PARTNERS (integration-rows.mjs): a game system's module
   registers its interface sounds and appears with its own WORLD switch (key "ui:<module id>", stored like every other switch: only an
   off is kept, so a new one is on). Its words come from the registering module, already in the user's language. */
export const UI_KEY = "ui:";
export const uiKey = (owner) => `${UI_KEY}${owner}`;
const REGISTERED = new Map();      // key -> partner

/** Add (or replace) a registered partner: { id (the registering owner; its module id unless `module` says another), key, module,
 *  name, use, icon, switchHint } (missing words get defaults). */
export function addPartner(p) {
  if (!p || typeof p.key !== "string" || typeof p.id !== "string") return null;
  const row = Object.freeze({
    id: p.id, key: p.key, module: typeof p.module === "string" && p.module ? p.module : p.id,
    name: String(p.name || p.id), use: String(p.use || "TAS.Info.Partner.ui"),
    icon: String(p.icon || "fa-solid fa-hand-pointer"), switchHint: String(p.switchHint || "TAS.Info.Switch.ui")
  });
  REGISTERED.set(row.key, row);
  try { globalThis.Hooks?.callAll("tabletopAudioIntegrationsChanged", [row.key]); } catch {}
  return row;
}
/** The registered partners, in registration order. */
export const registeredPartners = () => [...REGISTERED.values()];

/** Every switch, in display order: [{ key, kind: "pack"|"service"|"client", scope: "world"|"client", sourceId? }]. */
export function switchList(sources) {
  return [
    ...sources.map((s) => ({ key: packKey(s.id), kind: "pack", scope: "world", sourceId: s.id })),
    ...WORLD_SWITCHES.map((key) => ({ key, kind: "service", scope: "world" })),
    ...Object.keys(CLIENT_SWITCHES).map((key) => ({ key, kind: "client", scope: "client" }))
  ];
}

// --- Foundry glue ---------------------------------------------------------------

/** The stored world state ({} before registration or outside Foundry: everything on). */
export function integrationState() {
  try { return globalThis.game?.settings?.get(MODULE_ID, SETTING) ?? {}; } catch { return {}; }
}

/** Is a switch on now. A client switch reads its own setting (default on). */
export function integrationOn(key) {
  const client = CLIENT_SWITCHES[key];
  if (client) {
    try { return globalThis.game.settings.get(MODULE_ID, client) !== false; } catch { return true; }
  }
  return isOn(integrationState(), key);
}

export const packOn = (sourceId) => integrationOn(packKey(sourceId));

/** Switch one on/off (a world switch needs a GM: Foundry refuses the write otherwise). */
export async function setIntegration(key, on) {
  const client = CLIENT_SWITCHES[key];
  if (client) return game.settings.set(MODULE_ID, client, !!on);
  return game.settings.set(MODULE_ID, SETTING, withSwitch(integrationState(), key, !!on));
}

/** Register the world setting (init). `onChange(keys)` gets the switched keys on every client. */
export function registerIntegrationSetting({ onChange } = {}) {
  let last = {};
  game.settings.register(MODULE_ID, SETTING, {
    scope: "world",
    config: false,
    restricted: true,
    type: Object,
    default: {},
    onChange: (value) => {
      const keys = changedKeys(last, value);
      last = { ...(value ?? {}) };
      if (keys.length) onChange?.(keys);
    }
  });
  // The state before the first change (read once the world's settings are in).
  Hooks.once("setup", () => { last = { ...integrationState() }; });
}
