/**
 * UI PRESS DISPATCHER: the ONE listener that turns a press anywhere in Foundry into at most ONE interface cue (api.ui, ui-sounds.mjs).
 *
 * WHY ONE. Several modules want a sound on a click: a game system's sheets (tabs, buttons), a module's own windows and HUDs, and
 * Foundry's own interface (SoundPads' built-in "Foundry" integration, ui-foundry.mjs). Each with its own document listener would play two
 * or three sounds per press and repeat the same "is this a control" rules everywhere. Instead each module registers AREAS through its
 * cue set (CueSet.area, ui-sounds.mjs) and this file listens once (capture, passive: pointerdown, click, drop) and asks one area.
 *
 * WHICH AREA. The innermost element that matches any area's selector (one `closest` over the joined selectors, rebuilt only when an
 * area is added or removed); an element that matches several areas: the highest priority, then the latest registered. No area: the
 * fallback area (selector null; the Foundry-wide click). The chosen area's answer is FINAL: a cue name plays that cue of its owner,
 * anything else is silence (a switched-off area stays silent, nothing outer plays instead: an area "owns" its presses).
 *
 * WHAT IS A PRESS (shared by every area, so no module repeats it): the primary button (or a keyboard activation: a click with detail 0
 * on the focused control); on a CONTROL (CONTROL below: buttons, [data-action], links, checkboxes / radios, context menu items, tabs and
 * menu items by role) that is not disabled and not a window's close button; never inside a text field, select, text area, range,
 * editor (TEXTY). The canvas is no control: map clicks are silent. A label of a checkbox is not a control (its own box is).
 *   Close buttons: silent (closing is frequent, Escape closes silently too, and the window vanishing is its own feedback).
 *   Checkboxes and radios: a press (they switch something: feedback helps). Selects: silent (the press only opens the list; the
 *   choice is made in the browser's own popup, which no listener sees).
 *
 * WHEN. At the press (pointerdown): the earliest moment, as the sheets had it. Two kinds wait for the click instead (CLICK_TIMED):
 *   - inside a draggable element (directory entries, hotbar macros, item rows): a press there may start a drag, and a drag start must
 *     be silent; the browser fires no click after a drag, so the sound comes only for a real click;
 *   - a dialog's or a context menu's item: their action may make its OWN cue (the delete confirmation deletes an item: the sheet's
 *     "unequip" sounds from preDeleteItem). Such a click's cue is held for one macrotask (setTimeout 0): Foundry runs the dialog's
 *     callback and the document's pre-hooks in the click's own task and microtasks, so a cue played there arrives first and CANCELS
 *     the held one (any cue played by any owner while one is held cancels it: one sound per press, the richer one wins).
 * COST. Per press: a handful of `closest` / `matches` calls and Map reads; no layout, no settings read (ui-sounds caches the switches
 * and volumes), no observers, nothing per render. Every handled press is timed (stats: the last 30, `ms` = the handler's own time).
 *
 * AREA def (CueSet.area(def); `owner` comes from the cue set):
 *   id         the area's name within its owner (re-adding the same id replaces it)
 *   selector   CSS selector of the area's root elements; null = the fallback (one in total: the last one added)
 *   priority   number (default 0): wins over a lower one when one element matches both
 *   press(ctx) -> a cue name of the owner | null   ctx = { event, target, control, root, keyboard }: decide what the press means.
 *              Default (no press): the area's `cue` on every control.
 *   cue        the default press's cue name
 *   touch(event, root)   every press inside the area, any button, before any filter (bookkeeping, e.g. "this user touched that sheet")
 *   drop(event, root)    a drop inside the area
 * The first part is pure (node tests: tests/ui-press.test.mjs); the listeners are installed on the first area.
 */

