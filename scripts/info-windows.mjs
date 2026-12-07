/**
 * The two windows behind the SoundPad's header icons:
 *   ? (HelpWindow)          a short how-to and every integrated module / resource with its status, author, licence and link
 *   gear (GearWindow)       what is there now (Tabletop Audio downloads, each pack's size when known) and the on/off switches
 * Both read the same lists (PACK_SOURCES, PARTNERS, the switches of integrations.mjs); rows come from integration-rows.mjs.
 * Players may open them too: they see everything, but only a GM can flip a world switch (client switches are their own).
 */

import { PACK_SOURCES, knownCounts, loadSections, loadSourceIndex, probeModules, sourceById, sourceStatus } from "./packs.mjs";
import { MODULE_ID, UI_KEY, integrationOn, registeredPartners, setIntegration } from "./integrations.mjs";
import { UI, setCueVolume, uiCueRows } from "./ui-sounds.mjs";
import { packRows, partnerRows, ttaSummary } from "./integration-rows.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** A partner module's state: "active" | "installed" | "missing". */
function partnerState(id) {
  const mod = game.modules.get(id);
  return mod?.active ? "active" : mod ? "installed" : "missing";
}

/** moinen-maps: are its weather sounds on (its world setting `weatherSound`)? An i18n key, or null when unknown. */
function partnerDetail(id) {
  if (id !== "moinen-maps") return null;
  try {
    const on = game.settings.get(id, "weatherSound")?.on;
    if (typeof on !== "boolean") return null;
    return on ? "TAS.Info.Partner.mapsOn" : "TAS.Info.Partner.mapsOff";
  } catch { return null; }
}

/** Everything both windows show, from the module api's data (TAS: index + soundscapes). */
function baseContext() {
  const TAS = game.modules.get(MODULE_ID)?.api?.TAS;
  return {
    isGM: !!game.user?.isGM,
    tta: ttaSummary(TAS?.index, TAS?.soundscapes),
    packs: packRows(PACK_SOURCES, { status: sourceStatus, counts: knownCounts, on: integrationOn }),
    partners: partnerRows({ state: partnerState, on: integrationOn, extra: partnerDetail, registered: registeredPartners(),
      cues: (p) => (p.key.startsWith(UI_KEY) ? uiCueRows(p.id) : null) }),
    channelIcons: integrationOn("channelIcons")
  };
}

/** Shared behaviour: one instance each, re-render when a switch or a module probe changes. */
class InfoWindow extends HandlebarsApplicationMixin(ApplicationV2) {
  static open() {
    const existing = foundry.applications.instances.get(this.DEFAULT_OPTIONS.id);
    if (existing) return existing.rendered ? existing.bringToFront() : existing.render({ force: true });
    return new this().render({ force: true });
  }

  #hook = null;
  #probed = false;

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    return Object.assign(context, baseContext());
  }

  _onFirstRender(context, options) {
    super._onFirstRender(context, options);
    this.#hook = Hooks.on("tabletopAudioIntegrationsChanged", () => this.render());
    // "installed but off" of a module made for another game system needs a probe: once, then show it.
    if (!this.#probed) {
      this.#probed = true;
      probeModules().then(() => { if (this.rendered) this.render(); });
    }
  }

  _onClose(options) {
    super._onClose(options);
    if (this.#hook !== null) Hooks.off("tabletopAudioIntegrationsChanged", this.#hook);
    this.#hook = null;
  }
}

export class HelpWindow extends InfoWindow {
  static DEFAULT_OPTIONS = {
    id: "tas-help",
    classes: ["tabletop-audio-soundpads", "tas-info"],
    window: { title: "TAS.Info.HelpTitle", icon: "fa-solid fa-circle-question", resizable: true },
    position: { width: 600, height: 640 }
  };
  static PARTS = { main: { template: "modules/tabletop-audio-soundpads/templates/help.hbs", scrollable: [""] } };
}

export class GearWindow extends InfoWindow {
  static DEFAULT_OPTIONS = {
    id: "tas-gear",
    classes: ["tabletop-audio-soundpads", "tas-info"],
    window: { title: "TAS.Info.GearTitle", icon: "fa-solid fa-gear", resizable: true },
    position: { width: 600, height: 640 },
    actions: { count: GearWindow.#onCount, cueReset: GearWindow.#onCueReset }
  };
  static PARTS = { main: { template: "modules/tabletop-audio-soundpads/templates/gear.hbs", scrollable: [""] } };

  /** Packs being counted (their whole index loads in the background). */
  #counting = new Set();
  #sectionsAsked = false;

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    for (const p of context.packs) p.counting = this.#counting.has(p.id);
    return context;
  }

  _onRender(context, options) {
    super._onRender(context, options);
    for (const input of this.element.querySelectorAll("input.tas-switch[data-key]")) {
      input.addEventListener("change", (event) => this.#onSwitch(event));
    }
    // a cue's volume (client): live while dragging, the cue itself plays once when let go (hear the new loudness)
    for (const range of this.element.querySelectorAll("input.tas-cue-range[data-cue]")) {
      range.addEventListener("input", (event) => this.#onCueVolume(event.currentTarget, false));
      range.addEventListener("change", (event) => this.#onCueVolume(event.currentTarget, true));
    }
    // The group count of every usable pack is cheap (an index or one folder listing): ask once, show when in.
    if (!this.#sectionsAsked) {
      this.#sectionsAsked = true;
      const jobs = context.packs.filter((p) => p.usable && p.groups === null).map((p) => loadSections(sourceById(p.id)).catch(() => null));
      if (jobs.length) Promise.all(jobs).then(() => { if (this.rendered) this.render(); });
    }
  }

  async #onSwitch(event) {
    const input = event.currentTarget;
    const key = input.dataset.key;
    const world = input.dataset.scope === "world";
    if (world && !game.user.isGM) { input.checked = !input.checked; return; }
    input.disabled = true;
    try {
      await setIntegration(key, input.checked);
    } catch (err) {
      console.error(`${MODULE_ID} | could not switch ${key}`, err);
      ui.notifications?.error(game.i18n.localize("TAS.Info.SwitchFailed"));
    }
    // A client switch fires no world hook: show it now. (A world one re-renders through the hook.)
    if (!world && this.rendered) this.render();
  }

  #onCueVolume(range, done) {
    const name = range.dataset.cue, pct = Math.round(Number(range.value) || 0);
    setCueVolume(name, pct / 100);
    const row = range.closest(".tas-cue-vol");
    const out = row?.querySelector(".tas-cue-pct");
    if (out) out.textContent = `${pct}%`;
    const reset = row?.querySelector(".tas-cue-reset");
    if (reset) reset.disabled = pct === 100;
    if (done) UI.play(name);
  }

  /** A cue's volume back to its module's default (100%). */
  static async #onCueReset(event, target) {
    await setCueVolume(target.dataset.cue, 1);
    this.render();
  }

  /** Count a pack's sounds: its whole search index (names and paths only, nothing is decoded). */
  static #onCount(event, target) {
    const id = target.dataset.id;
    const source = sourceById(id);
    if (!source || this.#counting.has(id)) return;
    this.#counting.add(id);
    this.render();
    const st = loadSourceIndex(source);
    st.promise?.finally(() => {
      this.#counting.delete(id);
      if (this.rendered) this.render();
    });
  }
}
