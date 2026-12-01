/**
 * Where the local Tabletop Audio copy lives (owner decision D5, 2026-12-01).
 *
 * The audio and pad images used to sit inside the module folder
 * (modules/tabletop-audio-soundpads/audio-cache/), where a module update can
 * replace the folder and take 7 GB of user data with it. They now live in
 * Data/tabletop-audio/, outside every package. Three layers keep old
 * references working:
 *   1. a one-time, versioned world migration (GM, at ready) rewrites every
 *      stored old path in the world's documents and settings;
 *   2. pre-create/pre-update guards rewrite an old `path` on PlaylistSound and
 *      AmbientSound documents written later (imports, older clients);
 *   3. a play-time resolver maps an old path to the new one whenever any Sound
 *      is created (players who load before the GM migrated, stale socket data).
 *
 * The first part of this file is pure (tested with node); the Foundry glue
 * only touches globals when called.
 */

export const OLD_PREFIX = "modules/tabletop-audio-soundpads/audio-cache/";
export const NEW_PREFIX = "tabletop-audio/";
/** Bump when the migration has to run again in every world. */
export const PATHS_VERSION = 1;

/** Map an old local path (anywhere in the string, e.g. inside HTML) to the new location. */
export function migratePath(value) {
  if (typeof value !== "string" || !value.includes(OLD_PREFIX)) return value;
  return value.replaceAll(OLD_PREFIX, NEW_PREFIX);
}

/**
 * Deep-migrate plain data. Returns { value, count }: count is the number of
 * replaced occurrences; when 0, value is the input unchanged (same reference).
 */
export function migrateValue(value) {
  if (typeof value === "string") {
    if (!value.includes(OLD_PREFIX)) return { value, count: 0 };
    return { value: value.replaceAll(OLD_PREFIX, NEW_PREFIX), count: value.split(OLD_PREFIX).length - 1 };
  }
  if (Array.isArray(value)) {
    let count = 0;
    const out = value.map((v) => { const r = migrateValue(v); count += r.count; return r.value; });
    return count ? { value: out, count } : { value, count: 0 };
  }
  if (value && typeof value === "object") {
    let count = 0;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const r = migrateValue(v);
      count += r.count;
      out[k] = r.value;
    }
    return count ? { value: out, count } : { value, count: 0 };
  }
  return { value, count: 0 };
}

// --- Foundry glue ---------------------------------------------------------------

/** Field names of a document's embedded collections (single embedded docs stay plain data). */
function embeddedCollections(doc) {
  const out = [];
  for (const [docName, field] of Object.entries(doc.constructor?.metadata?.embedded ?? {})) {
    const coll = doc[field];
    if (coll && Array.isArray(coll.contents)) out.push([docName, field, coll]);
  }
  return out;
}

/** The update for a document's own (non-embedded-collection) fields, or null. */
function ownUpdate(doc) {
  const src = doc.toObject();
  const skip = new Set(embeddedCollections(doc).map(([, field]) => field));
  const update = {};
  let count = 0;
  for (const [key, v] of Object.entries(src)) {
    if (key === "_id" || skip.has(key)) continue;
    const r = migrateValue(v);
    if (r.count) { update[key] = r.value; count += r.count; }
  }
  return count ? { update: { _id: doc.id, ...update }, count } : null;
}

const OPTS = { render: false, tasPathMigration: true };

async function migrateChildren(doc, stats) {
  for (const [docName, , coll] of embeddedCollections(doc)) {
    const ups = [];
    for (const child of coll.contents) {
      const u = ownUpdate(child);
      if (u) { ups.push(u.update); stats.refs += u.count; }
    }
    if (ups.length) {
      await doc.updateEmbeddedDocuments(docName, ups, OPTS);
      stats.docs += ups.length;
    }
    for (const child of coll.contents) await migrateChildren(child, stats);
  }
}

/** World documents (any depth) whose data still holds an old path. */
export function findOldPaths() {
  const out = [];
  for (const coll of game.collections.values()) {
    for (const doc of coll.contents ?? []) {
      if (JSON.stringify(doc.toObject()).includes(OLD_PREFIX)) out.push(doc);
    }
  }
  return out;
}

/**
 * Rewrite every stored old path in this world's documents (world settings
 * included: they are the Setting collection). Returns { docs, refs, failed }:
 * `failed` counts the documents that still hold an old path afterwards (an
 * error thrown by a client-side side effect after a successful write does not
 * count, the data is what matters).
 */
export async function migrateWorldPaths() {
  const stats = { docs: 0, refs: 0, failed: 0 };
  for (const coll of game.collections.values()) {
    for (const doc of coll.contents ?? []) {
      // Cheap pre-check: most documents never held one of these paths.
      if (!JSON.stringify(doc.toObject()).includes(OLD_PREFIX)) continue;
      try {
        const u = ownUpdate(doc);
        if (u) {
          await doc.update(u.update, OPTS);
          stats.docs += 1;
          stats.refs += u.count;
        }
        await migrateChildren(doc, stats);
      } catch (err) {
        console.warn(`tabletop-audio-soundpads | path migration: error while updating ${doc.uuid}`, err);
      }
    }
  }
  const left = findOldPaths();
  stats.failed = left.length;
  for (const doc of left) console.error(`tabletop-audio-soundpads | path migration: ${doc.uuid} still holds an old path`);
  return stats;
}

/**
 * GM at ready: run the migration once per world (setting `pathsVersion`).
 * Only the active GM runs it; the version is stored only when nothing failed,
 * so a failed run is retried on the next load.
 */
export async function runPathMigration(moduleId) {
  if (!game.user?.isGM || !game.users.activeGM?.isSelf) return null;
  if ((game.settings.get(moduleId, "pathsVersion") ?? 0) >= PATHS_VERSION) return null;
  const stats = await migrateWorldPaths();
  console.log(`${moduleId} | path migration v${PATHS_VERSION}: ${stats.refs} reference(s) in ${stats.docs} document(s), ${stats.failed} failed`);
  if (!stats.failed) await game.settings.set(moduleId, "pathsVersion", PATHS_VERSION);
  if (stats.refs || stats.failed) {
    const key = stats.failed ? "TAS.PathMigration.Failed" : "TAS.PathMigration.Done";
    ui.notifications?.[stats.failed ? "warn" : "info"](game.i18n.format(key, stats));
  }
  return stats;
}

/** Rewrite an old `path` on sound documents written after the migration. */
export function installPathGuards() {
  for (const name of ["PlaylistSound", "AmbientSound"]) {
    Hooks.on(`preCreate${name}`, (doc, data) => {
      const p = migratePath(data?.path);
      if (p !== data?.path) doc.updateSource({ path: p });
    });
    Hooks.on(`preUpdate${name}`, (doc, changes) => {
      if (typeof changes?.path === "string") changes.path = migratePath(changes.path);
    });
  }
}

/**
 * Play-time fallback: every Sound (PlaylistSound, one-shots, AudioHelper.play)
 * is made through AudioHelper#create, so an old path is mapped there.
 */
export function installAudioResolver() {
  const proto = foundry.audio?.AudioHelper?.prototype;
  if (!proto?.create || proto.create.tasPaths) return;
  const create = proto.create;
  const wrapped = function (options = {}, ...rest) {
    if (typeof options?.src === "string" && options.src.includes(OLD_PREFIX)) {
      options = { ...options, src: migratePath(options.src) };
    }
    return create.call(this, options, ...rest);
  };
  wrapped.tasPaths = true;
  proto.create = wrapped;
}