export const CONTROL = [
  "button", "[data-action]", "a[href]", "a.content-link", "[role=\"button\"]", "[role=\"tab\"]", "[role=\"menuitem\"]", "[role=\"switch\"]",
  "input[type=\"checkbox\"]", "input[type=\"radio\"]", "input[type=\"button\"]", "input[type=\"submit\"]", ".context-item", "summary"
].join(", ");
export const TEXTY = [
  "input:not([type=\"checkbox\"]):not([type=\"radio\"]):not([type=\"button\"]):not([type=\"submit\"]):not([type=\"reset\"]):not([type=\"image\"])",
  "select", "textarea", "[contenteditable=\"\"]", "[contenteditable=\"true\"]", "[contenteditable=\"plaintext-only\"]", "prose-mirror", ".editor-content", "code-mirror"
].join(", ");
export const CLOSE = "[data-action=\"close\"]";
export const DRAGGABLE = "[draggable=\"true\"]";
export const CONSEQUENCE = "#context-menu, .context-items, dialog.application, .application.dialog";
export const CLICK_TIMED = `${DRAGGABLE}, ${CONSEQUENCE}`;
const PRESSES_KEPT = 30;

/**
 * The control a press on `target` is on, or null: nothing to play (a text field, no control, a disabled control, a close button).
 * Pure apart from the element's own closest / matches / getAttribute.
 */
export function controlOf(target) {
  if (!target?.closest) return null;
  if (target.closest(TEXTY)) return null;
  return controlAt(target);
}
/** controlOf without the text-field test (the caller made it). */
function controlAt(target) {
  const c = target.closest(CONTROL);
  if (!c) return null;
  if (c.disabled || c.getAttribute?.("aria-disabled") === "true" || safeMatches(c, ":disabled")) return null;
  if (safeMatches(c, CLOSE)) return null;
  return c;
}
function safeMatches(el, sel) { try { return !!el.matches?.(sel); } catch { return false; } }

/** Does the press wait for the click (a draggable, or a dialog / context menu item whose action may sound itself)? Pure. */
export const clickTimed = (control) => !!control?.closest?.(CLICK_TIMED);

/**
 * The areas in the order a tie is broken: higher priority first, then the later one. Pure.
 * `areas` = [{ key, selector, priority, seq }]; returns [selectorJoined, ordered list without the fallback, the fallback or null].
 */
export function compile(areas) {
  const list = areas.filter((a) => typeof a.selector === "string" && a.selector)
    .sort((a, b) => (b.priority - a.priority) || (b.seq - a.seq));
  const fallback = areas.filter((a) => !a.selector).sort((a, b) => b.seq - a.seq)[0] ?? null;
  return { joined: list.map((a) => a.selector).join(", "), list, fallback };
}

/** The area of an element: the innermost root matching any selector, the best area of that root; else the fallback. Pure. */
export function areaOf(target, compiled) {
  const { joined, list, fallback } = compiled;
  if (joined && target?.closest) {
    let root = null;
    try { root = target.closest(joined); } catch { root = null; }
    if (root) for (const a of list) if (safeMatches(root, a.selector)) return { area: a, root };
  }
  return fallback ? { area: fallback, root: globalThis.document?.body ?? null } : null;
}

/* ---------------------------------------------------------------- the registry + listeners (Foundry) */

const AREAS = new Map();      // `${owner}/${id}` -> area
let compiled = compile([]), seq = 0, installed = false;
let held = null;              // { timer, play } a click-timed press waiting one macrotask
const PRESSES = [];

/** Add (or replace) an area. `play(name, event)` plays a cue of the area's owner (ui-sounds binds it). Returns a remover. */
export function addArea(owner, def, play) {
  if (!def || typeof def !== "object") return () => {};
  const key = `${owner}/${String(def.id ?? "main")}`;
  const area = {
    key, owner, seq: ++seq, play,
    selector: typeof def.selector === "string" && def.selector ? def.selector : null,
    priority: Number.isFinite(Number(def.priority)) ? Number(def.priority) : 0,
    press: typeof def.press === "function" ? def.press : null,
    cue: typeof def.cue === "string" ? def.cue : null,
    touch: typeof def.touch === "function" ? def.touch : null,
    drop: typeof def.drop === "function" ? def.drop : null
  };
  if (area.selector) {      // a selector the browser refuses would break every press: refused here instead
    try { globalThis.document?.createElement("div").matches(area.selector); } catch (err) { console.warn(`tabletop-audio-soundpads | ui area ${key}: bad selector`, err); return () => {}; }
  }
  AREAS.set(key, area);
  compiled = compile([...AREAS.values()]);
  install();
  return () => removeArea(key, area);
}
function removeArea(key, area) {
  if (AREAS.get(key) !== area) return;
  AREAS.delete(key);
  compiled = compile([...AREAS.values()]);
}
/** Remove every area of an owner (its cue set is registered again). */
export function removeAreas(owner) {
  let changed = false;
  for (const [k, a] of AREAS) if (a.owner === owner) { AREAS.delete(k); changed = true; }
  if (changed) compiled = compile([...AREAS.values()]);
}

