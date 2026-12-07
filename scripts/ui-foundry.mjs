/**
 * FOUNDRY CLICK: SoundPads' own built-in integration of its interface sounds (api.ui, ui-sounds.mjs): a short neutral click on a
 * control ANYWHERE in Foundry that no other module's area answers (the sidebar and its directories, scene controls, window headers,
 * settings, dialogs, the hotbar, chat, other modules' windows...). It is the dispatcher's FALLBACK area (ui-press.mjs: selector null),
 * so a system's sheets or a module's own windows that register an area keep their own cues and this one never doubles them.
 * Shows in the help (?) and gear windows like any registered module ("Foundry: interface clicks"), with its own WORLD switch
 * "ui:foundry" and a per-user volume slider; heard only by the person who acts, at their Interface volume.
 *
 * THE FILE: Game Audio Bundle 1, "Buttons And Switches/Light_Switch_019" (module gAudioBundle-1): one dry mechanical transient
 * (~30 ms audible above -40 dB, single hit, spectral centroid ~4.8 kHz), the least tiring of the installed clicks for a sound heard on
 * every press. Measured against the other candidates (2026-12-07): Button_On_Off_064 (22 ms but brighter, 6.2 kHz, with a small
 * pre-click), Vintage_Radio_Button_006 (press + release: two hits), Glitch / synth / app clicks (coloured, sci-fi), and the sheets'
 * hit_pierce_1 (a weapon hit with a body: too aggressive for every click in Foundry). Its file peaks at +2 dBFS: a fixed gain of 0.16
 * puts the click's peak at about -14 dBFS, where the sheets' button cue peaks. Without the pack installed: silence.
 *
 * SILENT here (their press makes its own sound): SoundPads' own pad tiles, soundscapes and a tile's loop toggle and the Playlists sidebar's play,
 * pause and stop controls.
 */
import { UI } from "./ui-sounds.mjs";

const OWNER = "foundry";
const MODULE_ID = "tabletop-audio-soundpads";
export const CUES = Object.freeze({
  click: { module: "gAudioBundle-1", files: ["src/Buttons And Switches/Light_Switch_019.ogg"], gain: 0.16, duration: 0.2, minGapMs: 50, voices: 2 }
});
export const SILENT = [
  ".tas-app [data-action=\"tile\"]", ".tas-app [data-action=\"playSoundscape\"]", ".tas-app [data-action=\"loopToggle\"]",
  "[data-action=\"playlistPlay\"]", "[data-action=\"playlistStop\"]", "[data-action=\"soundPlay\"]", "[data-action=\"soundPause\"]", "[data-action=\"soundStop\"]"
].join(", ");

/** The fallback area's answer: the click on a control, except the ones that sound themselves. Pure (node tests). */
export function foundryPress({ control }) {
  if (!control) return null;
  try { if (control.closest(SILENT)) return null; } catch { return null; }
  return "click";
}

Hooks.once("ready", () => {
  try {
    const L = (k) => game.i18n.localize(`TAS.UiFoundry.${k}`);
    const set = UI.register(OWNER, { click: { ...CUES.click, label: L("click") } },
      { module: MODULE_ID, name: L("name"), use: L("use"), icon: "fa-solid fa-computer-mouse" });
    set.area({ id: "everywhere", selector: null, press: foundryPress });
  } catch (err) { console.warn(`${MODULE_ID} | foundry click`, err); }
});
