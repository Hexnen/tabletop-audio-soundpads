// node --test tests/ui-press.test.mjs
// The one click dispatcher (ui-press.mjs) and the built-in Foundry click (ui-foundry.mjs): what counts as a press on a control (text
// fields, disabled and close buttons silent), which presses wait for their click (drag starts, dialogs, context menus), which area
// answers (innermost, then priority, else the fallback), exactly one play per press, a held dialog click cancelled by its action's own
// cue, keyboard activation, drops, and the Foundry click's silent controls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/* ---- a tiny DOM: elements with a parent chain and the selector forms the dispatcher's selectors use ---- */
class El {
  constructor(tag, { attrs = {}, cls = [], id = null, parent = null, disabled = false } = {}) {
    Object.assign(this, { tagName: tag.toUpperCase(), attrs: { ...attrs }, cls: new Set(cls), id, parent, disabled });
    if (id) this.attrs.id = id;
  }
  getAttribute(k) { return this.attrs[k] ?? null; }
  matches(sel) { return splitList(sel).some((s) => matchComplex(this, s)); }
  closest(sel) { for (let e = this; e; e = e.parent) if (e.matches(sel)) return e; return null; }
  contains(o) { for (let e = o; e; e = e.parent) if (e === this) return true; return false; }
}
globalThis.Element = El;
function splitList(sel) {      // split on top-level commas (not inside brackets or parentheses)
  const out = []; let depth = 0, cur = "", q = false;
  for (const ch of sel) {
    if (ch === "\"") q = !q;
    if (!q && (ch === "[" || ch === "(")) depth++;
    if (!q && (ch === "]" || ch === ")")) depth--;
    if (!q && ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function matchComplex(el, s) {      // "a b" descendant form, else one compound
  const parts = s.split(/\s+(?![^[]*\])/);
  if (parts.length === 1) return matchCompound(el, s);
  if (!matchCompound(el, parts.at(-1))) return false;
  for (let e = el.parent; e; e = e.parent) if (matchComplex(e, parts.slice(0, -1).join(" "))) return true;
  return false;
}
function matchCompound(el, s) {
  const m = /^([a-z-]*)(.*)$/.exec(s);
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  let rest = m[2];
  while (rest) {
    let r;
    if ((r = /^\.([\w-]+)/.exec(rest))) { if (!el.cls.has(r[1])) return false; }
    else if ((r = /^#([\w-]+)/.exec(rest))) { if (el.id !== r[1]) return false; }
    else if ((r = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest))) { if (!attrOk(el, r[1], r[2])) return false; }
    else if ((r = /^:not\(\[([\w-]+)(?:="([^"]*)")?\]\)/.exec(rest))) { if (attrOk(el, r[1], r[2])) return false; }
    else if ((r = /^:disabled/.exec(rest))) { if (!el.disabled) return false; }
    else throw new Error(`selector not supported by the test DOM: ${s}`);
    rest = rest.slice(r[0].length);
  }
  return true;
}
const attrOk = (el, k, v) => k in el.attrs && (v === undefined || el.attrs[k] === v);

const handlers = {};
const body = new El("body");
globalThis.document = { body, activeElement: null, addEventListener: (t, fn) => { handlers[t] = fn; }, createElement: (t) => new El(t) };

const P = await import("../scripts/ui-press.mjs");
const mk = (tag, parent, o = {}) => new El(tag, { ...o, parent });

/* ---- the page ---- */
const sidebar = mk("section", body, { id: "sidebar" });
const sideBtn = mk("button", sidebar, { attrs: { "data-action": "tab" } });
const sideIcon = mk("i", sideBtn);
const entry = mk("li", sidebar, { cls: ["directory-item"], attrs: { draggable: "true" } });
const entryName = mk("a", entry, { attrs: { "data-action": "edit" } });
const search = mk("input", sidebar, { attrs: { type: "search" } });
const sheet = mk("div", body, { cls: ["application", "sys", "actor"] });
const sheetTab = mk("a", mk("nav", sheet, { cls: ["tabs"] }), { attrs: { "data-action": "tab", "data-tab": "a" } });
const sheetBtn = mk("button", sheet);
const sheetText = mk("input", sheet, { attrs: { type: "text" } });
const sheetClose = mk("button", sheet, { attrs: { "data-action": "close" } });
const mod = mk("div", body, { cls: ["application", "my-mod"] });
const modBtn = mk("button", mod);
const modInSheet = mk("div", sheet, { cls: ["my-mod"] });
const modInSheetBtn = mk("button", modInSheet);
const dlg = mk("dialog", body, { cls: ["application", "dialog"] });
const dlgYes = mk("button", dlg, { attrs: { "data-action": "yes", type: "submit" } });
const ctxMenu = mk("nav", body, { id: "context-menu" });
const ctxItem = mk("li", mk("ol", ctxMenu, { cls: ["context-items"] }), { cls: ["context-item"] });
const canvas = mk("canvas", body, { id: "board" });

test("controlOf: buttons and their icons, links, checkboxes, context items; never text, selects, disabled or close", () => {
  assert.equal(P.controlOf(sideIcon), sideBtn);
  assert.equal(P.controlOf(entryName), entryName);
  assert.equal(P.controlOf(ctxItem), ctxItem);
  const box = mk("input", sheet, { attrs: { type: "checkbox" } });
  assert.equal(P.controlOf(box), box);
  for (const e of [search, sheetText, mk("select", sheet), mk("textarea", sheet), mk("input", sheet, { attrs: { type: "range" } }), mk("input", sheet, { attrs: { type: "number" } })]) assert.equal(P.controlOf(e), null, e.tagName);
  assert.equal(P.controlOf(mk("span", mk("div", sheet, { attrs: { contenteditable: "true" } }))), null, "an editor");
  assert.equal(P.controlOf(mk("button", sheet, { disabled: true })), null, "disabled");
  assert.equal(P.controlOf(mk("a", sheet, { attrs: { "data-action": "x", "aria-disabled": "true" } })), null, "aria-disabled");
  assert.equal(P.controlOf(sheetClose), null, "close");
  assert.equal(P.controlOf(canvas), null, "the canvas");
  assert.equal(P.controlOf(mk("label", sheet)), null, "a label");
});

test("clickTimed: draggables, dialogs and context menus wait for the click", () => {
  assert.equal(P.clickTimed(entryName), true);
  assert.equal(P.clickTimed(dlgYes), true);
  assert.equal(P.clickTimed(ctxItem), true);
  assert.equal(P.clickTimed(sideBtn), false);
  assert.equal(P.clickTimed(sheetBtn), false);
});

test("compile / areaOf: innermost root, then priority, then the later; else the fallback", () => {
  const areas = [
    { key: "sys/sheets", selector: ".application.sys", priority: 10, seq: 1 },
    { key: "mod/ui", selector: ".my-mod", priority: 0, seq: 2 },
    { key: "foundry/x", selector: null, priority: 0, seq: 3 }
  ];
  const c = P.compile(areas);
  assert.equal(c.fallback.key, "foundry/x");
  assert.deepEqual(c.list.map((a) => a.key), ["sys/sheets", "mod/ui"]);
  assert.equal(P.areaOf(sheetBtn, c).area.key, "sys/sheets");
  assert.equal(P.areaOf(modBtn, c).area.key, "mod/ui");
  assert.equal(P.areaOf(modInSheetBtn, c).area.key, "mod/ui", "the innermost root wins");
  assert.equal(P.areaOf(sideBtn, c).area.key, "foundry/x");
  assert.equal(P.areaOf(sideBtn, c).root, body);
  const both = mk("button", mk("div", body, { cls: ["application", "sys", "my-mod"] }));
  assert.equal(P.areaOf(both, c).area.key, "sys/sheets", "one element in two areas: the higher priority");
  assert.equal(P.areaOf(sideBtn, P.compile(areas.slice(0, 2))), null, "no fallback: nothing");
});

/* ---- the dispatcher, end to end (a spy instead of the cues) ---- */
const played = [];
const spy = (owner) => (name, ev) => { played.push(`${owner}.${name}`); return true; };
const touched = [], dropped = [];
P.addArea("foundry", { id: "everywhere", selector: null, cue: "click" }, spy("foundry"));
P.addArea("sys", { id: "sheets", selector: ".application.sys", priority: 10, touch: (ev, root) => touched.push(root), drop: (ev, root) => dropped.push(root),
  press: ({ target, control }) => (target.closest("nav.tabs [data-tab]") ? "tab" : control ? "button" : null) }, spy("sys"));
P.addArea("mod", { id: "ui", selector: ".my-mod", cue: "click" }, spy("mod"));
const down = (target, o = {}) => handlers.pointerdown({ target, button: 0, isPrimary: true, ...o });
const click = (target, o = {}) => handlers.click({ target, detail: 1, pointerType: "mouse", ...o });
const press = (target) => { down(target); click(target); };
const tick = () => new Promise((r) => setTimeout(r, 5));

test("one listener set, one play per press, the right area", async () => {
  assert.ok(handlers.pointerdown && handlers.click && handlers.drop, "pointerdown, click and drop listened once");
  const cases = [[sideIcon, "foundry.click"], [sheetTab, "sys.tab"], [sheetBtn, "sys.button"], [modBtn, "mod.click"], [modInSheetBtn, "mod.click"]];
  for (const [el, want] of cases) { played.length = 0; press(el); await tick(); assert.deepEqual(played, [want], want); }
  for (const el of [sheetText, search, sheetClose, canvas, mk("div", sheet)]) { played.length = 0; press(el); await tick(); assert.deepEqual(played, [], el.tagName); }
});

test("drag starts are silent; a real click of a draggable sounds once, at the click", async () => {
  played.length = 0;
  down(entryName); assert.deepEqual(played, [], "nothing at the press");
  click(entryName); assert.deepEqual(played, ["foundry.click"]);
  played.length = 0; down(entryName); await tick(); assert.deepEqual(played, [], "dragged: no click event, no sound");
});

test("a dialog's / context menu's click waits one macrotask; a cue of its own action cancels it", async () => {
  played.length = 0;
  press(dlgYes); assert.deepEqual(played, [], "held"); await tick(); assert.deepEqual(played, ["foundry.click"]);
  played.length = 0;
  press(ctxItem); P.cancelHeld(); /* e.g. preDeleteItem played "unequip" in the click's microtasks */ await tick();
  assert.deepEqual(played, [], "cancelled: the action's own cue was the one sound");
});

test("right button: no sound, but the area is touched; keyboard activation sounds once; synthetic clicks do not", async () => {
  played.length = 0; touched.length = 0;
  down(sheetBtn, { button: 2 }); assert.deepEqual(played, []); assert.equal(touched.at(-1), sheet);
  document.activeElement = sheetBtn;
  click(sheetBtn, { detail: 0, pointerType: "" }); assert.deepEqual(played, ["sys.button"]);
  played.length = 0; document.activeElement = null;
  click(sheetBtn, { detail: 0, pointerType: "" }); assert.deepEqual(played, [], "a script's click() / a label forwarding: silent");
});

test("drops go to the area's drop handler; stats keep each press's cost", () => {
  handlers.drop({ target: sheetBtn }); assert.equal(dropped.at(-1), sheet);
  const s = P.pressStats();
  assert.ok(s.areas.length >= 3 && s.presses.length > 0 && s.presses.every((p) => typeof p.ms === "number" && p.ms >= 0));
});

test("re-adding an area replaces it; removing an owner's areas falls back", async () => {
  P.addArea("mod", { id: "ui", selector: ".my-mod", cue: "other" }, spy("mod"));
  played.length = 0; press(modBtn); assert.deepEqual(played, ["mod.other"]);
  P.removeAreas("mod");
  played.length = 0; press(modBtn); assert.deepEqual(played, ["foundry.click"]);
});

test("ui-sounds: every starting cue cancels a held click; areas live on the cue set; re-registering drops them", () => {
  const src = readFileSync(new URL("../scripts/ui-sounds.mjs", import.meta.url), "utf8");
  assert.match(src, /this\.last = now;\s*cancelHeld\(\);/);
  assert.match(src, /area: \(def\) => addArea\(owner, def/);
  assert.match(src, /removeAreas\(owner\);/);
  assert.match(src, /v: 2,/);
});

test("the Foundry click: the fallback area, a neutral switch click, silent on controls that sound themselves", async () => {
  globalThis.Hooks ??= { once: () => {}, on: () => {}, callAll: () => {} };
  const F = await import("../scripts/ui-foundry.mjs");
  assert.equal(F.CUES.click.module, "gAudioBundle-1");
  assert.match(F.CUES.click.files[0], /Light_Switch_019\.ogg$/);
  assert.ok(F.CUES.click.gain > 0 && F.CUES.click.gain <= 0.3, "quiet: heard on every click");
  assert.equal(F.foundryPress({ control: sideBtn }), "click");
  assert.equal(F.foundryPress({ control: null }), null);
  const pl = mk("a", sidebar, { attrs: { "data-action": "soundPlay" } });
  const tile = mk("button", mk("div", body, { cls: ["tas-app"] }), { attrs: { "data-action": "tile" } });
  assert.equal(F.foundryPress({ control: pl }), null);
  assert.equal(F.foundryPress({ control: tile }), null);
  const file = new URL(`../../${F.CUES.click.module}/${F.CUES.click.files[0]}`, import.meta.url);
  try { readFileSync(file); } catch (err) { if (err.code !== "ENOENT") throw err; }      // the pack may be absent where tests run
  for (const lang of ["en", "pl"]) {
    const d = JSON.parse(readFileSync(new URL(`../lang/${lang}.json`, import.meta.url), "utf8"));
    assert.ok(d["TAS.UiFoundry.name"] && d["TAS.UiFoundry.use"] && d["TAS.UiFoundry.click"], lang);
  }
  assert.match(readFileSync(new URL("../scripts/module.mjs", import.meta.url), "utf8"), /import "\.\/ui-foundry\.mjs";/);
});
