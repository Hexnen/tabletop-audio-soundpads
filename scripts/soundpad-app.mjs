import { MODULE_ID, TAS, emit, getSetting, SOUNDSCAPE_PAD } from "./module.mjs";
import { buildEntries, buildGroupEntries, makeEntry, normalize, searchSounds, trailText } from "./sound-search.mjs";
import { groupDragData, localPathOf, setDragData, soundDragData } from "./drag.mjs";
import { GearWindow, HelpWindow } from "./info-windows.mjs";
import { availableSources, loadSections, loadSourceIndex, probeInstalled, sourceById, sourceGroupEntries } from "./packs.mjs";

/** Picker tab id of a sound pack ("pack-psfx"); the other tabs are "all", "pads" and "soundscapes". */
const PACK_TAB = "pack-";
const ALL_TAB = "all";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class SoundPadApp extends HandlebarsApplicationMixin(ApplicationV2) {
  /** Per-layer desired volume (input space), keyed by `${padId}::${layerId}` (layer ids like bg_3 repeat across pads). */
  #volumes = new Map();
  /** Per-layer auto-repeat interval in seconds (0 = off), keyed by layerId. */
  #repeats = new Map();
  /** Per-layer loop-mode override (bool), keyed by `${padId}::${layerId}`; default = layer.loop. */
  #loops = new Map();
  #filter = "all";
  #padId = null;
  /** "pads" = cover-art picker, "pad" = the selected pad's board. */
  #view = "pads";
  /** Within the picker: "pads" or "soundscapes". */
  #browseTab = "pads";
  /** Sound-pack tabs: resolved sections per source id (loaded lazily, once). */
  #packSections = new Map();
  /** Soundscape genre filter. */
  #ssGenre = "all";
  /** Soundscape search text (title/flavor). */
  #ssSearch = "";
  /** Soundscape playback toggles (like Tabletop Audio's Loop + XFADE). */
  #ssLoop = true;
  #ssFade = true;
  /** Collapsible genre-filter drawer. */
  #ssFiltersOpen = false;
  /** Right "now playing" drawer. */
  #nowPlayingOpen = false;
  /** Playback-progress animation. */
  #progressTimer = null;
  #litProgress = new Set();
  #litWait = new Set();
  /** Remembered scroll offset so a re-render doesn't jump to the top. */
  #scroll = 0;
  /** Pad ids whose audio has been preloaded (so plays are instant). */
  #preloaded = new Set();
  /** A volume slider is being dragged: hold re-renders (they would replace it mid-drag). */
  #dragging = false;
  #renderQueued = false;
  /**
   * Search box of the All, SoundPads and sound-pack tabs: one query per tab (kept
   * across re-renders, tab switches and close/reopen), debounce, flat index.
   */
  #queries = new Map();
  #renderedQuery = "";
  #searchTimer = null;
  /** A pack index grew while its results are shown: one re-render per INDEX_REFRESH ms. */
  #indexTimer = null;
  #resetScroll = false;
  /** Layers shown as search results, keyed `${padId}::${layerId}` (for hover preload). */
  #searchLayers = new Map();
  static #searchIndex = null;

  static SEARCH_LIMIT = 40;
  static GROUP_LIMIT = 24;
  static SEARCH_DEBOUNCE = 120;
  static INDEX_REFRESH = 400;

  // Tabletop Audio's standard "Every N" choices (seconds).
  static REPEAT_OPTIONS = [0, 10, 15, 30, 60, 120, 180, 300, 900, 1800];

  static DEFAULT_OPTIONS = {
    id: "tas-soundpad",
    classes: ["tabletop-audio-soundpads", "tas-app"],
    tag: "div",
    window: {
      title: "TAS.Title",
      icon: "fa-solid fa-record-vinyl",
      resizable: true
    },
    position: { width: 760, height: 640 },
    actions: {
      browse: SoundPadApp.#onBrowse,
      switchTab: SoundPadApp.#onSwitchTab,
      ssFilter: SoundPadApp.#onSsFilter,
      ssLoop: SoundPadApp.#onSsLoop,
      ssFade: SoundPadApp.#onSsFade,
      toggleSsFilters: SoundPadApp.#onToggleSsFilters,
      toggleNowPlaying: SoundPadApp.#onToggleNowPlaying,
      stopItem: SoundPadApp.#onStopItem,
      loopItem: SoundPadApp.#onLoopItem,
      goToItem: SoundPadApp.#onGoToItem,
      playSoundscape: SoundPadApp.#onPlaySoundscape,
      openPad: SoundPadApp.#onOpenPad,
      filterCat: SoundPadApp.#onFilter,
      tile: SoundPadApp.#onTile,
      loopToggle: SoundPadApp.#onLoopToggle,
      stopAll: SoundPadApp.#onStopAll,
      toggleBroadcast: SoundPadApp.#onToggleBroadcast,
      openHelp: () => HelpWindow.open(),
      openGear: () => GearWindow.open()
    }
  };

  /** The header's own icons, right of the title: help (?) and the gear (integrations). Foundry's frame-button style. */
  static FRAME_BUTTONS = [
    { action: "openHelp", icon: "fa-solid fa-circle-question", label: "TAS.Info.HelpTitle" },
    { action: "openGear", icon: "fa-solid fa-gear", label: "TAS.Info.GearTitle" }
  ];

  /** v14: Foundry renders these into the header, before the close button. */
  _getFrameButtons(options) {
    return [...super._getFrameButtons(options), ...SoundPadApp.FRAME_BUTTONS];
  }

  /** v13 has no frame buttons: the same buttons, put in by hand where v14 puts them. */
  async _renderFrame(options) {
    const frame = await super._renderFrame(options);
    if (typeof super._getFrameButtons !== "function") {
      const close = frame.querySelector(".window-header [data-action=close]");
      for (const b of SoundPadApp.FRAME_BUTTONS) {
        const label = game.i18n.localize(b.label);
        close?.insertAdjacentHTML("beforebegin", `<button type="button" class="header-control ${b.icon} icon" data-action="${b.action}" data-tooltip aria-label="${label}"></button>`);
      }
    }
    return frame;
  }

  // NB: literal path, not `${MODULE_ID}` — this static initializer runs while
  // module.mjs is still mid-import, so MODULE_ID would be in its TDZ here.
  static PARTS = {
    main: { template: "modules/tabletop-audio-soundpads/templates/soundpad.hbs" }
  };

  /** Singleton open/focus helper. */
  static open() {
    // ApplicationV2 instances are not tracked in ui.windows (V1 only).
    const existing = foundry.applications.instances.get(SoundPadApp.DEFAULT_OPTIONS.id);
    if (existing instanceof SoundPadApp) {
      if (existing.rendered) {
        existing.bringToFront();
        return existing;
      }
      return existing.render({ force: true });
    }
    return new SoundPadApp().render({ force: true });
  }

  /**
   * Defer re-renders while a volume slider is held. Dragging a playing loop's
   * slider writes the PlaylistSound volume, whose update hook re-renders the
   * window; replacing the slider under the pointer ends the drag.
   */
  async render(options = {}, _options = {}) {
    if (this.#dragging && this.rendered) {
      this.#renderQueued = true;
      return this;
    }
    return super.render(options, _options);
  }

  #onSliderDown() {
    this.#dragging = true;
    const end = () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      this.#dragging = false;
      if (this.#renderQueued) {
        this.#renderQueued = false;
        if (this.rendered) this.render();
      }
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  get padId() {
    if (this.#padId) return this.#padId;
    const last = getSetting("lastPad");
    if (last && TAS.index.some((p) => p.id === last)) return last;
    return TAS.index[0]?.id ?? null;
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    context.repeatOptions = SoundPadApp.REPEAT_OPTIONS.map((sec) => ({
      sec,
      label: this.#repeatLabel(sec)
    }));
    const padId = this.padId;
    const pad = padId ? await TAS.getPad(padId).catch(() => null) : null;

    const entry = TAS.index.find((p) => p.id === padId);
    context.isGM = game.user.isGM;
    context.broadcasting = TAS.canBroadcast();
    context.notDownloaded = TAS.preferLocal() && entry && entry.downloaded === false;
    context.padId = padId;
    context.browse = this.#view === "pads" || !pad;
    context.pads = TAS.index.map((p) => ({ ...p, selected: p.id === padId }));
    context.pad = pad;
    context.filter = this.#filter;

    // "Now playing" is module-wide — show it regardless of the current view.
    context.nowPlaying = this.#buildNowPlaying();
    context.npCount = context.nowPlaying.length;
    context.nowPlayingOpen = this.#nowPlayingOpen;

    if (context.browse) {
      // Packs readable while merely installed (WFRP4e Sounds) are looked up once per session.
      await probeInstalled();
      const packs = availableSources();
      // A pack whose module was switched off (or a stale tab id) falls back to the pads.
      if (this.#browseTab.startsWith(PACK_TAB) && !packs.some((p) => PACK_TAB + p.id === this.#browseTab)) {
        this.#browseTab = "pads";
      }
      context.packTabs = packs.map((p) => ({
        tab: PACK_TAB + p.id, label: p.label, icon: p.icon, active: this.#browseTab === PACK_TAB + p.id
      }));
      context.tabAll = this.#browseTab === ALL_TAB;
      context.tabPads = this.#browseTab === "pads";
      context.tabSS = this.#browseTab === "soundscapes";
      context.tabPack = this.#browseTab.startsWith(PACK_TAB);
      context.hasSearch = !context.tabSS;
      if (context.tabPack) {
        const source = sourceById(this.#browseTab.slice(PACK_TAB.length));
        this.#preparePack(context, source);
        await this.#prepareSearch(context, { sources: [source] });
      }
      if (context.tabSS) this.#prepareSoundscapes(context);
      if (context.tabPads) await this.#prepareSearch(context, { pads: true });
      if (context.tabAll) {
        await this.#prepareSearch(context, { pads: true, soundscapes: true, sources: packs, all: true });
        if (!context.searching) this.#prepareAllGroups(context, packs);
      }
    }

    if (!context.browse && pad) {
      context.categories = ["all", ...pad.categories].map((c) => ({
        key: c,
        active: c === this.#filter,
        // Sound packs name their own categories (their sub-folders).
        label: pad.categoryLabels?.[c] ?? game.i18n.localize(`TAS.Cat.${c}`)
      }));
      context.tiles = pad.layers.map((l) => this.#tileFor(padId, l));
      if (pad.credit) context.padCredit = { text: game.i18n.localize(pad.credit), link: pad.link };
    } else {
      context.categories = [];
      if (!context.searching) context.tiles = [];
    }
    return context;
  }

  /**
   * Loop mode of a tile. A playing layer reports its live document (the loop
   * may have been started from another window, before a reload or by another
   * GM, so #loops can be empty), so a click stops it instead of firing a
   * one-shot. Idle tiles use the choice made here, else the layer default.
   */
  #isLooped(padId, l) {
    if (TAS.engine.isActive(padId, l.id)) return TAS.engine.isLooping(padId, l.id);
    return this.#loops.get(this.#lk(padId, l.id)) ?? l.loop;
  }

  /** One sound tile (board or search result). `l` is the pad layer. */
  #tileFor(padId, l) {
    const active = TAS.engine.isActive(padId, l.id);
    const looped = this.#isLooped(padId, l);
    const vol = this.#tileVolume(padId, l);
    return {
      ...l,
      active,
      looped,
      // Stop when playing a loop, play-loop when armed, bolt for one-shot.
      stateIcon: active ? "fa-circle-stop" : looped ? "fa-circle-play" : "fa-bolt",
      volume: vol,
      pct: Math.round(vol * 100),
      shown: this.#filter === "all" || l.category === this.#filter,
      // Auto-repeat (TTA's "Every N") only applies when not looping; the
      // loop button takes precedence, exactly like Tabletop Audio.
      repeatable: !looped,
      // The engine's running repeater is the truth (survives close/reopen,
      // cleared by Stop all / the now-playing drawer).
      repeatSec: TAS.engine.getRepeatInterval(padId, l.id)
    };
  }

  /**
   * A tile's volume in Foundry's perceptual "input" space (sliders read the same
   * as the native "currently playing" sliders). While playing, the live
   * (document-synced) value; otherwise the desired/default.
   */
  #tileVolume(padId, l) {
    const liveVol = TAS.engine.isActive(padId, l.id) ? TAS.engine.getVolume(padId, l.id) : null;
    return liveVol ?? this.#volumes.get(this.#lk(padId, l.id)) ?? this.#toInput(l.gain ?? 0.5);
  }

  /** The layer behind a rendered tile: a search result's, else its (loaded) pad's. */
  #layerOf(padId, layerId) {
    return this.#searchLayers.get(this.#lk(padId, layerId))
      ?? TAS.padCache.get(padId)?.layers?.find((l) => l.id === layerId) ?? null;
  }

  /**
   * The SoundPads tab's search index, loaded once: its pads (found by name) and
   * every pad's sounds. Trails start with the tab name, so the All tab shows it.
   */
  static async #getSearchIndex() {
    SoundPadApp.#searchIndex ??= (async () => {
      const tab = game.i18n.localize("TAS.Tab.Pads");
      const pads = await Promise.all(TAS.index.map((p) => TAS.getPad(p.id).catch(() => null)));
      const sounds = buildEntries(pads.filter(Boolean), (c) =>
        game.i18n.has(`TAS.Cat.${c}`) ? game.i18n.localize(`TAS.Cat.${c}`) : "", (pad) => [tab, pad.name]);
      const groups = buildGroupEntries(TAS.index.map((p) => ({ padId: p.id, name: p.name, trail: [tab], icon: "fa-solid fa-grip" })));
      return { groups, sounds };
    })();
    return SoundPadApp.#searchIndex;
  }

  /** Soundscapes as group entries of the All tab (title, description, genres). */
  static #soundscapeEntries() {
    const tab = game.i18n.localize("TAS.Tab.Soundscapes");
    return (TAS.soundscapes?.tracks ?? []).map((t) => makeEntry(t.title, [tab, t.flavor ?? "", ...(t.genres ?? [])], {
      name: t.title, num: t.num, trail: [tab], padName: tab, icon: "fa-solid fa-compact-disc", soundscape: true
    }));
  }

  get #query() {
    return this.#queries.get(this.#browseTab) ?? "";
  }

  set #query(value) {
    this.#queries.set(this.#browseTab, value);
  }

  /**
   * Search results of the shown tab: groups (pads, playlists, folders, soundscapes)
   * and single sounds, both ranked by searchSounds. `pads`/`soundscapes`/`sources`
   * say what the tab holds; `all` keeps the tab name in each hit's place. A pack
   * index still loading shows what it has and how far it got, and re-renders as it
   * grows (#onIndexStep).
   */
  async #prepareSearch(context, { pads = false, soundscapes = false, sources = [], all = false } = {}) {
    const query = this.#query;
    this.#renderedQuery = query;
    context.search = query;
    context.searching = !!normalize(query);
    if (!context.searching) return;
    let groups = [];
    let sounds = [];
    if (pads) {
      const idx = await SoundPadApp.#getSearchIndex();
      groups = groups.concat(idx.groups);
      sounds = sounds.concat(idx.sounds);
    }
    if (soundscapes) groups = groups.concat(SoundPadApp.#soundscapeEntries());
    let loaded = 0;
    let total = 0;
    for (const source of sources) {
      const st = loadSourceIndex(source, this.#onIndexStep);
      groups = groups.concat(st.groups);
      sounds = sounds.concat(st.sounds);
      if (!st.done) { loaded += st.loaded; total += st.total || 1; }
    }
    // The tab's own name leads every trail; inside that tab it says nothing.
    const skip = all ? 0 : 1;
    const g = searchSounds(groups, query, SoundPadApp.GROUP_LIMIT);
    context.groupHits = g.results.map((e) => ({
      padId: e.padId, num: e.num, name: e.name, icon: e.icon, soundscape: !!e.soundscape,
      where: trailText(e.trail, skip),
      current: e.soundscape ? TAS.engine.isActive(SOUNDSCAPE_PAD, `ss_${e.num}`) : false
    }));
    context.groupMore = g.total > g.results.length
      ? game.i18n.format("TAS.Search.More", { shown: g.results.length, total: g.total }) : "";
    const s = searchSounds(sounds, query, SoundPadApp.SEARCH_LIMIT);
    this.#searchLayers.clear();
    context.tiles = s.results.map((r) => {
      this.#searchLayers.set(this.#lk(r.padId, r.layer.id), r.layer);
      return { ...this.#tileFor(r.padId, r.layer), padId: r.padId, padName: trailText(r.trail, skip), shown: true };
    });
    context.searchMore = s.total > s.results.length
      ? game.i18n.format("TAS.Search.More", { shown: s.results.length, total: s.total })
      : "";
    context.searchProgress = total ? game.i18n.format("TAS.Search.Progress", { done: loaded, total }) : "";
    context.searchEmpty = !g.total && !s.total && !total;
  }

  /**
   * The All tab with no query: the groups of every tab (SoundPads, playlists,
   * folders) mixed in one list by name, each tagged with its tab. Only the tabs'
   * lists are read (as when a tab is opened), never their sounds.
   */
  #prepareAllGroups(context, sources) {
    const tab = game.i18n.localize("TAS.Tab.Pads");
    let groups = TAS.index.map((p) => ({ padId: p.id, name: p.name, trail: [tab], icon: "fa-solid fa-grip" }));
    let waiting = false;
    for (const source of sources) {
      const sections = this.#packSections.get(source.id);
      if (!sections) { waiting = true; this.#loadPackSections(source); continue; }
      if (!this.#allGroupCache.has(source.id)) this.#allGroupCache.set(source.id, sourceGroupEntries(source, sections));
      groups = groups.concat(this.#allGroupCache.get(source.id));
    }
    context.allLoading = waiting;
    context.groupHits = groups
      .map((g) => ({ padId: g.padId, name: g.name, icon: g.icon, where: trailText(g.trail.slice(0, 1)) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.where.localeCompare(b.where));
  }

  /** Group entries per source for the All tab's list (built once from the tab's sections). */
  #allGroupCache = new Map();

  /** Load a pack tab's list in the background, once; re-render when it is in. */
  #loadPackSections(source) {
    if (this.#packSections.has(source.id) || this.#sectionJobs.has(source.id)) return;
    this.#sectionJobs.add(source.id);
    loadSections(source).then((loaded) => {
      this.#packSections.set(source.id, loaded);
    }).catch((err) => {
      console.error(`${MODULE_ID} | could not list sound pack ${source.id}`, err);
      this.#packSections.set(source.id, []);
    }).finally(() => {
      this.#sectionJobs.delete(source.id);
      if (this.rendered) this.render();
    });
  }

  #sectionJobs = new Set();

  /** A pack index grew: refresh shown results that draw on it (at most every INDEX_REFRESH ms). */
  #onIndexStep = (source) => {
    if (this.#indexTimer || !this.rendered || this.#view !== "pads" || !normalize(this.#query)) return;
    if (this.#browseTab !== ALL_TAB && this.#browseTab !== PACK_TAB + source.id) return;
    this.#indexTimer = window.setTimeout(() => {
      this.#indexTimer = null;
      if (this.rendered && !this.#dragging) this.render();
    }, SoundPadApp.INDEX_REFRESH);
  };

  /** Start loading what the shown tab's search reads (on focus, before the first key). */
  #warmSearch() {
    if (this.#browseTab === "pads" || this.#browseTab === ALL_TAB) SoundPadApp.#getSearchIndex();
    if (this.#browseTab === ALL_TAB) for (const s of availableSources()) loadSourceIndex(s, this.#onIndexStep);
    if (this.#browseTab.startsWith(PACK_TAB)) {
      const source = sourceById(this.#browseTab.slice(PACK_TAB.length));
      if (source) loadSourceIndex(source, this.#onIndexStep);
    }
  }

  /**
   * A sound-pack tab: its groups (playlists / folders) as cards in sections. The
   * first visit loads the list in the background (compendium indexes or one folder
   * listing) and re-renders when it is in; nothing is fetched before that.
   */
  #preparePack(context, source) {
    context.packIcon = source.icon;
    context.packCredit = source.credit ? game.i18n.localize(source.credit) : "";
    context.packLink = source.link;
    const sections = this.#packSections.get(source.id);
    if (!sections) {
      context.packLoading = true;
      this.#loadPackSections(source);
      return;
    }
    context.packSections = sections;
  }

  #prepareSoundscapes(context) {
    const cat = TAS.soundscapes ?? { genres: [], tracks: [] };
    // "all" is our own pseudo-genre — localize it (real genres are TTA data).
    const genreLabel = (g) => (g === "all" ? game.i18n.localize("TAS.Cat.all") : g);
    context.ssGenres = ["all", ...cat.genres].map((g) => ({
      key: g,
      label: genreLabel(g),
      active: g === this.#ssGenre
    }));
    // Genre filters in the context (re-render); free-text search filters the
    // rendered cards live in the DOM (#applySsSearch), so they stay in the DOM.
    const tracks =
      this.#ssGenre === "all"
        ? cat.tracks
        : cat.tracks.filter((t) => t.genres.includes(this.#ssGenre));
    context.soundscapes = tracks.map((t) => ({
      ...t,
      tip: t.flavor || t.title,
      search: `${t.title} ${t.flavor ?? ""}`,
      active: TAS.engine.isActive(SOUNDSCAPE_PAD, `ss_${t.num}`)
    }));
    context.ssLoop = this.#ssLoop;
    context.ssFade = this.#ssFade;
    context.ssSearch = this.#ssSearch;
    context.ssFiltersOpen = this.#ssFiltersOpen;
    context.ssActiveGenre = genreLabel(this.#ssGenre);
    context.ssCount = tracks.length;
    context.ssTotal = cat.tracks.length;
    // Hint to download audio when the visible set has undownloaded tracks.
    context.ssNeedsDownload =
      TAS.preferLocal() && tracks.some((t) => t.downloaded === false);
    context.ssDownloadArg = this.#ssGenre === "all" ? "all" : this.#ssGenre;
  }

  async _preRender(context, options) {
    await super._preRender(context, options);
    const grid = this.element?.querySelector(".tas-results, .tas-grid, .tas-pad-grid");
    this.#scroll = grid ? grid.scrollTop : 0;
    // A new search query (or clearing it) starts the list at the top.
    if (this.#resetScroll) this.#scroll = 0;
    this.#resetScroll = false;
  }

  _onRender(context, options) {
    super._onRender(context, options);
    // Restore scroll so clicking a tile doesn't jump the list to the top.
    const grid = this.element.querySelector(".tas-results, .tas-grid, .tas-pad-grid");
    if (grid && this.#scroll) grid.scrollTop = this.#scroll;
    // Volume sliders aren't action-based; wire them here.
    for (const slider of this.element.querySelectorAll("input.tas-vol")) {
      slider.addEventListener("input", this.#onVolume.bind(this));
      slider.addEventListener("pointerdown", this.#onSliderDown.bind(this));
    }
    // Hide images that fail to load (e.g. not downloaded yet) so we don't show
    // broken-image placeholders.
    for (const img of this.element.querySelectorAll("img.tas-icon, img.tas-cover, img.tas-pad-header")) {
      img.addEventListener("error", () => img.classList.add("tas-hidden"));
    }
    // Repeat-interval dropdowns: set current value (TTA default unless changed)
    // + wire change handler.
    for (const sel of this.element.querySelectorAll("select.tas-repeat")) {
      sel.value = String(sel.dataset.current ?? 0);
      sel.addEventListener("change", this.#onRepeat.bind(this));
    }
    // Soundscape search — filter cards live, without a re-render (keeps focus).
    const search = this.element.querySelector("input.tas-search[name=ssSearch]");
    if (search) {
      // Focus was restored by name after a re-render; put the caret back at the end.
      if (document.activeElement === search) search.setSelectionRange(search.value.length, search.value.length);
      search.addEventListener("input", (ev) => {
        this.#ssSearch = ev.currentTarget.value;
        this.#applySsSearch();
      });
      this.#applySsSearch(); // re-apply after a (genre) re-render
    }
    this.#wireSearch();
    this.#wireDrag();

    // Decode this pad's audio up front so the first click on any tile is
    // instant (otherwise the first play stalls while the file is decoded).
    // Sound-pack groups can hold long music tracks: decode a sound on hover instead.
    if (context.pad?.pack) this.#wireHoverPreload(context.padId, context.pad);
    else if (context.pad && !this.#preloaded.has(context.padId)) {
      this.#preloaded.add(context.padId);
      this.#preloadPad(context.pad);
    }

    // Set progress bars to their CURRENT values immediately (no animation), so a
    // re-render doesn't make them sweep up from zero, then keep animating.
    this.#tickProgress(true);
    this.#startProgress();
  }

  #preloadPad(pad) {
    const preferLocal = TAS.preferLocal();
    for (const layer of pad.layers ?? []) {
      try {
        const src = TAS.engine.resolveSrc(layer, { preferLocal });
        // Creating + loading caches the decoded buffer Foundry reuses on play.
        game.audio.create({ src, singleton: true }).load().catch(() => {});
      } catch {}
    }
  }

  /** Decode one sound when its tile is first hovered (board of a sound-pack group). */
  #wireHoverPreload(padId, pad) {
    const layers = new Map((pad.layers ?? []).map((l) => [l.id, l]));
    for (const tile of this.element.querySelectorAll(".tas-tile[data-layer-id]")) {
      const key = this.#lk(padId, tile.dataset.layerId);
      if (this.#preloaded.has(key)) continue;
      tile.addEventListener("pointerenter", () => {
        const layer = layers.get(tile.dataset.layerId);
        if (!layer || this.#preloaded.has(key)) return;
        this.#preloaded.add(key);
        try {
          game.audio.create({ src: TAS.engine.resolveSrc(layer, { preferLocal: TAS.preferLocal() }), singleton: true }).load().catch(() => {});
        } catch {}
      }, { once: true });
    }
  }

  /** Search box of the All, SoundPads and pack tabs: debounced re-render; the results replace the list. */
  #wireSearch() {
    const input = this.element.querySelector("input.tas-search[name=search]");
    if (!input) return;
    // Keys typed while the previous render was in flight: keep them and catch up.
    if (input.value !== this.#query) {
      input.value = this.#query;
      if (this.#query !== this.#renderedQuery) this.#queueSearch();
    }
    if (document.activeElement === input) input.setSelectionRange(input.value.length, input.value.length);
    input.addEventListener("focus", () => this.#warmSearch(), { once: true });
    input.addEventListener("input", (ev) => {
      this.#query = ev.currentTarget.value;
      this.#queueSearch();
    });
    input.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") return;
      // Esc clears the query; on an empty box it just leaves the field.
      ev.preventDefault();
      ev.stopPropagation();
      if (!input.value) return input.blur();
      input.value = this.#query = "";
      this.#queueSearch(0);
    });
    // Search results come from many pads: decode a sound when it is hovered, so
    // the first click on it is instant (boards preload their whole pad instead).
    for (const tile of this.element.querySelectorAll(".tas-tile[data-pad-id]")) {
      tile.addEventListener("pointerenter", () => {
        const key = this.#lk(tile.dataset.padId, tile.dataset.layerId);
        const layer = this.#searchLayers.get(key);
        if (!layer || this.#preloaded.has(key)) return;
        this.#preloaded.add(key);
        try {
          const src = TAS.engine.resolveSrc(layer, { preferLocal: TAS.preferLocal() });
          game.audio.create({ src, singleton: true }).load().catch(() => {});
        } catch {}
      }, { once: true });
    }
  }

  /**
   * Drag out (drag.mjs): a tile or a soundscape card as one PlaylistSound (onto a
   * playlist or the map), a group card (SoundPad, pack playlist or folder) as the
   * whole group (onto the Playlists sidebar). Only sounds with local files drag.
   * A tile carries what it shows: its volume and loop mode.
   */
  #wireDrag() {
    for (const tile of this.element.querySelectorAll(".tas-tile[data-layer-id]")) {
      const padId = this.#padOf(tile);
      const layer = this.#layerOf(padId, tile.dataset.layerId);
      if (!layer || !localPathOf(layer) || !TAS.hasLocal(padId)) continue;
      tile.draggable = true;
      // Holding the volume slider or the repeat dropdown must not drag the tile.
      for (const ctl of tile.querySelectorAll("input, select")) {
        ctl.addEventListener("pointerdown", () => {
          tile.draggable = false;
          window.addEventListener("pointerup", () => { tile.draggable = true; }, { once: true });
        });
      }
      tile.addEventListener("dragstart", (ev) => {
        const gain = foundry.audio.AudioHelper.inputToVolume(this.#tileVolume(padId, layer));
        setDragData(ev, soundDragData(layer, { gain, loop: this.#isLooped(padId, layer) }));
      });
    }
    for (const card of this.element.querySelectorAll(".tas-pad-card[data-action=openPad][data-pad-id]")) {
      const padId = card.dataset.padId;
      if (!TAS.hasLocal(padId)) continue;
      card.draggable = true;
      card.addEventListener("dragstart", (ev) => {
        setDragData(ev, groupDragData(padId, card.querySelector(".tas-pad-name")?.textContent.trim()));
      });
    }
    for (const card of this.element.querySelectorAll(".tas-pad-card[data-action=playSoundscape][data-num]")) {
      const track = TAS.soundscapes?.tracks.find((t) => t.num === Number(card.dataset.num));
      const data = track && track.downloaded !== false ? soundDragData(TAS.soundscapeLayer(track)) : null;
      if (!data) continue;
      card.draggable = true;
      card.addEventListener("dragstart", (ev) => setDragData(ev, data));
    }
  }

  #queueSearch(delay = SoundPadApp.SEARCH_DEBOUNCE) {
    window.clearTimeout(this.#searchTimer);
    this.#searchTimer = window.setTimeout(() => {
      this.#searchTimer = null;
      if (this.#query === this.#renderedQuery || !this.rendered) return;
      this.#resetScroll = true;
      this.render();
    }, delay);
  }

  #applySsSearch() {
    const q = this.#ssSearch.trim().toLowerCase();
    for (const card of this.element.querySelectorAll(".tas-ss-card")) {
      const hay = (card.dataset.search || "").toLowerCase();
      card.style.display = !q || hay.includes(q) ? "" : "none";
    }
  }

  _onClose(options) {
    super._onClose(options);
    this.#stopProgress();
  }

  #startProgress() {
    if (this.#progressTimer) return;
    this.#progressTimer = window.setInterval(() => this.#tickProgress(), 100);
  }
  #stopProgress() {
    if (this.#progressTimer) window.clearInterval(this.#progressTimer);
    this.#progressTimer = null;
    this.#litProgress.clear();
    this.#litWait.clear();
  }

  #barFor(padId, layerId, sel) {
    if (padId === SOUNDSCAPE_PAD) {
      const num = layerId.replace("ss_", "");
      return this.element.querySelector(`.tas-ss-card[data-num="${num}"] ${sel}`);
    }
    // Search results carry their pad id; a board's own tiles do not.
    const hit = this.element.querySelector(`.tas-tile[data-pad-id="${padId}"][data-layer-id="${layerId}"] ${sel}`);
    if (hit) return hit;
    if (padId === this.padId) {
      return this.element.querySelector(`.tas-tile:not([data-pad-id])[data-layer-id="${layerId}"] ${sel}`);
    }
    return null;
  }

  #updateBars(entries, sel, lit, snap) {
    const seen = new Set();
    for (const p of entries) {
      const bar = this.#barFor(p.padId, p.layerId, sel);
      if (!bar) continue;
      // `snap`: jump straight to the value (no transition) — used right after a
      // re-render so bars don't animate up from 0 (the "catch-up" flicker).
      if (snap) {
        bar.style.transition = "none";
        bar.style.width = `${Math.round(p.progress * 100)}%`;
        void bar.offsetWidth; // force reflow, then restore the transition
        bar.style.transition = "";
      } else {
        bar.style.width = `${Math.round(p.progress * 100)}%`;
      }
      seen.add(bar);
      lit.add(bar);
    }
    for (const bar of lit) {
      if (!seen.has(bar)) {
        bar.style.width = "0%";
        lit.delete(bar);
      }
    }
  }

  #tickProgress(snap) {
    if (!this.element?.isConnected) return this.#stopProgress();
    // Bottom edge: playback position. Top edge: countdown to the next repeat.
    this.#updateBars(TAS.engine.getPlaybacks(), ".tas-progress", this.#litProgress, snap);
    this.#updateBars(TAS.engine.getRepeats(), ".tas-progress-top", this.#litWait, snap);
  }

  /** Convert a raw gain to Foundry's perceptual slider "input" value. */
  #toInput(gain) {
    return foundry.audio.AudioHelper.volumeToInput(gain);
  }

  /** Per-pad key for #volumes/#loops — pads reuse the same layer ids (bg_1, bg_2…). */
  #lk(padId, layerId) {
    return `${padId}::${layerId}`;
  }

  /** The pad a tile belongs to: search results name it, a board's tiles are this.padId. */
  #padOf(el) {
    return el.closest(".tas-tile")?.dataset.padId || this.padId;
  }

  /** Raw gain for manual sounds (one-shots/repeats), from the slider or default. */
  #gainFor(padId, layerId, fallbackGain) {
    const input = this.#volumes.get(this.#lk(padId, layerId));
    return input != null ? foundry.audio.AudioHelper.inputToVolume(input) : (fallbackGain ?? 0.7);
  }

  #repeatLabel(sec) {
    if (!sec) return game.i18n.localize("TAS.Repeat.None");
    if (sec < 60) return game.i18n.format("TAS.Repeat.Sec", { n: sec });
    return game.i18n.format("TAS.Repeat.Min", { n: sec / 60 });
  }

  /** Everything currently sounding across the whole module, for the right drawer. */
  #buildNowPlaying() {
    const state = TAS.engine.getState();
    const sourceName = (padId) =>
      padId === SOUNDSCAPE_PAD
        ? game.i18n.localize("TAS.Tab.Soundscapes")
        : TAS.index.find((p) => p.id === padId)?.name ?? TAS.padCache.get(padId)?.name ?? padId;
    const items = [];
    for (const e of state.layers ?? []) {
      items.push({
        key: e.key,
        padId: e.padId,
        layerId: e.layerId,
        label: e.label,
        source: sourceName(e.padId),
        soundscape: e.padId === SOUNDSCAPE_PAD,
        looping: e.loop !== false,
        canLoop: !e.oneshot, // transient one-shots get no loop toggle
        kind: e.oneshot ? "oneshot" : "loop"
      });
    }
    for (const r of state.repeats ?? []) {
      items.push({
        key: r.key,
        padId: r.padId,
        layerId: r.layerId,
        label: r.label,
        source: sourceName(r.padId),
        badge: this.#repeatLabel(r.interval),
        kind: "repeat"
      });
    }
    return items;
  }

  // --- actions --------------------------------------------------------------

  static #onBrowse() {
    this.#view = "pads";
    this.render();
  }

  static #onSwitchTab(event, target) {
    // Every tab keeps its own query (#queries).
    this.#browseTab = target.dataset.tab;
    this.render();
  }

  static #onSsFilter(event, target) {
    this.#ssGenre = target.dataset.genre;
    this.#ssFiltersOpen = false;
    this.render();
  }

  static #onToggleSsFilters() {
    this.#ssFiltersOpen = !this.#ssFiltersOpen;
    this.render();
  }

  static #onToggleNowPlaying() {
    this.#nowPlayingOpen = !this.#nowPlayingOpen;
    this.render();
  }

  static async #onStopItem(event, target) {
    const { key, padId, layerId } = target.dataset;
    await TAS.engine.stopByKey(key); // exact doc (loop or one-shot); no-op for repeaters
    TAS.engine.clearRepeat(padId, layerId);
    this.#repeats.delete(layerId);
    if (TAS.canBroadcast()) emit({ action: "clearRepeat", padId, layerId });
    this.render();
  }

  static async #onLoopItem(event, target) {
    const { padId, layerId } = target.dataset;
    const loop = !TAS.engine.isLooping(padId, layerId);
    await TAS.engine.setItemLoop(padId, layerId, loop); // syncs via document
    this.render();
  }

  static async #onGoToItem(event, target) {
    const { padId } = target.dataset;
    if (padId === SOUNDSCAPE_PAD) {
      this.#view = "pads";
      this.#browseTab = "soundscapes";
    } else {
      this.#padId = padId;
      this.#view = "pad";
      this.#filter = "all";
    }
    this.render();
  }

  static #onSsLoop() {
    this.#ssLoop = !this.#ssLoop;
    this.render();
  }

  static #onSsFade() {
    this.#ssFade = !this.#ssFade;
    this.render();
  }

  static async #onPlaySoundscape(event, target) {
    await TAS.engine.ensureAudioReady(); // unlock the audio context (in-gesture)
    const num = Number(target.dataset.num);
    const track = TAS.soundscapes?.tracks.find((t) => t.num === num);
    if (!track) return;
    const layer = TAS.soundscapeLayer(track);
    const preferLocal = TAS.preferLocal();
    await TAS.engine.toggleLoop(SOUNDSCAPE_PAD, layer, {
      preferLocal, loop: this.#ssLoop, fade: this.#ssFade // engine defaults volume from gain
    });
    this.render();
  }

  static async #onOpenPad(event, target) {
    this.#padId = target.dataset.padId;
    this.#view = "pad";
    this.#filter = "all";
    await game.settings.set(MODULE_ID, "lastPad", this.#padId);
    this.render();
  }

  static #onFilter(event, target) {
    this.#filter = target.dataset.cat;
    this.render();
  }

  static async #onTile(event, target) {
    await TAS.engine.ensureAudioReady(); // unlock the audio context (in-gesture)
    const layerId = target.dataset.layerId;
    const padId = this.#padOf(target);
    const pad = await TAS.getPad(padId);
    const layer = pad.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const preferLocal = TAS.preferLocal();
    // A playing layer is a live document: a click stops it (toggleLoop).
    const looped = TAS.engine.isActive(padId, layerId) || this.#isLooped(padId, layer);

    // Loop mode → toggle a continuous loop; otherwise fire a single one-shot.
    // One-shots use a manual Sound (no document) so they play INSTANTLY — the
    // PlaylistSound round-trip per click was too slow for SFX. Mirrored to
    // players over the socket.
    if (!looped) {
      const volume = this.#gainFor(padId, layerId, layer.gain);
      await TAS.engine.playOneShot(padId, layer, { volume, preferLocal });
      if (TAS.canBroadcast()) emit({ action: "oneshot", padId, layerId, layer, volume });
      target.classList.add("tas-flash");
      window.setTimeout(() => target.classList.remove("tas-flash"), 350);
      return;
    }

    // Looping layers are PlaylistSound documents — Foundry syncs them to every
    // client natively (volume passed in input space; engine defaults from gain).
    await TAS.engine.toggleLoop(padId, layer, {
      volume: this.#volumes.get(this.#lk(padId, layerId)), preferLocal, loop: true
    });
    this.render();
  }

  static async #onLoopToggle(event, target) {
    const layerId = target.dataset.layerId;
    const padId = this.#padOf(target);
    const pad = await TAS.getPad(padId);
    const layer = pad.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const looped = !this.#isLooped(padId, layer);
    this.#loops.set(this.#lk(padId, layerId), looped);

    // Loop takes precedence over auto-repeat: drop a running repeater, or it
    // keeps firing invisibly (its dropdown is disabled while looped).
    if (looped && TAS.engine.isRepeating(padId, layerId)) {
      TAS.engine.clearRepeat(padId, layerId);
      this.#repeats.delete(layerId);
      if (TAS.canBroadcast()) emit({ action: "clearRepeat", padId, layerId });
    }

    // Turning loop off while it's looping stops it (TTA: "...unless you uncheck").
    if (!looped && TAS.engine.isActive(padId, layerId)) {
      await TAS.engine.stopLayer(padId, layerId);
    }
    this.render();
  }

  static async #onStopAll() {
    await TAS.engine.stopAll(); // loops stop via native sync
    if (TAS.canBroadcast()) emit({ action: "stopManual" });
    this.render();
  }

  static async #onToggleBroadcast() {
    await game.settings.set(MODULE_ID, "broadcast", !getSetting("broadcast"));
    this.render();
  }

  #onVolume(event) {
    const slider = event.currentTarget;
    const layerId = slider.dataset.layerId;
    const padId = this.#padOf(slider);
    const volume = Number(slider.value) / 100;
    this.#volumes.set(this.#lk(padId, layerId), volume);
    const pctEl = slider.closest(".tas-tile")?.querySelector(".tas-pct");
    if (pctEl) pctEl.textContent = `${Math.round(volume * 100)}%`;
    if (TAS.engine.isActive(padId, layerId)) {
      TAS.engine.setVolume(padId, layerId, volume); // syncs via document
    }
  }

  async #onRepeat(event) {
    const sel = event.currentTarget;
    const layerId = sel.dataset.layerId;
    const padId = this.#padOf(sel);
    const interval = Number(sel.value);
    const pad = await TAS.getPad(padId);
    const layer = pad.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const volume = this.#gainFor(padId, layerId, layer.gain); // repeater fires manual one-shots (raw gain)
    const preferLocal = TAS.preferLocal();

    if (interval > 0) this.#repeats.set(layerId, interval);
    else this.#repeats.delete(layerId);

    TAS.engine.setRepeat(padId, layer, interval, { volume, preferLocal });
    if (TAS.canBroadcast()) {
      if (interval > 0) emit({ action: "repeat", padId, layerId, layer, interval, volume });
      else emit({ action: "clearRepeat", padId, layerId });
    }
    // Reflect the on/off state visually.
    sel.closest(".tas-tile")?.classList.toggle("repeating", interval > 0);
  }
}