/** A cue is starting (any owner): a held click-timed press is dropped (one sound per press: the press's own result wins). */
export function cancelHeld() {
  if (!held) return;
  clearTimeout(held.timer);
  held = null;
}

function decide(found, event, target, control, keyboard) {
  const { area, root } = found;
  if (area.press) {
    try { return area.press({ event, target, control, root, keyboard }) || null; } catch (err) { console.warn(`tabletop-audio-soundpads | ui area ${area.key}`, err); return null; }
  }
  return control ? area.cue : null;
}
function note(t0, found, cue, kind, played) {
  PRESSES.push({ ms: +(performance.now() - t0).toFixed(3), area: found?.area.key ?? null, cue, kind, played });
  if (PRESSES.length > PRESSES_KEPT) PRESSES.shift();
}

function onPointerDown(ev) {
  const t0 = performance.now();
  const target = ev.target;
  if (!(target instanceof Element)) return;
  const found = areaOf(target, compiled);
  if (!found) return;
  if (found.area.touch) { try { found.area.touch(ev, found.root); } catch {} }
  if (ev.button !== 0 || ev.isPrimary === false) return;
  if (target.closest(TEXTY)) return;             // a text field: silent, whatever the area would say
  const control = controlAt(target);
  // no control: an area may still answer (a sheet's [data-tab] that is no control); a click-timed control waits for its click
  if (control && clickTimed(control)) return;
  const cue = decide(found, ev, target, control, false);
  const played = cue ? !!found.area.play(cue, ev) : false;
  note(t0, found, cue, "press", played);
}

function onClick(ev) {
  const target = ev.target;
  if (!(target instanceof Element)) return;
  const keyboard = ev.detail === 0 && !ev.pointerType && document.activeElement === target;
  if (!keyboard && ev.detail === 0) return;      // a click no person made (a label forwarding to its box, a script's click())
  const t0 = performance.now();
  const control = controlOf(target);
  if (!control) return;
  const timed = clickTimed(control);
  if (!keyboard && !timed) return;               // a pointer click of an ordinary control: it sounded at its press already
  const found = areaOf(target, compiled);
  if (!found) return;
  if (keyboard && found.area.touch) { try { found.area.touch(ev, found.root); } catch {} }
  const cue = decide(found, ev, target, control, keyboard);
  if (!cue) { note(t0, found, null, keyboard ? "key" : "click", false); return; }
  if (!control.closest(CONSEQUENCE)) { note(t0, found, cue, keyboard ? "key" : "click", !!found.area.play(cue, ev)); return; }
  // a dialog's / context menu's item: held one macrotask, a cue of its own action cancels it
  cancelHeld();
  const h = { timer: 0 };
  h.timer = setTimeout(() => { if (held !== h) return; held = null; found.area.play(cue, ev); }, 0);
  held = h;
  note(t0, found, cue, "held", null);
}

function onDrop(ev) {
  const target = ev.target;
  if (!(target instanceof Element)) return;
  const found = areaOf(target, compiled);
  if (found?.area.drop) { try { found.area.drop(ev, found.root); } catch {} }
}

function install() {
  if (installed || !globalThis.document?.addEventListener) return;
  installed = true;
  document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
  document.addEventListener("click", onClick, { capture: true, passive: true });
  document.addEventListener("drop", onDrop, { capture: true, passive: true });
}

/** The areas (for stats) and the last presses with their cost. */
export const pressStats = () => ({
  areas: [...AREAS.values()].map((a) => ({ key: a.key, selector: a.selector, priority: a.priority })),
  presses: PRESSES.slice()
});
