/*
 * Stashboard: a dashboard for Stash's front page. A grid of modules from
 * the library (up next, your performers, the day's tag, …), from the Stash
 * Curator plugin when it's installed, and from the stash-boxes set up in
 * Stash (trending on StashDB, new from your favourites, …).
 *
 * The logic lives in stashboard-core.js (window.StashboardCore); this file
 * does the talking (Stash GraphQL, stash-boxes, Curator) and the React UI.
 * It replaces the FrontPage component and keeps Stash's own front page
 * rows below the dashboard unless they're switched off. Whatever goes
 * wrong in here, the front page falls back to Stash's own.
 */
(function () {
  "use strict";

  if (window.__stashboardLoaded) return;
  window.__stashboardLoaded = true;

  const Api = window.PluginApi;
  const Core = window.StashboardCore;
  if (!Api || !Core) {
    console.error("[Stashboard] PluginApi or stashboard-core.js is missing; not loading.");
    return;
  }

  const React = Api.React;
  const h = React.createElement;
  const { useState, useEffect, useLayoutEffect, useRef, useCallback, useContext } = React;
  const { Link, useHistory, useLocation } = Api.libraries.ReactRouterDOM;
  const { Button, Modal, Form } = Api.libraries.Bootstrap;

  const LOG = "[Stashboard]";

  // The few line icons of the dashboard's own controls (24px grid, drawn
  // with the text colour), so they look the same on every system instead of
  // whatever emoji font it has.
  const ICONS = {
    home: "M3 10.5 12 3l9 7.5M5 9v11h5v-6h4v6h5V9",
    compass: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM15.5 8.5l-2 5-5 2 2-5z",
    shuffle: "M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5",
    refresh: "M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M3 21v-5h5",
    sliders: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6",
    arrow: "M5 12h14M13 6l6 6-6 6"
  };

  function Icon({ name }) {
    return h("svg", {
      className: "stashboard-icon", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
      strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, focusable: "false"
    }, h("path", { d: ICONS[name] }));
  }

  /* ------------------------------------------------------------------ *
   * Talking to Stash, stash-boxes and Curator                          *
   * ------------------------------------------------------------------ */

  // Respects a reverse-proxy prefix: Stash sets <base href> to it.
  function graphqlUrl() {
    return new URL("graphql", document.baseURI).href;
  }

  async function stashQuery(query, variables) {
    const res = await fetch(graphqlUrl(), {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) throw new Error(`Stash: HTTP ${res.status}`);
    if (json.errors && json.errors.length) throw new Error(json.errors[0].message);
    return json.data;
  }

  // Just what the modules show of a scene.
  const SCENES_QUERY = `query StashboardScenes($filter: FindFilterType, $scene_filter: SceneFilterType, $ids: [ID!]) {
  findScenes(filter: $filter, scene_filter: $scene_filter, ids: $ids) {
    count
    scenes {
      id title date details rating100 resume_time play_count last_played_at created_at
      paths { screenshot preview }
      files { duration basename }
      studio { id name }
      performers { id name }
      tags { id name }
    }
  }
}`;

  async function findScenes(variables) {
    return (await stashQuery(SCENES_QUERY, variables)).findScenes;
  }

  class CodedError extends Error {
    constructor(code, message) {
      super(message || code);
      this.code = code;
    }
  }

  async function boxQuery(box, query, variables) {
    if (!box.apiKey) throw new CodedError("noKey");
    const res = await fetch(box.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", ApiKey: box.apiKey },
      body: JSON.stringify({ query, variables })
    });
    if (res.status === 401 || res.status === 403) throw new CodedError("noKey");
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) throw new Error(`${box.name}: HTTP ${res.status}`);
    if (json.errors && json.errors.length) {
      // A request without a key gets 200 and this error; a wrong key gets 401.
      if (/not authori[sz]ed/i.test(json.errors[0].message)) throw new CodedError("noKey");
      throw new Error(`${box.name}: ${json.errors[0].message}`);
    }
    return json.data;
  }

  // Curator's backend is Stashboard's own (curator/). The end-to-end test
  // points this at a stand-in with known answers.
  const CURATOR_BACKEND = window.__stashboardCuratorBackend || Core.PLUGIN_ID;

  async function curatorOperation(args) {
    const data = await stashQuery(
      `mutation StashboardCurator($args: Map!) { runPluginOperation(plugin_id: "${CURATOR_BACKEND}", args: $args) }`,
      { args }
    );
    return data.runPluginOperation;
  }

  const ENV_QUERY = `query StashboardEnvironment {
  configuration {
    general { stashBoxes { endpoint api_key name } }
    interface { language }
    plugins(include: ["${Core.PLUGIN_ID}", "${Core.OLD_CURATOR_ID}"])
  }
  plugins { id enabled }
}`;

  async function loadEnvironment() {
    const data = await stashQuery(ENV_QUERY);
    const plugins = data.configuration.plugins || {};
    let raw = plugins[Core.PLUGIN_ID] || {};
    const taken = Core.takeOverCuratorSettings(raw, plugins[Core.OLD_CURATOR_ID]);
    if (taken) {
      try {
        await saveSettings({}, taken);
        raw = taken;
      } catch (e) {
        console.warn(LOG, "Couldn't take over the old Curator's settings:", e);
      }
    }
    const settings = Core.readSettings(raw);
    const { boxes, unsupported } = Core.usableBoxes(data.configuration.general.stashBoxes);
    const env = {
      lang: Core.langOf(data.configuration.interface && data.configuration.interface.language),
      curator: true,
      oldCurator: Core.oldCuratorEnabled(data.plugins),
      boxes,
      unsupported,
      disableExternal: settings.disableExternal
    };
    return { env, settings, raw, layout: Core.resolveLayout(settings.layout, env) };
  }

  async function saveSettings(raw, changes) {
    await stashQuery(
      `mutation StashboardSave($input: Map!) { configurePlugin(plugin_id: "${Core.PLUGIN_ID}", input: $input) }`,
      { input: { ...raw, ...changes } }
    );
  }

  function storage() {
    try {
      return window.localStorage;
    } catch (e) {
      return null;
    }
  }

  function sessionNumber(key) {
    try {
      return parseInt(window.sessionStorage.getItem(key), 10) || 0;
    } catch (e) {
      return 0;
    }
  }

  function setSessionNumber(key, value) {
    try {
      window.sessionStorage.setItem(key, String(value));
    } catch (e) { /* not kept across navigation then */ }
  }

  /* ------------------------------------------------------------------ *
   * Row data                                                            *
   * ------------------------------------------------------------------ */

  function dig(obj, path) {
    return path.reduce((o, k) => (o == null ? o : o[k]), obj);
  }

  async function loadLocalRow(row, ctx) {
    let picked = null;
    const fixed = ctx.filter && (row.kind === "tag_of_the_day" ? ctx.filter.tag : row.kind === "studio_spotlight" ? ctx.filter.studio : null);
    const pick = fixed ? null : Core.pickQuery(row.kind, ctx.seed);
    if (fixed) picked = fixed;
    if (pick) {
      picked = (dig(await stashQuery(pick.query, pick.variables), pick.path) || [])[0] || null;
      if (!picked) return { scenes: [], picked };
    }
    const continuing = row.kind === "continue" && ctx.watchedPercent > 0;
    const count = continuing ? ctx.count * Core.CONTINUE_OVERFETCH : ctx.count;
    const query = Core.localRowQuery(row.kind, { count, seed: ctx.seed, now: ctx.now, pickedId: picked && picked.id });
    if (!query) return { scenes: [], picked };
    const variables = fixed ? query : Core.narrowQuery(query, ctx.filter);
    const result = await findScenes(variables);
    if (!continuing) return { scenes: result.scenes, picked, count: result.count };
    const done = result.scenes.filter((s) => Core.pastWatched(s, ctx.watchedPercent));
    done.forEach(markWatched);
    return { scenes: result.scenes.filter((s) => !done.includes(s)).slice(0, ctx.count), picked };
  }

  // Watched far enough: forget where playback stopped, and record a play
  // unless Stash already counted one.
  function markWatched(scene) {
    const query = scene.play_count > 0 ? RESET_RESUME_MUTATION : WATCHED_MUTATION;
    stashQuery(query, { id: scene.id })
      .catch((e) => console.warn(LOG, "Couldn't mark the scene as watched:", e));
  }

  async function loadCuratorRow(lane, ctx) {
    const output = await curatorOperation({ operation: "get_slate", lane, count: ctx.count, page: 1, draw_seed: `stashboard-${ctx.seed}`, ...Core.slateFilterArgs(ctx.filter) });
    const ids = Core.curatorSceneIds(output);
    if (!ids.length) return { scenes: [] };
    const result = await findScenes({ filter: { per_page: ids.length }, ids: ids.map(String) });
    return { scenes: Core.orderByIds(result.scenes, ids) };
  }

  const FOLLOWED_QUERY = `query StashboardFollowed($filter: FindFilterType, $f: PerformerFilterType) {
  findPerformers(filter: $filter, performer_filter: $f) { performers { id favorite custom_fields stash_ids { endpoint stash_id } } }
}`;

  // Favourites, performers on the radar, and the most collected — in that
  // order of priority (see followedPerformerIds).
  async function followedPerformers(box) {
    const linked = { stash_id_endpoint: { endpoint: box.endpoint, modifier: "NOT_NULL" } };
    const filter = { per_page: Core.BOX_PERFORMERS_MAX, sort: "scenes_count", direction: "DESC" };
    const lists = await Promise.all([
      stashQuery(FOLLOWED_QUERY, { filter, f: { ...linked, filter_favorites: true } }),
      stashQuery(FOLLOWED_QUERY, { filter, f: { ...linked, custom_fields: [{ field: Core.RADAR_FIELD, modifier: "NOT_NULL" }] } }),
      stashQuery(FOLLOWED_QUERY, { filter, f: linked })
    ]);
    return Core.followedPerformerIds(lists.flatMap((l) => l.findPerformers.performers), box.endpoint);
  }

  const OWNED_QUERY = `query StashboardOwned($f: SceneFilterType) {
  findScenes(scene_filter: $f, filter: { per_page: -1 }) { scenes { id stash_ids { endpoint stash_id } } }
}`;

  // Needs Stash 0.31+ (stash_ids_endpoint takes a list); older versions
  // just don't get the ✓.
  async function ownedScenes(box, ids) {
    if (!ids.length) return {};
    try {
      const data = await stashQuery(OWNED_QUERY, { f: { stash_ids_endpoint: { endpoint: box.endpoint, stash_ids: ids, modifier: "EQUALS" } } });
      return Core.ownedMap(data.findScenes.scenes, box.endpoint);
    } catch (e) {
      console.warn(LOG, "Couldn't check which scenes are already in the library:", e.message);
      return {};
    }
  }

  async function loadBoxRow(row, box, ctx) {
    // Ask for more when owned scenes get hidden, so the row stays full.
    // Not keyed by the mix: these rows aren't random, so New mix doesn't
    // need to ask the stash-box again.
    const want = ctx.hideOwned ? ctx.count * 2 : ctx.count;
    const narrowed = {};
    if (ctx.filter) {
      for (const [kind, key] of [["performer", "performerIds"], ["studio", "studioIds"]]) {
        if (!ctx.filter[kind]) continue;
        const id = Core.stashIdFor(ctx.filter[kind], box);
        if (!id) return { cards: [] };
        narrowed[key] = [id];
      }
    }
    const key = `${box.host}:${row.kind}:${want}:${ctx.day}${ctx.filter ? `:${JSON.stringify(narrowed)}` : ""}`;
    let cards = Core.cacheGet(storage(), key, ctx.cacheHours * 3600000, ctx.now);
    if (!cards) {
      let performerIds = narrowed.performerIds;
      if (row.kind === "performers") {
        performerIds = await followedPerformers(box);
        if (!performerIds.length) return { cards: [] };
      }
      const input = Core.boxRowInput(row.kind, { count: want, now: ctx.now, performerIds, studioIds: narrowed.studioIds });
      const data = await boxQuery(box, Core.BOX_SCENES_QUERY, { input });
      cards = ((data.queryScenes && data.queryScenes.scenes) || []).map((s) => Core.normalizeBoxScene(s, box));
      Core.cacheSet(storage(), key, cards, ctx.now);
    }
    const owned = await ownedScenes(box, cards.map((c) => c.id));
    return { cards: Core.applyOwnership(cards, owned, ctx.hideOwned).slice(0, ctx.count) };
  }

  // A few picks, for ↻ Another pick.
  async function loadSpotlight(env, ctx) {
    const count = ctx.count;
    if (env.curator) {
      try {
        const { scenes } = await loadCuratorRow("best_bets", { ...ctx, count });
        if (scenes.length) return { scenes, reason: "spotlight.curator" };
      } catch (e) {
        console.warn(LOG, "Curator spotlight unavailable:", e.message);
      }
    }
    for (const [kind, reason] of [["top_rated", "spotlight.local"], ["random", "spotlight.random"]]) {
      const result = await findScenes(Core.localRowQuery(kind, { count, seed: ctx.seed, now: ctx.now }));
      if (result.scenes.length) return { scenes: result.scenes, reason };
    }
    return { scenes: [] };
  }

  // `count` scenes: all but one at most to continue, filled up with what's
  // new in the library.
  async function loadUpNext(ctx) {
    const count = ctx.count;
    const [started, recent] = await Promise.all([
      loadLocalRow({ kind: "continue" }, { ...ctx, count: Math.max(1, count - 1) }),
      findScenes(Core.localRowQuery("recently_added", { count, seed: ctx.seed, now: ctx.now }))
    ]);
    const ids = new Set(started.scenes.map((s) => s.id));
    const fresh = recent.scenes.filter((s) => !ids.has(s.id)).slice(0, Math.max(count - started.scenes.length, count > 1 ? 1 : 0));
    return { scenes: started.scenes, fresh };
  }

  // The day's tags (the first is the tag of the day) and scenes of the one
  // chosen; a module narrowed to a tag has just that one.
  async function loadTagTile(ctx, chosenId) {
    const fixed = ctx.filter && ctx.filter.tag;
    let tags = fixed ? [fixed] : [];
    if (!fixed) {
      const pick = Core.pickQuery("tag_of_the_day", ctx.seed, Core.TAG_CHIPS);
      tags = dig(await stashQuery(pick.query, pick.variables), pick.path) || [];
    }
    const picked = tags.find((t) => t.id === chosenId) || tags[0] || null;
    if (!picked) return { tags, picked, scenes: [], count: 0 };
    const result = await findScenes(Core.localRowQuery("tag_of_the_day", { count: ctx.count, seed: ctx.seed, now: ctx.now, pickedId: picked.id }));
    return { tags, picked, scenes: result.scenes, count: result.count };
  }

  const STUDIO_QUERY = "query StashboardStudio($id: ID!) { findStudio(id: $id) { id name image_path scene_count } }";

  async function loadStudioTile(ctx) {
    const fixed = ctx.filter && ctx.filter.studio;
    let picked;
    if (fixed) {
      picked = (await stashQuery(STUDIO_QUERY, { id: fixed.id })).findStudio;
    } else {
      const pick = Core.pickQuery("studio_spotlight", ctx.seed);
      picked = (dig(await stashQuery(pick.query, pick.variables), pick.path) || [])[0] || null;
    }
    if (!picked) return { picked, scenes: [] };
    const query = Core.localRowQuery("studio_spotlight", { count: ctx.count, seed: ctx.seed, now: ctx.now, pickedId: picked.id });
    const [result, unwatched] = await Promise.all([
      findScenes(query),
      findScenes({ filter: { per_page: 1 }, scene_filter: { ...query.scene_filter, play_count: { value: 0, modifier: "EQUALS" } } })
    ]);
    return { picked, scenes: result.scenes, unwatched: unwatched.count };
  }

  const BUBBLES_QUERY = `query StashboardBubbles($favourites: PerformerFilterType, $radar: PerformerFilterType, $filter: FindFilterType) {
  favourites: findPerformers(performer_filter: $favourites, filter: $filter) { performers { id name image_path custom_fields stash_ids { endpoint stash_id } } }
  radar: findPerformers(performer_filter: $radar, filter: $filter) { performers { id name image_path custom_fields stash_ids { endpoint stash_id } } }
}`;

  // A performer's scenes you haven't watched, newest first.
  // A performer opened in Your performers: their newest unwatched scenes.
  const PANEL_SCENES = 3;

  function loadUnwatchedOf(performerId) {
    return findScenes({
      filter: { per_page: PANEL_SCENES, sort: "created_at", direction: "DESC" },
      scene_filter: { performers: { value: [performerId], modifier: "INCLUDES" }, play_count: { value: 0, modifier: "EQUALS" } }
    });
  }

  async function loadBubbles(count) {
    const data = await stashQuery(BUBBLES_QUERY, {
      favourites: { filter_favorites: true },
      radar: { custom_fields: [{ field: Core.RADAR_FIELD, modifier: "NOT_NULL" }] },
      filter: { per_page: count, sort: "scenes_count", direction: "DESC" }
    });
    // Without counts the order is the one asked in, which the counts' aliases
    // (p0, p1, …) then follow.
    const people = Core.bubbleOrder(data.favourites.performers, data.radar.performers, null, count);
    if (!people.length) return { people };
    const counts = await stashQuery(Core.unwatchedCountsQuery(people.map((p) => p.id)));
    return { people: Core.bubbleOrder(data.favourites.performers, data.radar.performers, counts, count) };
  }

  /* ------------------------------------------------------------------ *
   * Radar                                                               *
   * ------------------------------------------------------------------ */

  // Through Stash's own client and PerformerUpdate document: the answer
  // lands in Stash's cache, so the performer's cards, heart and page update
  // by themselves.
  async function updatePerformer(input) {
    const client = Api.utils.StashService.getClient();
    const res = await client.mutate({ mutation: Api.GQL.PerformerUpdateDocument, variables: { input } });
    return res.data.performerUpdate;
  }

  function setRadar(performerId, on) {
    return updatePerformer({
      id: performerId,
      custom_fields: on ? { partial: { [Core.RADAR_FIELD]: Core.localIsoDate(new Date()) } } : { remove: [Core.RADAR_FIELD] }
    });
  }

  function makeFavourite(performerId) {
    return updatePerformer({ id: performerId, favorite: true, custom_fields: { remove: [Core.RADAR_FIELD] } });
  }

  const RADAR_QUERY = `query StashboardRadar($f: PerformerFilterType) {
  findPerformers(performer_filter: $f, filter: { per_page: -1 }) {
    performers { id name image_path scene_count favorite custom_fields stash_ids { endpoint stash_id } }
  }
}`;

  async function radarPerformers() {
    const data = await stashQuery(RADAR_QUERY, { f: { custom_fields: [{ field: Core.RADAR_FIELD, modifier: "NOT_NULL" }] } });
    return data.findPerformers.performers;
  }

  const PLAYED_SINCE_QUERY = `query StashboardPlayedSince($f: SceneFilterType) {
  findScenes(scene_filter: $f, filter: { per_page: 1 }) { count }
}`;

  // Curator's Performer Hunt fetches the whole catalogue from StashDB and
  // can take a while; past this, the row uses StashDB's popularity instead.
  const HUNT_TIMEOUT_MS = 45000;

  function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${ms / 1000}s`)), ms); })
    ]).finally(() => clearTimeout(timer));
  }

  async function radarBoxCards(linked, env, ctx) {
    const { box, stashId } = linked;
    const want = ctx.count * 2;
    const byCurator = env.curator && box.host === "stashdb.org";
    const key = `radar:${box.host}:${stashId}:${want}:${ctx.day}:${byCurator ? "curator" : "popular"}`;
    let cards = Core.cacheGet(storage(), key, ctx.cacheHours * 3600000, ctx.now);
    if (!cards) {
      if (byCurator) {
        try {
          const output = await withTimeout(curatorOperation({ operation: "get_performer_hunt", performer_id: stashId }), HUNT_TIMEOUT_MS);
          cards = Core.curatorHuntCards(output, box).slice(0, want);
        } catch (e) {
          console.warn(LOG, "Curator's Performer Hunt unavailable, using StashDB's popularity:", e.message);
        }
      }
      if (!cards || !cards.length) {
        const data = await boxQuery(box, Core.BOX_SCENES_QUERY, { input: Core.radarBoxInput(stashId, { count: want, now: ctx.now }) });
        cards = ((data.queryScenes && data.queryScenes.scenes) || []).map((s) => Core.normalizeBoxScene(s, box));
      }
      Core.cacheSet(storage(), key, cards, ctx.now);
    }
    // Scenes already in the library show in the library part (if unwatched).
    const owned = await ownedScenes(box, cards.map((c) => c.id));
    return Core.applyOwnership(cards, owned, true).slice(0, ctx.count);
  }

  async function loadRadarRow(performer, env, ctx) {
    const since = Core.radarSince(performer);
    const [local, played] = await Promise.all([
      findScenes(Core.radarLocalQuery(performer.id, ctx)),
      stashQuery(PLAYED_SINCE_QUERY, { f: {
        performers: { value: [performer.id], modifier: "INCLUDES" },
        last_played_at: { value: since, modifier: "GREATER_THAN" }
      } })
    ]);
    const linked = env.disableExternal ? null : Core.radarBox(performer, env.boxes);
    let cards = [];
    let boxError = null;
    if (linked) {
      try {
        cards = await radarBoxCards(linked, env, ctx);
      } catch (e) {
        console.warn(LOG, "Radar row's stash-box part failed:", e);
        boxError = e;
      }
    }
    return { scenes: local.scenes, unwatched: local.count, cards, box: linked && linked.box, boxError, playedSince: played.findScenes.count };
  }

  /* ------------------------------------------------------------------ *
   * Discover: Curator's Find (Expand, Similar, Performer Hunt)          *
   * ------------------------------------------------------------------ */

  // Expand reads Curator's StashDB catalogue; the first answer of the day
  // can take a while.
  const EXPAND_TIMEOUT_MS = 120000;

  async function expandOutput(args) {
    const output = await withTimeout(curatorOperation({ operation: "get_expand", hide_dismissed: true, ...args }), EXPAND_TIMEOUT_MS);
    if (!Core.expandReady(output)) throw new CodedError("expandNotReady");
    return output;
  }

  // Curator leaves out what it matched in the library; this also catches
  // scenes linked to StashDB since.
  async function notOwned(box, cards) {
    const owned = await ownedScenes(box, cards.map((c) => c.id));
    return Core.applyOwnership(cards, owned, true);
  }

  // A page further down than the catalogue goes falls back to the first.
  async function pagedExpand(args) {
    const output = await expandOutput(args);
    if (args.page > 1 && !(output.items || []).length) return expandOutput({ ...args, page: 1 });
    return output;
  }

  async function loadExpandScenes(box, sort, page, count, filter) {
    const output = await pagedExpand({ entity_type: "scene", sort, page, count, ...Core.expandFilterArgs(filter) });
    return { cards: await notOwned(box, Core.expandCards(output, box)), total: output.total || 0 };
  }

  async function loadExpandPerformers(box, page, count) {
    const output = await pagedExpand({ entity_type: "performer", sort: "match", page, count });
    return { faces: Core.expandPerformers(output, box) };
  }

  // Whether Expand has its catalogue yet; Discover says so once, on top.
  async function expandStatus() {
    try {
      await expandOutput({ entity_type: "scene", sort: "match", page: 1, count: 1 });
      return "ready";
    } catch (e) {
      return e.code === "expandNotReady" ? "building" : "ready";
    }
  }

  function startExpandRefresh() {
    return stashQuery(`mutation StashboardExpandRefresh { runPluginTask(plugin_id: "${CURATOR_BACKEND}", task_name: "Refresh Expand cache") }`);
  }

  const PLAYED_QUERY = { filter: { per_page: 24, sort: "last_played_at", direction: "DESC" }, scene_filter: { play_count: { value: 0, modifier: "GREATER_THAN" } } };

  // A scene you watched lately, and what's like it: in the library
  // (Similar) and on StashDB (Expand's Similar).
  async function loadLike(box, seed, count) {
    const played = await findScenes(PLAYED_QUERY);
    const source = Core.seededPick(played.scenes, seed);
    if (!source) return { source: null, scenes: [], cards: [] };
    const [library, external] = await Promise.allSettled([
      curatorOperation({ operation: "get_similar", entity_type: "scene", entity_id: String(source.id), count, exclude_scene_ids: [String(source.id)] }),
      withTimeout(curatorOperation({ operation: "get_external_similar", entity_type: "scene", entity_id: String(source.id) }), EXPAND_TIMEOUT_MS)
    ]);
    let scenes = [];
    if (library.status === "fulfilled") {
      const ids = Core.similarSceneIds(library.value).slice(0, count);
      if (ids.length) scenes = Core.orderByIds((await findScenes({ filter: { per_page: ids.length }, ids })).scenes, ids);
    } else {
      console.warn(LOG, "Curator's Similar unavailable:", library.reason && library.reason.message);
    }
    let cards = [];
    if (external.status === "fulfilled") cards = await notOwned(box, Core.expandCards(external.value, box));
    else console.warn(LOG, "Curator's Similar on StashDB unavailable:", external.reason && external.reason.message);
    if (library.status === "rejected" && external.status === "rejected") throw library.reason;
    return { source, scenes, cards: cards.slice(0, count) };
  }

  const HUNT_TARGETS_QUERY = `query StashboardHuntTargets($favourites: PerformerFilterType, $radar: PerformerFilterType, $filter: FindFilterType) {
  favourites: findPerformers(performer_filter: $favourites, filter: $filter) { performers { id name image_path stash_ids { endpoint stash_id } } }
  radar: findPerformers(performer_filter: $radar, filter: $filter) { performers { id name image_path stash_ids { endpoint stash_id } } }
}`;

  // Your favourites and radar performers that StashDB knows.
  async function loadHuntTargets(box) {
    const linked = { stash_id_endpoint: { endpoint: box.endpoint, modifier: "NOT_NULL" } };
    const data = await stashQuery(HUNT_TARGETS_QUERY, {
      favourites: { ...linked, filter_favorites: true },
      radar: { ...linked, custom_fields: [{ field: Core.RADAR_FIELD, modifier: "NOT_NULL" }] },
      filter: { per_page: 24, sort: "scenes_count", direction: "DESC" }
    });
    return Core.huntTargets([...data.favourites.performers, ...data.radar.performers], box.endpoint);
  }

  async function loadHunt(box, target, ctx) {
    const key = `hunt:${target.id}:${ctx.day}`;
    let cards = Core.cacheGet(storage(), key, ctx.cacheHours * 3600000, ctx.now);
    if (!cards) {
      const output = await withTimeout(curatorOperation({ operation: "get_performer_hunt", performer_id: target.id }), HUNT_TIMEOUT_MS);
      cards = Core.curatorHuntCards(output, box);
      Core.cacheSet(storage(), key, cards, ctx.now);
    }
    return { cards: await notOwned(box, cards) };
  }

  const SIMILAR_FIELDS = "id name image_path scene_count stash_ids { endpoint stash_id }";

  // Whom "performers like …" compares with: the one chosen, else one of
  // your favourites (with a stash ID for `box`, if given), another per day.
  async function similarSource(box, filter, seed) {
    if (filter && filter.performer) return filter.performer;
    const linked = box ? { stash_id_endpoint: { endpoint: box.endpoint, modifier: "NOT_NULL" } } : {};
    const find = async (f) => (await stashQuery(
      `query StashboardSimilarSource($filter: FindFilterType, $f: PerformerFilterType) { findPerformers(filter: $filter, performer_filter: $f) { performers { ${SIMILAR_FIELDS} } } }`,
      { filter: { per_page: 1, sort: `random_${seed}` }, f })).findPerformers.performers[0] || null;
    return (await find({ ...linked, filter_favorites: true })) || find(linked);
  }

  async function loadSimilarPerformers(seed, filter, count) {
    const source = await similarSource(null, filter, seed);
    if (!source) return { source, people: [] };
    const output = await curatorOperation({ operation: "get_similar", entity_type: "performer", entity_id: String(source.id), count });
    const ids = Core.similarSceneIds(output).filter((id) => id !== String(source.id)).slice(0, count);
    if (!ids.length) return { source, people: [] };
    const data = await stashQuery(`query StashboardPeople($ids: [ID!]) { findPerformers(ids: $ids) { performers { ${SIMILAR_FIELDS} } } }`, { ids });
    return { source, people: Core.orderByIds(data.findPerformers.performers, ids) };
  }

  async function loadSimilarOnBox(box, seed, filter) {
    const source = await similarSource(box, filter, seed);
    if (!source) return { source, faces: [] };
    const output = await withTimeout(curatorOperation({ operation: "get_external_similar", entity_type: "performer", entity_id: String(source.id) }), EXPAND_TIMEOUT_MS);
    const items = ((output && output.items) || []).filter((i) => !i.dismissed && !(i.payload && i.payload.curator_local_match));
    return { source, faces: Core.expandPerformers({ items }, box) };
  }

  // What Curator recommended lately, newest first, each scene once.
  async function loadHistory(count) {
    const output = await curatorOperation({ operation: "get_recommendation_history", page: 1, page_size: Math.min(100, count * 3) });
    const items = (output && output.items) || [];
    const ids = Core.similarSceneIds({ items: items.map((i) => ({ entity_id: i.scene_id })) }).slice(0, count);
    if (!ids.length) return { scenes: [], shown: {} };
    const shown = {};
    for (const item of items) {
      if (!(item.scene_id in shown)) shown[item.scene_id] = new Date(item.shown_at_ms).toISOString();
    }
    const result = await findScenes({ filter: { per_page: ids.length }, ids });
    return { scenes: Core.orderByIds(result.scenes, ids), shown };
  }

  async function searchStashdbPerformers(box, query) {
    const output = await curatorOperation({ operation: "get_stashdb_performer_search", query, limit: 8 });
    return Core.expandPerformers(output, box);
  }

  async function loadShortlist(box, count) {
    const output = await curatorOperation({ operation: "get_shortlist", page: 1, page_size: count });
    return { cards: await notOwned(box, Core.expandCards(output, box)) };
  }

  const SHORTLIST_EVENT = "stashboard:shortlist";

  // 📌 and ✕ on Curator's StashDB cards; ✕ takes the card away.
  function useCardActions(lang) {
    const Toast = Api.hooks.useToast();
    const [gone, setGone] = useState([]);
    const [kept, setKept] = useState({});
    const shortlisted = (card) => (card.id in kept ? kept[card.id] : card.shortlisted);
    const run = async (args, apply) => {
      try {
        await curatorOperation(args);
        apply();
      } catch (e) {
        Toast.error(e);
      }
    };
    const shortlist = (card) => {
      const on = !shortlisted(card);
      run({ operation: "update_shortlist", entity_type: "scene", external_id: card.id, selected: on }, () => {
        setKept((k) => ({ ...k, [card.id]: on }));
        window.dispatchEvent(new Event(SHORTLIST_EVENT));
      });
    };
    const dismiss = (card) => run({ operation: "update_external_dismissal", external_id: card.id, kind: "not_interested" }, () => setGone((g) => [...g, card.id]));
    const actions = (card) => (card.curated && !card.localId
      ? h("span", { className: "stashboard-card-actions" },
        h("button", {
          type: "button", className: `stashboard-icon-button stashboard-shortlist${shortlisted(card) ? " is-on" : ""}`, "aria-pressed": shortlisted(card),
          title: Core.t(lang, shortlisted(card) ? "action.unshortlist.title" : "action.shortlist.title"), "aria-label": Core.t(lang, shortlisted(card) ? "action.unshortlist.title" : "action.shortlist.title"),
          onClick: () => shortlist(card)
        }, "📌"),
        h("button", {
          type: "button", className: "stashboard-icon-button stashboard-dismiss",
          title: Core.t(lang, "action.dismiss.title"), "aria-label": Core.t(lang, "action.dismiss.title"),
          onClick: () => dismiss(card)
        }, "✕"))
      : null);
    return { visible: (cards) => cards.filter((c) => !gone.includes(c.id)), actions, shortlisted };
  }

  // Stash's interface language, for components outside the dashboard.
  let languagePromise = null;
  function useLang() {
    const [lang, setLang] = useState("en");
    useEffect(() => {
      let current = true;
      if (!languagePromise) {
        languagePromise = stashQuery("query StashboardLanguage { configuration { interface { language } } }")
          .then((d) => Core.langOf(d.configuration.interface && d.configuration.interface.language), () => "en");
      }
      languagePromise.then((l) => current && setLang(l));
      return () => { current = false; };
    }, []);
    return lang;
  }

  // 📡 on performer cards and the performer page. Hidden for favourites,
  // unless one somehow is on the radar too (so it can be taken off).
  function RadarToggle({ performer, variant }) {
    const lang = useLang();
    const Toast = Api.hooks.useToast();
    const [busy, setBusy] = useState(false);
    if (!performer || !performer.id) return null;
    const since = Core.radarSince(performer);
    if (performer.favorite && !since) return null;

    const toggle = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      setBusy(true);
      try {
        await setRadar(performer.id, !since);
        Toast.success(Core.t(lang, since ? "radar.removed" : "radar.added", { name: performer.name }));
      } catch (err) {
        Toast.error(err);
      } finally {
        setBusy(false);
      }
    };
    const title = since ? Core.t(lang, "radar.on.title", { date: since }) : Core.t(lang, "radar.add.title");
    if (variant === "card") {
      return h("button", {
        type: "button", disabled: busy, title, "aria-label": title, "aria-pressed": !!since, onClick: toggle,
        className: `btn stashboard-radar-card${since ? " is-on" : ""}`
      }, "📡");
    }
    return h("div", { className: "stashboard-radar-page" },
      h(Button, { variant: since ? "primary" : "secondary", size: "sm", disabled: busy, title, "aria-pressed": !!since, onClick: toggle, className: `stashboard-radar-button${since ? " is-on" : ""}` },
        Core.t(lang, since ? "radar.on" : "radar.add")));
  }

  // Runs `load` once the row is on (or near) screen; drops the answer if
  // the row has changed or gone meanwhile.
  function useRowData(load, key, active) {
    const [state, setState] = useState({ status: "idle" });
    useEffect(() => {
      if (!active) return undefined;
      let current = true;
      setState({ status: "loading" });
      load().then(
        (data) => current && setState({ status: "done", data }),
        (error) => {
          if (!current) return;
          console.warn(LOG, key, error);
          setState({ status: "error", error });
        }
      );
      return () => { current = false; };
      // `load` is rebuilt every render; `key` says when it really changed.
    }, [key, active]);
    return state;
  }

  function useNearScreen(ref) {
    const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
    useEffect(() => {
      if (near || !ref.current) return undefined;
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      }, { rootMargin: "600px 0px" });
      observer.observe(ref.current);
      return () => observer.disconnect();
    }, [near]);
    return near;
  }

  /* ------------------------------------------------------------------ *
   * Building blocks                                                     *
   * ------------------------------------------------------------------ */

  class Boundary extends React.Component {
    constructor(props) {
      super(props);
      this.state = { failed: false };
    }

    static getDerivedStateFromError() {
      return { failed: true };
    }

    componentDidCatch(error) {
      console.error(LOG, this.props.name || "", error);
      if (this.props.onError) this.props.onError(error);
    }

    render() {
      if (this.state.failed) return this.props.fallback === undefined ? null : this.props.fallback;
      return this.props.children;
    }
  }

  // A module's heading; its description shows on hover or focus.
  function Heading({ id, theme, className, children }) {
    const { lang, entry } = useSlot();
    const about = Core.rowDescription(lang, entry.id);
    const tip = about ? `stashboard-about-${(id || entry.id).replace(/[^a-z0-9]+/gi, "-")}` : null;
    const h2 = h("h2", { className, tabIndex: tip ? 0 : undefined, "aria-describedby": tip || undefined },
      theme ? h("span", { className: "stashboard-module-icon", "aria-hidden": true }, theme.icon) : null, children);
    return tip
      ? h("span", { className: "stashboard-about" }, h2, h("span", { id: tip, role: "tooltip", className: "stashboard-about-tip" }, about))
      : h2;
  }

  // A module: a tile on the page. How wide it is, its slot decides.
  function Module({ id, sizeOf, title, href, label, extra, className, innerRef, children }) {
    const link = href ? h(Link, { to: href, className: "stashboard-view-all" }, label) : null;
    const theme = Core.moduleTheme(sizeOf || id);
    return h("section", {
      ref: innerRef,
      className: `stashboard-module stashboard-module-${Core.baseId(id).replace(/[^a-z0-9]+/gi, "-")}${theme ? " has-theme" : ""} ${className || ""}`,
      "data-row": id,
      style: theme ? { "--hue": theme.hue } : undefined
    },
      title || extra || link
        ? h("header", { className: "stashboard-module-head" },
          title ? h(Heading, { id, theme }, title) : h("span"),
          h("span", { className: "stashboard-module-extra" }, extra || null, link))
        : null,
      children);
  }

  // Discover modules show a few and keep the rest for "More".
  function useMore(id, lang) {
    const [open, setOpen] = useState(false);
    const { size } = useSlot();
    const shown = open ? size.more || size.count : size.count;
    const button = (total) => (total > size.count
      ? h("button", { type: "button", className: "stashboard-more", "aria-expanded": open, onClick: () => setOpen(!open) },
        open ? `▴ ${Core.t(lang, "action.less")}` : `▾ ${Core.t(lang, "action.more", { count: total - size.count })}`)
      : null);
    return { shown, button };
  }

  // Nothing to show: takes no room.
  // What a module's place in the grid tells it: its layout entry, its size,
  // and the way to report that it has nothing to show or wants to be wider.
  const SlotContext = React.createContext(null);

  const useSlot = () => useContext(SlotContext);

  const titleOf = (slot, env, picked) => Core.entryTitle(env.lang, slot.entry, env, picked);

  function Empty({ id, innerRef }) {
    const { setEmpty } = useSlot();
    useEffect(() => {
      setEmpty(true);
      return () => setEmpty(false);
    }, []);
    return h("div", { ref: innerRef, className: "stashboard-row-empty", "data-row": id });
  }

  function Skeleton({ className }) {
    return h("div", { className: `stashboard-skeleton ${className || ""}` });
  }

  function sceneDuration(scene) {
    const file = (scene.files || [])[0];
    return file && file.duration;
  }

  function hideBroken(e) {
    e.currentTarget.style.visibility = "hidden";
  }

  // Hovered a moment, a picture pops out a little bigger (like a video
  // platform's hover card), towards the inside of the page.
  const POP_DELAY_MS = 250;

  function usePop() {
    const [pop, setPop] = useState(null);
    const timer = useRef(null);
    useEffect(() => () => clearTimeout(timer.current), []);
    const enter = (e) => {
      const el = e.currentTarget;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        const rect = el.getBoundingClientRect();
        const width = document.documentElement.clientWidth;
        const x = rect.left < 40 ? "left" : rect.right > width - 40 ? "right" : "center";
        setPop(x);
      }, POP_DELAY_MS);
    };
    const leave = () => {
      clearTimeout(timer.current);
      setPop(null);
    };
    return { pop, enter, leave };
  }

  // A scene's picture. Its preview plays while hovered, like on Stash's cards.
  function SceneThumb({ scene, className, autoplay, children }) {
    const [hover, setHover] = useState(false);
    const { pop, enter, leave } = usePop();
    const paths = scene.paths || {};
    const progress = Core.sceneProgress(scene);
    return h(Link, {
      to: `/scenes/${scene.id}${autoplay ? "?autoplay=true" : ""}`,
      className: `stashboard-thumb ${className || ""}${pop ? " is-popped" : ""}`,
      "aria-label": Core.sceneTitle(scene),
      style: pop ? { transformOrigin: `${pop} center` } : null,
      onMouseEnter: (e) => { setHover(true); enter(e); },
      onMouseLeave: () => { setHover(false); leave(); }
    },
      paths.screenshot ? h("img", { src: paths.screenshot, alt: "", loading: "lazy", onError: hideBroken }) : null,
      hover && paths.preview ? h("video", { src: paths.preview, autoPlay: true, muted: true, loop: true, playsInline: true }) : null,
      children,
      progress != null ? h("span", { className: "stashboard-progress" }, h("i", { style: { width: `${Math.round(progress * 100)}%` } })) : null);
  }

  function Duration({ seconds }) {
    return seconds ? h("span", { className: "stashboard-duration" }, Core.formatDuration(seconds)) : null;
  }

  // A scene from the library, small: picture, title, studio and date.
  function MiniScene({ scene, meta }) {
    const line = meta != null ? meta : [scene.studio && scene.studio.name, scene.date].filter(Boolean).join(" · ");
    return h("div", { className: "stashboard-scene", "data-scene": scene.id },
      h(SceneThumb, { scene }, h(Duration, { seconds: sceneDuration(scene) })),
      h(Link, { to: `/scenes/${scene.id}`, className: "stashboard-scene-title", title: Core.sceneTitle(scene) }, Core.sceneTitle(scene)),
      line ? h("div", { className: "stashboard-scene-meta" }, line) : null);
  }

  // Whether boxes keep the height chosen for their line (on narrow screens
  // they're one under the other and as high as their content).
  const FIXED_MEDIA = "(min-width: 901px)";

  // A grid of 16:9 pictures that fits its box: even rows, and in a line of
  // fixed height everything inside, as big as it can be (Core.fitGrid).
  function FitGrid({ as, className, feature, min, children }) {
    const ref = useRef(null);
    const [fit, setFit] = useState(null);
    const n = React.Children.toArray(children).length;
    useLayoutEffect(() => {
      const el = ref.current;
      if (!el) return undefined;
      const measure = () => {
        const fixed = !!el.closest(".stashboard-slot.is-fixed") && window.matchMedia(FIXED_MEDIA).matches;
        const gap = parseFloat(window.getComputedStyle(el).columnGap) || 0;
        const item = el.firstElementChild;
        const thumb = item && item.querySelector(".stashboard-thumb, .stashboard-ext-thumb");
        const caption = item && thumb ? Math.max(0, item.offsetHeight - thumb.offsetHeight) : 0;
        const next = Core.fitGrid({ n, width: el.clientWidth, height: fixed ? el.clientHeight : null, gap, caption, min, feature });
        setFit((before) => (JSON.stringify(before) === JSON.stringify(next) ? before : next));
      };
      measure();
      const observer = new ResizeObserver(() => window.requestAnimationFrame(measure));
      observer.observe(el);
      return () => observer.disconnect();
    }, [n, feature, min]);
    const style = fit
      ? {
        gridTemplateColumns: fit.fill ? `repeat(${fit.cols}, minmax(0, 1fr))` : `repeat(${fit.cols}, ${fit.tile}px)`,
        "--fit-tile": `${fit.tile}px`
      }
      : undefined;
    return h(as || "div", {
      ref,
      className: `${className} stashboard-fit${fit && fit.feature ? " is-featured" : ""}${fit && !fit.fill ? " is-fitted" : ""}`,
      style
    }, children);
  }

  // stasharr's version, once it has marked the page (it may do so after
  // the dashboard has rendered), or null.
  function useStasharr() {
    const read = () => document.documentElement.getAttribute(Core.STASHARR_ATTRIBUTE);
    const [version, setVersion] = useState(read);
    useEffect(() => {
      const update = () => setVersion(read());
      window.addEventListener("stasharr:ready", update);
      const observer = new MutationObserver(update);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: [Core.STASHARR_ATTRIBUTE] });
      update();
      return () => {
        window.removeEventListener("stasharr:ready", update);
        observer.disconnect();
      };
    }, []);
    return version;
  }

  // Clears where playback stopped and records a play now, so the scene
  // leaves "Continue watching" and counts as watched.
  const WATCHED_MUTATION = `mutation StashboardWatched($id: ID!) {
  sceneResetActivity(id: $id, reset_resume: true, reset_duration: false)
  sceneAddPlay(id: $id) { count }
}`;

  const RESET_RESUME_MUTATION = `mutation StashboardResetResume($id: ID!) {
  sceneResetActivity(id: $id, reset_resume: true, reset_duration: false)
}`;

  // Undoes the unfinished viewing: drops the play Stash recorded when it
  // started (the newest one) and where it stopped, so the scene is back to
  // how it was before. The play time added stays.
  const REMOVE_MUTATION = `mutation StashboardRemoveResume($id: ID!) {
  sceneResetActivity(id: $id, reset_resume: true, reset_duration: false)
  sceneDeletePlay(id: $id) { count }
}`;

  const CONTINUE_ACTIONS = {
    watched: { icon: "✓", query: () => WATCHED_MUTATION, className: "stashboard-watched", failed: "Couldn't mark the scene as watched:" },
    remove: {
      icon: "✕",
      query: (scene) => (scene.play_count > 0 ? REMOVE_MUTATION : RESET_RESUME_MUTATION),
      className: "stashboard-remove",
      failed: "Couldn't remove the scene from Continue watching:"
    }
  };

  function ContinueButton({ action, scene, lang, onDone }) {
    const spec = CONTINUE_ACTIONS[action];
    const [state, setState] = useState({ busy: false, error: null });
    const run = async () => {
      setState({ busy: true, error: null });
      try {
        await stashQuery(spec.query(scene), { id: scene.id });
        onDone(scene.id);
      } catch (e) {
        console.warn(LOG, spec.failed, e);
        setState({ busy: false, error: e.message || String(e) });
      }
    };
    return h("button", {
      type: "button",
      className: `stashboard-icon-button ${spec.className}${state.error ? " is-error" : ""}`,
      disabled: state.busy,
      title: state.error ? Core.t(lang, "error.row", { message: state.error }) : Core.t(lang, `action.${action}.title`),
      "aria-label": Core.t(lang, `action.${action}`),
      onClick: run
    }, state.error ? "!" : spec.icon);
  }

  // A stash-box scene. One you have links to your copy and says so; one
  // you don't carries the stash-box's label and, with stasharr, ⬇.
  function BoxCard({ card, box, lang, stasharr, compact, actions }) {
    const owned = !!card.localId;
    const download = stasharr && !owned ? Core.downloadLink(card, box) : null;
    const meta = [card.performers.slice(0, 2).join(", "), card.date].filter(Boolean).join(" · ");
    const external = { href: card.url, target: "_blank", rel: "noopener noreferrer" };
    const thumb = [
      card.image ? h("img", { key: "i", src: card.image, alt: "", loading: "lazy", referrerPolicy: "no-referrer", onError: hideBroken }) : null,
      h(Duration, { key: "d", seconds: card.duration }),
      owned ? null : h("span", { key: "r", className: "stashboard-ext-ribbon" }, box.name)
    ];
    return h("div", { className: `stashboard-ext-card${owned ? " is-owned" : ""}` },
      owned
        ? h(Link, { to: `/scenes/${card.localId}`, className: "stashboard-ext-thumb", "aria-label": card.title || undefined }, thumb)
        : h("a", { ...external, className: "stashboard-ext-thumb", "aria-label": card.title || undefined }, thumb),
      h("div", { className: "stashboard-ext-body" },
        owned ? h(Link, { to: `/scenes/${card.localId}`, className: "stashboard-badge stashboard-badge-owned" }, Core.t(lang, "badge.owned")) : null,
        h("a", { ...external, className: "stashboard-ext-title", title: card.title }, card.title || "—"),
        meta ? h("div", { className: "stashboard-ext-meta", title: card.performers.join(", ") }, meta) : null,
        card.why && card.why.length ? h("div", { className: "stashboard-why", title: card.why.join(" · ") }, card.why[0]) : null,
        actions || null,
        download
          ? h("a", { href: download, target: "_blank", rel: "noopener noreferrer", className: "btn btn-primary btn-sm stashboard-download", title: Core.t(lang, "action.download.title"), "aria-label": Core.t(lang, "action.download") },
            compact ? "⬇" : `⬇ ${Core.t(lang, "action.download")}`)
          : null));
  }

  // A line in a chart: place, picture, title, and ⬇ or ✓.
  function ChartItem({ card, rank, box, lang, stasharr, actions }) {
    const owned = !!card.localId;
    const download = stasharr && !owned ? Core.downloadLink(card, box) : null;
    const external = { href: card.url, target: "_blank", rel: "noopener noreferrer" };
    const meta = [card.studio, card.performers.slice(0, 2).join(", ")].filter(Boolean).join(" · ");
    const thumb = card.image ? h("img", { src: card.image, alt: "", loading: "lazy", referrerPolicy: "no-referrer", onError: hideBroken }) : null;
    return h("div", { className: `stashboard-ext-card stashboard-chart-item${owned ? " is-owned" : ""}` },
      h("span", { className: "stashboard-chart-rank" }, rank),
      owned
        ? h(Link, { to: `/scenes/${card.localId}`, className: "stashboard-ext-thumb", "aria-label": card.title || undefined }, thumb)
        : h("a", { ...external, className: "stashboard-ext-thumb", "aria-label": card.title || undefined }, thumb),
      h("div", { className: "stashboard-ext-body" },
        h("a", { ...external, className: "stashboard-ext-title", title: card.title }, card.title || "—"),
        owned
          ? h(Link, { to: `/scenes/${card.localId}`, className: "stashboard-badge stashboard-badge-owned" }, Core.t(lang, "badge.owned"))
          : meta ? h("div", { className: "stashboard-ext-meta" }, meta) : null,
        actions || null),
      download
        ? h("a", { href: download, target: "_blank", rel: "noopener noreferrer", className: "btn btn-primary btn-sm stashboard-download", title: Core.t(lang, "action.download.title"), "aria-label": Core.t(lang, "action.download") }, "⬇")
        : h("span"));
  }

  function RowMessage({ text }) {
    return h("div", { className: "stashboard-row-message" }, text);
  }

  function errorText(error, lang, box) {
    if (error && error.code === "noKey") return Core.t(lang, "error.noKey", { box: box ? box.name : "" });
    const message = (error && error.message) || String(error);
    if (/model|no recommendations|not ready|sync/i.test(message) && !box) return Core.t(lang, "error.curatorModel");
    return Core.t(lang, "error.row", { message });
  }

  /* ------------------------------------------------------------------ *
   * Modules                                                             *
   * ------------------------------------------------------------------ */

  // Loads once the module comes near the screen.
  function useModuleData(load, key) {
    const ref = useRef(null);
    const near = useNearScreen(ref);
    return { ref, state: useRowData(load, key, near) };
  }

  // The usual three states; `render` gets the data once there is some.
  function moduleBody(state, lang, box, render, skeleton) {
    if (state.status === "error") return h(RowMessage, { text: errorText(state.error, lang, box) });
    if (state.status !== "done") return h(Skeleton, { className: skeleton });
    return render(state.data);
  }

  // The big one on top: Curator's best bet, else one of your top rated,
  // else a random scene. ↻ goes to the next of a few picks.
  function Spotlight({ env, ctx }) {
    const { size } = useSlot();
    const seed = Core.rowSeed(ctx.day, "spotlight", ctx.mix);
    const state = useRowData(() => loadSpotlight(env, { ...ctx, seed, count: size.count }), `spotlight|${seed}|${ctx.refresh}`, true);
    const [index, setIndex] = useState(0);
    const { pop, enter, leave } = usePop();
    const scenes = (state.data && state.data.scenes) || [];
    if (state.status === "error" || (state.status === "done" && !scenes.length)) return h(Empty, { id: "spotlight" });
    if (!scenes.length) return h("section", { className: "stashboard-module stashboard-spotlight stashboard-spotlight-loading", "data-row": "spotlight" });

    const lang = env.lang;
    const scene = scenes[index % scenes.length];
    const meta = [scene.studio && scene.studio.name, scene.date, Core.formatDuration(sceneDuration(scene))].filter(Boolean).join(" · ");
    const chips = [
      ...(scene.performers || []).slice(0, 2).map((p) => ({ key: `p${p.id}`, to: `/performers/${p.id}`, text: p.name })),
      ...(scene.tags || []).slice(0, 2).map((t) => ({ key: `t${t.id}`, to: `/tags/${t.id}`, text: t.name })),
      ...(scene.studio ? [{ key: "s", to: `/studios/${scene.studio.id}`, text: scene.studio.name }] : [])
    ];
    const image = scene.paths && scene.paths.screenshot;
    const preview = scene.paths && scene.paths.preview;
    // Hovered, it grows a little and plays the scene's preview behind the text.
    return h("section", {
      className: `stashboard-module stashboard-spotlight${pop ? " is-popped" : ""}`, "data-row": "spotlight", "data-scene": scene.id,
      onMouseEnter: enter, onMouseLeave: leave
    },
      image ? h("div", { className: "stashboard-spotlight-image", style: { backgroundImage: `url("${String(image).replace(/"/g, "%22")}")` } }) : null,
      pop && preview ? h("video", { key: scene.id, className: "stashboard-spotlight-video", src: preview, autoPlay: true, muted: true, loop: true, playsInline: true }) : null,
      h("div", { className: "stashboard-spotlight-shade" }),
      h("div", { className: "stashboard-spotlight-content" },
        h("span", { className: "stashboard-spotlight-reason" }, Core.t(lang, state.data.reason)),
        h("h2", { className: "stashboard-spotlight-title" }, h(Link, { to: `/scenes/${scene.id}` }, Core.sceneTitle(scene))),
        meta ? h("div", { className: "stashboard-spotlight-meta" }, meta) : null,
        scene.details ? h("p", { className: "stashboard-spotlight-details" }, scene.details) : null,
        h("div", { className: "stashboard-spotlight-actions" },
          h(Link, { to: `/scenes/${scene.id}?autoplay=true`, className: "btn btn-primary" }, `▶\uFE0E ${Core.t(lang, "action.play")}`),
          h(Link, { to: `/scenes/${scene.id}`, className: "btn btn-secondary" }, Core.t(lang, "action.details")),
          scenes.length > 1
            ? h(Button, { variant: "secondary", className: "stashboard-spotlight-next", onClick: () => setIndex(index + 1) }, Core.t(lang, "action.nextPick"))
            : null),
        chips.length
          ? h("div", { className: "stashboard-chips" }, chips.map((c) => h(Link, { key: c.key, to: c.to, className: "stashboard-chip" }, c.text)))
          : null));
  }

  function UpNextItem({ scene, lang, now, children, sub }) {
    return h("div", { className: "stashboard-upnext-item stashboard-scene", "data-scene": scene.id },
      h(SceneThumb, { scene }, h(Duration, { seconds: children ? null : sceneDuration(scene) })),
      h("div", { className: "stashboard-upnext-text" },
        h(Link, { to: `/scenes/${scene.id}`, className: "stashboard-scene-title", title: Core.sceneTitle(scene) }, Core.sceneTitle(scene)),
        sub ? h("div", { className: "stashboard-upnext-left" }, sub) : null,
        h("div", { className: "stashboard-scene-meta" },
          children
            ? Core.whenText(lang, scene.last_played_at, now)
            : Core.t(lang, "upnext.added", { when: Core.whenText(lang, scene.created_at, now) }))),
      children ? h("div", { className: "stashboard-continue-actions" }, children) : null);
  }

  // Continue watching, short: where you stopped and how long is left, with
  // ✓ and ✕; then what's new in the library.
  function UpNext({ id, env, ctx }) {
    const lang = env.lang;
    const [done, setDone] = useState([]);
    const slot = useSlot();
    const { ref, state } = useModuleData(() => loadUpNext({ ...ctx, count: slot.size.count }), `${id}|${ctx.refresh}|${ctx.watchedPercent}`);
    const data = state.data || {};
    const scenes = (data.scenes || []).filter((s) => !done.includes(s.id));
    const fresh = data.fresh || [];
    if (state.status === "done" && !scenes.length && !fresh.length) return h(Empty, { id, innerRef: ref });
    const onDone = (sceneId) => setDone((list) => [...list, sceneId]);
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, null), href: "/scenes?sortby=last_played_at&sortdir=desc", label: Core.t(lang, "action.viewAll") },
      moduleBody(state, lang, null, () => h("div", { className: "stashboard-upnext" },
        scenes.map((scene) => {
          const left = Core.minutesLeft(scene);
          return h(UpNextItem, { key: scene.id, scene, lang, now: ctx.now, sub: left ? Core.t(lang, "upnext.left", { minutes: left }) : Core.t(lang, "upnext.started") },
            ["watched", "remove"].map((action) => h(ContinueButton, { key: action, action, scene, lang, onDone })));
        }),
        fresh.length ? h("div", { className: "stashboard-upnext-label" }, Core.t(lang, "upnext.new")) : null,
        fresh.map((scene) => h(UpNextItem, { key: `n${scene.id}`, scene, lang, now: ctx.now })))));
  }

  // Favourites and radar performers as round faces; the number is how many
  // of their scenes you haven't watched. One with some opens below the faces
  // (the module takes the whole width and pushes the page down) to show them.
  function Bubbles({ id, env, ctx }) {
    const lang = env.lang;
    const [open, setOpen] = useState(null);
    const slot = useSlot();
    const { ref, state } = useModuleData(() => loadBubbles(slot.size.count), `${id}|${ctx.refresh}`);
    const people = (state.data && state.data.people) || [];
    const wide = people.some((p) => p.id === open && p.unwatched);
    useEffect(() => slot.setWide(wide), [wide]);
    if (state.status === "done" && !people.length) return h(Empty, { id, innerRef: ref });
    const person = people.find((p) => p.id === open && p.unwatched) || null;
    return h(Module, {
      id, innerRef: ref, className: person ? "is-open" : "",
      title: titleOf(slot, env, null), href: "/performers?sortby=scenes_count&sortdir=desc", label: Core.t(lang, "action.viewAll")
    },
      moduleBody(state, lang, null, () => h(React.Fragment, null,
        h("div", { className: "stashboard-bubbles" },
          people.map((p) => h(Link, {
            key: p.id,
            to: `/performers/${p.id}`,
            className: `stashboard-bubble${p.radar ? " is-radar" : ""}${p.unwatched ? "" : " is-seen"}${person && p.id === person.id ? " is-open" : ""}`,
            "data-performer": p.id,
            "aria-expanded": p.unwatched ? !!person && p.id === person.id : undefined,
            title: p.unwatched ? Core.t(lang, "bubble.open.title", { count: p.unwatched }) : Core.t(lang, "bubble.none"),
            onClick: p.unwatched ? (e) => { e.preventDefault(); setOpen(person && p.id === person.id ? null : p.id); } : undefined
          },
            h("span", { className: "stashboard-bubble-face" },
              p.image_path ? h("img", { src: p.image_path, alt: "", loading: "lazy", onError: hideBroken }) : null,
              p.unwatched ? h("span", { className: "stashboard-bubble-count" }, p.unwatched) : null),
            h("span", { className: "stashboard-bubble-name" }, `${p.radar ? "📡 " : ""}${p.name}`)))),
        person ? h(PerformerPanel, { key: person.id, performer: person, lang, env, ctx, onClose: () => setOpen(null) }) : null), "is-bubbles"));
  }

  function PerformerPanel({ performer, lang, env, ctx, onClose }) {
    const ref = useRef(null);
    const state = useRowData(() => loadUnwatchedOf(performer.id), `panel|${performer.id}|${ctx.refresh}`, true);
    useEffect(() => {
      if (ref.current && ref.current.scrollIntoView) ref.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, []);
    const box = Core.stashdbBox(env);
    const target = box && ctx.huntFor ? Core.huntTargets([performer], box.endpoint)[0] : null;
    const scenes = (state.data && state.data.scenes) || [];
    return h("div", { ref, className: "stashboard-performer-panel", "data-panel": performer.id },
      h("div", { className: "stashboard-performer-panel-head" },
        h("strong", null, Core.t(lang, "bubble.panel", { name: performer.name, count: performer.unwatched })),
        h("span", { className: "stashboard-module-extra" },
          target ? h("button", { type: "button", className: "stashboard-view-all stashboard-panel-hunt", title: Core.t(lang, "discover.hunt.go.title"), onClick: () => ctx.huntFor(target) }, Core.t(lang, "discover.hunt.go")) : null,
          h(Link, { to: `/performers/${performer.id}`, className: "stashboard-view-all" }, Core.t(lang, "bubble.panel.all", { name: performer.name })),
          h("button", { type: "button", className: "stashboard-icon-button stashboard-panel-close", title: Core.t(lang, "action.close"), "aria-label": Core.t(lang, "action.close"), onClick: onClose }, "✕"))),
      state.status === "error"
        ? h(RowMessage, { text: errorText(state.error, lang, null) })
        : state.status !== "done"
          ? h(Skeleton)
          // Always three places, so one or two scenes are as big as three.
          : h("div", { className: "stashboard-panel-scenes" }, scenes.map((scene) => h(MiniScene, { key: scene.id, scene }))));
  }

  // Curator's For you, as a top five: number one big, the next four beside
  // it, each in the pictures' own 16:9 with its place in big numbers.
  function TopFive({ id, env, ctx }) {
    const lang = env.lang;
    const seed = Core.rowSeed(ctx.day, id, ctx.mix);
    const slot = useSlot();
    const { ref, state } = useModuleData(() => loadCuratorRow("for_you", { ...ctx, seed, count: slot.size.count }), `${id}|${seed}|${ctx.refresh}`);
    const scenes = (state.data && state.data.scenes) || [];
    if (state.status === "done" && !scenes.length) return h(Empty, { id, innerRef: ref });
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, null) },
      moduleBody(state, lang, null, () => h(FitGrid, { as: "ol", className: `stashboard-top is-${scenes.length}`, feature: true, min: 140 },
        scenes.map((scene, i) => h("li", { key: scene.id, className: `stashboard-scene stashboard-rank is-rank-${i + 1}`, "data-scene": scene.id },
          h(SceneThumb, { scene, className: "stashboard-rank-thumb" },
            i === 0 ? h("span", { className: "stashboard-rank-crown", "aria-hidden": true }, "👑") : null,
            h("span", { className: "stashboard-rank-number", "aria-hidden": true }, i + 1),
            h("span", { className: "stashboard-rank-caption" },
              h("span", { className: "stashboard-scene-title" }, Core.sceneTitle(scene)))))))));
  }

  // The tag of the day as a picture mosaic, with a few other tags to switch
  // to and 🎲 for others still.
  function TagTile({ id, env, ctx }) {
    const lang = env.lang;
    const [roll, setRoll] = useState(0);
    const [chosen, setChosen] = useState(null);
    const slot = useSlot();
    const seed = Core.rowSeed(ctx.day, id, ctx.mix + roll * 1000);
    const { ref, state } = useModuleData(() => loadTagTile({ ...ctx, seed, count: slot.size.count }, chosen), `${id}|${seed}|${chosen}|${ctx.refresh}`);
    const data = state.data || {};
    if (state.status === "done" && (!data.picked || !data.scenes.length)) return h(Empty, { id, innerRef: ref });
    return h(Module, {
      id, innerRef: ref,
      title: titleOf(slot, env, data.picked || null),
      href: data.picked ? `/tags/${data.picked.id}` : null,
      label: Core.t(lang, "tile.scenes", { count: data.count })
    },
      moduleBody(state, lang, null, () => h(React.Fragment, null,
        h(data.scenes.length > 3 ? FitGrid : "div", { className: `stashboard-mosaic is-${data.scenes.length}${data.scenes.length > 3 ? " is-many" : ""}` },
          data.scenes.map((scene, i) => h("div", { key: scene.id, className: "stashboard-scene", "data-scene": scene.id },
            h(SceneThumb, { scene }, i === 0 ? h(Duration, { seconds: sceneDuration(scene) }) : null,
              h("span", { className: "stashboard-mosaic-caption" }, h("span", { className: "stashboard-scene-title" }, Core.sceneTitle(scene))))))),
        slot.entry.filter ? null : h("div", { className: "stashboard-chips" },
          data.tags.map((t) => h("button", {
            key: t.id, type: "button",
            className: `stashboard-chip${t.id === data.picked.id ? " is-on" : ""}`,
            onClick: () => setChosen(t.id)
          }, t.name)),
          h("button", {
            type: "button", className: "stashboard-chip stashboard-tag-roll",
            title: Core.t(lang, "action.otherTag.title"), "aria-label": Core.t(lang, "action.otherTag.title"),
            onClick: () => { setChosen(null); setRoll(roll + 1); }
          }, Core.t(lang, "action.otherTag"))))));
  }

  function StudioTile({ id, env, ctx }) {
    const lang = env.lang;
    const seed = Core.rowSeed(ctx.day, id, ctx.mix);
    const slot = useSlot();
    const { ref, state } = useModuleData(() => loadStudioTile({ ...ctx, seed, count: slot.size.count }), `${id}|${seed}|${ctx.refresh}`);
    const data = state.data || {};
    if (state.status === "done" && (!data.picked || !data.scenes.length)) return h(Empty, { id, innerRef: ref });
    const studio = data.picked;
    return h(Module, { id, innerRef: ref },
      moduleBody(state, lang, null, () => h(React.Fragment, null,
        h(Link, { to: `/studios/${studio.id}`, className: "stashboard-studio" },
          h("span", { className: "stashboard-studio-logo" },
            studio.image_path ? h("img", { src: studio.image_path, alt: "", loading: "lazy", onError: hideBroken }) : null,
            h("span", { className: "stashboard-studio-initials", "aria-hidden": true }, String(studio.name).slice(0, 4))),
          h("span", null,
            h(Heading, null, titleOf(slot, env, studio)),
            h("span", { className: "stashboard-studio-name" }, studio.name),
            h("span", { className: "stashboard-scene-meta" }, Core.t(lang, "studio.counts", { scenes: studio.scene_count, unwatched: data.unwatched })))),
        h(FitGrid, { className: "stashboard-thumbs", min: 110 },
          data.scenes.map((scene) => h("div", { key: scene.id, className: "stashboard-scene", "data-scene": scene.id },
            h(SceneThumb, { scene }, h(Duration, { seconds: sceneDuration(scene) })),
            h("span", { className: "stashboard-scene-title stashboard-sr" }, Core.sceneTitle(scene))))))));
  }

  // Not watched in a while: one scene, as a question.
  function Memory({ id, env, ctx }) {
    const lang = env.lang;
    const seed = Core.rowSeed(ctx.day, id, ctx.mix);
    const slot = useSlot();
    const { ref, state } = useModuleData(() => loadLocalRow({ kind: "rediscover" }, { ...ctx, seed, count: 1 }), `${id}|${seed}|${ctx.refresh}`);
    const scene = state.data && state.data.scenes[0];
    if (state.status === "done" && !scene) return h(Empty, { id, innerRef: ref });
    const ago = scene && !slot.entry.title && !slot.entry.filter ? Core.t(lang, "memory.ago", { when: Core.whenText(lang, scene.last_played_at, ctx.now) }) : null;
    return h(Module, { id, innerRef: ref, title: ago || titleOf(slot, env, null) },
      moduleBody(state, lang, null, () => h("div", { className: "stashboard-memory stashboard-scene", "data-scene": scene.id },
        h(SceneThumb, { scene }, h(Duration, { seconds: sceneDuration(scene) })),
        h("div", { className: "stashboard-memory-text" },
          h(Link, { to: `/scenes/${scene.id}`, className: "stashboard-memory-ask" }, Core.t(lang, "memory.ask", { title: Core.sceneTitle(scene) })),
          h("span", { className: "stashboard-scene-title stashboard-sr" }, Core.sceneTitle(scene)),
          h("div", { className: "stashboard-scene-meta" },
            [scene.studio && scene.studio.name, scene.rating100 ? `★ ${Core.stars(scene.rating100)}` : null, Core.t(lang, "memory.plays", { count: scene.play_count })].filter(Boolean).join(" · ")),
          h(Link, { to: `/scenes/${scene.id}?autoplay=true`, className: "btn btn-primary btn-sm" }, Core.t(lang, "action.again"))))));
  }

  // One random scene you haven't started, kept secret until you press Go.
  function Surprise({ id, env, ctx }) {
    const lang = env.lang;
    const seed = Core.rowSeed(ctx.day, id, ctx.mix);
    const slot = useSlot();
    const { ref, state } = useModuleData(() => loadLocalRow({ kind: "random" }, { ...ctx, seed, count: 1 }), `${id}|${seed}|${ctx.refresh}`);
    const scene = state.data && state.data.scenes[0];
    if (state.status === "done" && !scene) return h(Empty, { id, innerRef: ref });
    const image = scene && scene.paths && scene.paths.screenshot;
    return h(Module, { id, innerRef: ref, className: "stashboard-surprise" },
      image ? h("div", { className: "stashboard-surprise-image", style: { backgroundImage: `url("${String(image).replace(/"/g, "%22")}")` } }) : null,
      moduleBody(state, lang, null, () => h("div", { className: "stashboard-surprise-content", "data-scene": scene.id },
        h("span", { className: "stashboard-surprise-dice", "aria-hidden": true }, "🎲"),
        h(Heading, null, slot.entry.title || (slot.entry.filter ? titleOf(slot, env, null) : Core.t(lang, "surprise.title"))),
        h("p", { className: "stashboard-scene-meta" }, Core.t(lang, "surprise.sub")),
        h("div", { className: "stashboard-surprise-actions" },
          h(Link, { to: `/scenes/${scene.id}?autoplay=true`, className: "btn btn-primary stashboard-surprise-go" }, Core.t(lang, "action.go"))))));
  }

  // Every other library or Curator module: four scenes.
  function SceneTile({ id, env, ctx }) {
    const lang = env.lang;
    const row = Core.parseRowId(id);
    const seed = Core.rowSeed(ctx.day, id, ctx.mix);
    const slot = useSlot();
    const count = slot.size.count;
    const { ref, state } = useModuleData(
      () => (row.source === "curator" ? loadCuratorRow(row.lane, { ...ctx, seed, count }) : loadLocalRow(row, { ...ctx, seed, count })),
      `${id}|${seed}|${ctx.refresh}`);
    const data = state.data || {};
    if (state.status === "done" && !data.scenes.length) return h(Empty, { id, innerRef: ref });
    const href = row.source === "local" ? Core.localRowLink(row.kind, data.picked) : null;
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, data.picked || null), href, label: Core.t(lang, "action.viewAll") },
      moduleBody(state, lang, null, () => h(FitGrid, { className: "stashboard-tile" }, data.scenes.map((scene) => h(MiniScene, { key: scene.id, scene })))));
  }

  // Stash-box modules: trending as a chart, the others as four cards.
  function BoxModule({ id, env, ctx }) {
    const lang = env.lang;
    const row = Core.parseRowId(id);
    const box = env.boxes.find((b) => b.host === row.host);
    const stasharr = useStasharr();
    const slot = useSlot();
    const { size } = slot;
    const more = useMore(id, lang);
    const { ref, state } = useModuleData(() => loadBoxRow(row, box, { ...ctx, count: size.more || size.count }), `${id}|${ctx.day}|${ctx.refresh}|${ctx.hideOwned}`);
    if (!box) return null;
    const all = (state.data && state.data.cards) || [];
    const cards = all.slice(0, more.shown);
    if (state.status === "done" && !cards.length) return h(Empty, { id, innerRef: ref });
    const site = { href: box.site, target: "_blank", rel: "noopener noreferrer", className: "stashboard-view-all" };
    const chart = row.kind === "trending";
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, null), extra: h("a", site, `↗\uFE0E ${box.name}`) },
      moduleBody(state, lang, box, () => h(React.Fragment, null,
        chart
          ? h("div", { className: "stashboard-chart" }, cards.map((card, i) => h(ChartItem, { key: card.id, card, rank: i + 1, box, lang, stasharr })))
          : h(FitGrid, { className: "stashboard-tile" }, cards.map((card) => h(BoxCard, { key: card.id, card, box, lang, stasharr }))),
        more.button(all.length))));
  }

  // A radar performer: portrait, how they're doing, and four scenes (first
  // what's in the library, then what isn't).
  function RadarProfile({ performer, count, env, ctx, decisionDays, onGone, onNext }) {
    const lang = env.lang;
    const stasharr = useStasharr();
    const Toast = Api.hooks.useToast();
    const [busy, setBusy] = useState(false);
    const id = `radar:${performer.id}`;
    const since = Core.radarSince(performer);
    const seed = Core.rowSeed(ctx.day, id, ctx.mix);
    const slot = useSlot();
    const more = useMore("radar", lang);
    const { ref, state } = useModuleData(() => loadRadarRow(performer, env, { ...ctx, seed, count: slot.size.more }), `${id}|${seed}|${ctx.refresh}`);
    if (!since) return null;

    const data = state.data || {};
    const days = Core.radarDays(since, ctx.now);
    const decide = state.status === "done" && Core.radarDecisionDue(days, data.playedSince || 0, decisionDays);
    const sinceText = decide
      ? Core.t(lang, "radar.decide", { date: since, plays: data.playedSince })
      : days === 0 ? Core.t(lang, "radar.since.today") : days === 1 ? Core.t(lang, "radar.since.one") : Core.t(lang, "radar.since", { days });
    const act = (fn, message) => async () => {
      setBusy(true);
      try {
        await fn(performer.id);
        Toast.success(Core.t(lang, message, { name: performer.name }));
        onGone(performer.id);
      } catch (e) {
        Toast.error(e);
        setBusy(false);
      }
    };
    const next = count > 1
      ? h("button", { type: "button", className: "stashboard-view-all stashboard-radar-next", disabled: busy, title: Core.t(lang, "radar.next.title", { count }), onClick: onNext }, Core.t(lang, "radar.next"))
      : null;

    return h(Module, { id, sizeOf: "radar", innerRef: ref, title: titleOf(slot, env, performer), extra: next, className: `stashboard-radar-row${decide ? " is-due" : ""}` },
      h("div", { className: "stashboard-radar" },
        h("div", { className: "stashboard-radar-profile" },
          h(Link, { to: `/performers/${performer.id}`, className: "stashboard-radar-portrait" },
            performer.image_path ? h("img", { src: performer.image_path, alt: "", loading: "lazy", onError: hideBroken }) : null),
          h("div", { className: "stashboard-radar-about" },
            h(Link, { to: `/performers/${performer.id}`, className: "stashboard-radar-name" }, performer.name),
            h("div", { className: `stashboard-radar-bar${decide ? " is-due" : ""}` }, sinceText),
            h("div", { className: "stashboard-radar-stats" },
              [[performer.scene_count, "radar.stat.here"], [data.unwatched, "radar.stat.unwatched"], [data.playedSince, "radar.stat.since"]].map(([n, key]) =>
                h("span", { key }, h("b", null, n == null ? "–" : n), Core.t(lang, key)))),
            h("div", { className: "stashboard-radar-actions" },
              h(Button, { variant: decide ? "primary" : "secondary", size: "sm", disabled: busy, className: "stashboard-radar-favourite", onClick: act(makeFavourite, "radar.favourited") }, Core.t(lang, "radar.favourite")),
              h(Button, { variant: "secondary", size: "sm", disabled: busy, className: "stashboard-radar-remove", onClick: act((pid) => setRadar(pid, false), "radar.removed") }, Core.t(lang, "radar.remove"))))),
        moduleBody(state, lang, data.box, () => {
          // Half from the library, half from the stash-box, as far as each has
          // enough; "More" shows the rest of both.
          const missing = data.cards.filter((card) => !card.localId);
          const want = more.shown;
          const local = data.scenes.slice(0, missing.length ? Math.max(want - missing.length, want / 2) : want);
          const cards = missing.slice(0, want - local.length);
          if (!local.length && !cards.length) return h(RowMessage, { text: Core.t(lang, "radar.empty") });
          const total = Math.min(data.scenes.length + missing.length, slot.size.more);
          return h(React.Fragment, null,
            h("div", { className: "stashboard-radar-scenes" },
              local.map((scene) => h("div", { key: `l${scene.id}`, className: "stashboard-scene is-local", "data-scene": scene.id },
                h(SceneThumb, { scene }), h("span", { className: "stashboard-scene-title stashboard-sr" }, Core.sceneTitle(scene)))),
              cards.map((card) => h(BoxCard, { key: `b${card.id}`, card, box: data.box, lang, stasharr, compact: true }))),
            more.button(total),
            data.boxError ? h(RowMessage, { text: errorText(data.boxError, lang, data.box) }) : null);
        })));
  }

  const RADAR_LAST_KEY = "stashboard:radar-last";

  function readStored(key) {
    try {
      const store = storage();
      return store ? store.getItem(key) : null;
    } catch (e) {
      return null;
    }
  }

  function writeStored(key, value) {
    try {
      const store = storage();
      if (store) store.setItem(key, value);
    } catch (e) { /* not remembered then */ }
  }

  // One performer from the radar, a different one each time the page loads
  // (and on 🎲). The one shown last is remembered across visits.
  function RadarModule({ env, ctx, decisionDays }) {
    const state = useRowData(radarPerformers, `radar|${ctx.refresh}`, true);
    const [current, setCurrent] = useState(null);
    const [gone, setGone] = useState([]);
    const left = state.status === "done" ? state.data.filter((p) => Core.radarSince(p) && !gone.includes(p.id)) : [];
    const performer = left.find((p) => p.id === current) || null;
    const pick = (lastId) => {
      const next = Core.radarPick(left, lastId, Math.random());
      setCurrent(next ? next.id : null);
      if (next) writeStored(RADAR_LAST_KEY, next.id);
    };
    useEffect(() => {
      if (state.status === "done" && !performer && left.length) pick(current || readStored(RADAR_LAST_KEY));
    }, [state.status, performer, left.length]);
    if (!performer) return state.status === "done" && !left.length ? h(Empty, { id: "radar" }) : null;
    return h(Boundary, { key: performer.id, name: `radar ${performer.id}` },
      h(RadarProfile, {
        performer, count: left.length, env, ctx, decisionDays,
        onGone: (pid) => setGone((list) => [...list, pid]),
        onNext: () => pick(performer.id)
      }));
  }

  /* ------------------------------------------------------------------ *
   * Discover modules                                                    *
   * ------------------------------------------------------------------ */

  function Reroll({ lang, onClick }) {
    return h("button", { type: "button", className: "stashboard-view-all stashboard-reroll", title: Core.t(lang, "discover.reroll.title"), onClick }, Core.t(lang, "discover.reroll"));
  }

  const EXTERNAL = { target: "_blank", rel: "noopener noreferrer" };

  function boxImage(card) {
    return card.image ? h("img", { src: card.image, alt: "", loading: "lazy", referrerPolicy: "no-referrer", onError: hideBroken }) : null;
  }

  // Modules that read Expand's catalogue stay away while it's being built;
  // Discover's intro says so once.
  function waitingForExpand(ctx) {
    return ctx.expand === "building";
  }

  // The find of the day: one of Curator's best StashDB matches, big, with
  // why it fits. ↻ goes on to the next.
  function DiscoverPick({ id, env, ctx }) {
    const lang = env.lang;
    const slot = useSlot();
    const box = Core.stashdbBox(env);
    const stasharr = useStasharr();
    const acts = useCardActions(lang);
    const [index, setIndex] = useState(0);
    const seed = Core.rowSeed(ctx.day, id, ctx.mix);
    // Not the first page: that's where "Made for you" starts.
    const page = 2 + ((seed + ctx.mix) % Core.DISCOVER_PAGES);
    const { ref, state } = useModuleData(() => loadExpandScenes(box, "match", page, slot.size.count, slot.entry.filter), `${id}|${page}|${ctx.refresh}`);
    const cards = acts.visible((state.data && state.data.cards) || []);
    if (waitingForExpand(ctx) || (state.status === "done" && !cards.length)) return h(Empty, { id, innerRef: ref });
    const card = cards.length ? cards[(seed + index) % cards.length] : null;
    const next = cards.length > 1
      ? h("button", { type: "button", className: "stashboard-view-all stashboard-pick-next", onClick: () => setIndex(index + 1) }, Core.t(lang, "discover.next"))
      : null;
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, null), extra: next, className: "stashboard-pick" },
      moduleBody(state, lang, box, () => {
        const download = stasharr ? Core.downloadLink(card, box) : null;
        const external = { href: card.url, ...EXTERNAL };
        return h("div", { className: "stashboard-pick-body", "data-card": card.id },
          h("a", { ...external, className: "stashboard-pick-image stashboard-ext-thumb" },
            boxImage(card), h(Duration, { seconds: card.duration }), h("span", { className: "stashboard-ext-ribbon" }, box.name)),
          h("div", { className: "stashboard-pick-text" },
            h("a", { ...external, className: "stashboard-pick-title" }, card.title || "—"),
            h("div", { className: "stashboard-scene-meta" }, [card.studio, card.date, Core.formatDuration(card.duration)].filter(Boolean).join(" · ")),
            card.performers.length ? h("div", { className: "stashboard-pick-cast" }, card.performers.slice(0, 4).join(", ")) : null,
            card.why.length ? h("ul", { className: "stashboard-pick-why" }, card.why.slice(0, 3).map((w, i) => h("li", { key: i }, w))) : null,
            card.tags.length ? h("div", { className: "stashboard-chips" }, card.tags.map((name) => h("span", { key: name, className: "stashboard-chip" }, name))) : null,
            h("div", { className: "stashboard-pick-actions" },
              h("a", { ...external, className: "btn btn-primary btn-sm" }, `↗\uFE0E ${box.name}`),
              download ? h("a", { href: download, ...EXTERNAL, className: "btn btn-secondary btn-sm stashboard-download", title: Core.t(lang, "action.download.title") }, `⬇ ${Core.t(lang, "action.download")}`) : null,
              acts.actions(card))));
      }));
  }

  // Stash-box performers as faces; 🏹 hunts their scenes.
  function FaceGrid({ faces, lang, ctx }) {
    return h("div", { className: "stashboard-faces" },
      faces.map((f) => h("div", { key: f.id, className: "stashboard-face", "data-face": f.id },
        h("a", { href: f.url, ...EXTERNAL, className: "stashboard-face-image" },
          f.image ? h("img", { src: f.image, alt: "", loading: "lazy", referrerPolicy: "no-referrer", onError: hideBroken }) : h("span", { className: "stashboard-face-initial" }, f.name.slice(0, 1))),
        h("a", { href: f.url, ...EXTERNAL, className: "stashboard-face-name", title: f.name }, f.name),
        f.why ? h("div", { className: "stashboard-face-why", title: f.why }, f.why) : null,
        ctx.huntFor
          ? h("button", { type: "button", className: "stashboard-chip stashboard-face-hunt", title: Core.t(lang, "discover.hunt.go.title"), onClick: () => ctx.huntFor({ id: f.id, name: f.name, image: f.image }) }, Core.t(lang, "discover.hunt.go"))
          : null)));
  }

  // Performers Curator thinks you'd like, from StashDB; 🏹 hunts their scenes.
  function DiscoverFaces({ id, env, ctx }) {
    const lang = env.lang;
    const slot = useSlot();
    const box = Core.stashdbBox(env);
    const more = useMore(id, lang);
    const [roll, setRoll] = useState(0);
    const page = Core.discoverPage(Core.rowSeed(ctx.day, id, 0), ctx.mix + roll);
    const { ref, state } = useModuleData(() => loadExpandPerformers(box, page, slot.size.more), `${id}|${page}|${ctx.refresh}`);
    const all = (state.data && state.data.faces) || [];
    if (waitingForExpand(ctx) || (state.status === "done" && !all.length)) return h(Empty, { id, innerRef: ref });
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, null), extra: h(Reroll, { lang, onClick: () => setRoll(roll + 1) }) },
      moduleBody(state, lang, box, () => h(React.Fragment, null,
        h(FaceGrid, { faces: all.slice(0, more.shown), lang, ctx }),
        more.button(all.length))));
  }

  // Curator's best StashDB matches as cards, with 📌 and ✕; 🎲 shows others.
  function DiscoverMatches({ id, env, ctx }) {
    const lang = env.lang;
    const slot = useSlot();
    const box = Core.stashdbBox(env);
    const stasharr = useStasharr();
    const acts = useCardActions(lang);
    const more = useMore(id, lang);
    const [roll, setRoll] = useState(0);
    const page = Core.discoverPage(Core.rowSeed(ctx.day, id, 0), ctx.mix + roll);
    const { ref, state } = useModuleData(() => loadExpandScenes(box, "match", page, slot.size.more, slot.entry.filter), `${id}|${page}|${ctx.refresh}`);
    const all = acts.visible((state.data && state.data.cards) || []);
    if (waitingForExpand(ctx) || (state.status === "done" && !all.length)) return h(Empty, { id, innerRef: ref });
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, null), extra: h(Reroll, { lang, onClick: () => setRoll(roll + 1) }) },
      moduleBody(state, lang, box, () => h(React.Fragment, null,
        h(FitGrid, { className: "stashboard-tile" }, all.slice(0, more.shown).map((card) => h(BoxCard, { key: card.id, card, box, lang, stasharr, actions: acts.actions(card) }))),
        more.button(all.length))));
  }

  // Newest first: what came out on StashDB lately that fits you.
  function DiscoverFresh({ id, env, ctx }) {
    const lang = env.lang;
    const slot = useSlot();
    const box = Core.stashdbBox(env);
    const stasharr = useStasharr();
    const acts = useCardActions(lang);
    const more = useMore(id, lang);
    const { ref, state } = useModuleData(() => loadExpandScenes(box, "newest", 1, slot.size.more, slot.entry.filter), `${id}|${ctx.refresh}`);
    const all = acts.visible((state.data && state.data.cards) || []);
    if (waitingForExpand(ctx) || (state.status === "done" && !all.length)) return h(Empty, { id, innerRef: ref });
    const when = (card) => {
      const d = card.date ? new Date(`${card.date}T00:00:00`) : null;
      return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(lang, { day: "numeric", month: "short" }) : "–";
    };
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, null), extra: h("a", { href: `${box.site}/scenes`, ...EXTERNAL, className: "stashboard-view-all" }, `↗\uFE0E ${box.name}`) },
      moduleBody(state, lang, box, () => h(React.Fragment, null,
        h("div", { className: "stashboard-chart stashboard-fresh" },
          all.slice(0, more.shown).map((card) => h(ChartItem, { key: card.id, card, rank: when(card), box, lang, stasharr, actions: acts.actions(card) }))),
        more.button(all.length))));
  }

  // A scene you watched lately and what's like it, in the library and on
  // StashDB. 🎲 takes another one you watched.
  function DiscoverLike({ id, env, ctx }) {
    const lang = env.lang;
    const slot = useSlot();
    const box = Core.stashdbBox(env);
    const stasharr = useStasharr();
    const acts = useCardActions(lang);
    const more = useMore(id, lang);
    const [roll, setRoll] = useState(0);
    const seed = Core.rowSeed(ctx.day, id, ctx.mix + roll * 1000);
    const { ref, state } = useModuleData(() => loadLike(box, seed, slot.size.more), `${id}|${seed}|${ctx.refresh}`);
    const data = state.data || {};
    const cards = acts.visible(data.cards || []);
    const scenes = data.scenes || [];
    if (state.status === "done" && !data.source) return h(Empty, { id, innerRef: ref });
    const source = data.source;
    return h(Module, {
      id, innerRef: ref,
      title: titleOf(slot, env, source ? { name: Core.sceneTitle(source) } : null),
      extra: h(Reroll, { lang, onClick: () => setRoll(roll + 1) })
    },
      moduleBody(state, lang, box, () => {
        if (!scenes.length && !cards.length) return h(RowMessage, { text: Core.t(lang, "discover.like.none") });
        return h(React.Fragment, null,
          h("div", { className: "stashboard-like" },
            h("div", { className: "stashboard-like-source stashboard-scene", "data-scene": source.id },
              h(SceneThumb, { scene: source }),
              h(Link, { to: `/scenes/${source.id}`, className: "stashboard-scene-title", title: Core.sceneTitle(source) }, Core.sceneTitle(source))),
            h("div", { className: "stashboard-like-parts" },
              scenes.length
                ? h("div", { className: "stashboard-like-part", "data-part": "library" },
                  h("h3", { className: "stashboard-like-label" }, Core.t(lang, "discover.like.library")),
                  h(FitGrid, { className: "stashboard-tile" }, scenes.slice(0, more.shown).map((scene) => h(MiniScene, { key: scene.id, scene }))))
                : null,
              cards.length
                ? h("div", { className: "stashboard-like-part", "data-part": "stashdb" },
                  h("h3", { className: "stashboard-like-label" }, Core.t(lang, "discover.like.box")),
                  h(FitGrid, { className: "stashboard-tile" }, cards.slice(0, more.shown).map((card) => h(BoxCard, { key: card.id, card, box, lang, stasharr, compact: true, actions: acts.actions(card) }))))
                : null)),
          more.button(Math.max(scenes.length, cards.length)));
      }));
  }

  // Performer Hunt: everything of one performer on StashDB that you don't
  // have, best match first. Your favourites and radar performers to pick
  // from, anyone else by searching StashDB.
  function DiscoverHunt({ id, env, ctx }) {
    const lang = env.lang;
    const slot = useSlot();
    const box = Core.stashdbBox(env);
    const stasharr = useStasharr();
    const more = useMore(id, lang);
    const ref = useRef(null);
    const near = useNearScreen(ref);
    // Narrowed to a performer, it hunts just that one.
    const only = slot.entry.filter && slot.entry.filter.performer;
    const targetsState = useRowData(() => (only ? Promise.resolve([]) : loadHuntTargets(box)), `${id}|targets|${ctx.refresh}`, near);
    const targets = targetsState.data || [];
    const onlyId = only && Core.stashIdFor(only, box);
    const target = only
      ? (onlyId ? { id: onlyId, name: only.name, image: only.image_path || null } : null)
      : ctx.hunt || Core.seededPick(targets, Core.rowSeed(ctx.day, id, ctx.mix));
    const hunt = useRowData(() => loadHunt(box, target, ctx), `${id}|${target && target.id}|${ctx.refresh}`, near && !!target);
    const [query, setQuery] = useState("");
    const [found, setFound] = useState([]);
    useEffect(() => {
      const q = query.trim();
      if (q.length < 2) {
        setFound([]);
        return undefined;
      }
      let current = true;
      const timer = setTimeout(() => {
        searchStashdbPerformers(box, q).then((list) => current && setFound(list), (e) => console.warn(LOG, "StashDB performer search failed:", e.message));
      }, 350);
      return () => { current = false; clearTimeout(timer); };
    }, [query]);
    const choose = (t) => {
      setQuery("");
      setFound([]);
      ctx.setHunt(t);
    };
    const chips = target && !targets.some((t) => t.id === target.id) ? [target, ...targets] : targets;
    const cards = (hunt.data && hunt.data.cards) || [];
    let body;
    if (!target) body = targetsState.status === "done" ? h(RowMessage, { text: Core.t(lang, "discover.hunt.none") }) : h(Skeleton);
    else if (hunt.status === "error") body = h(RowMessage, { text: errorText(hunt.error, lang, box) });
    else if (hunt.status !== "done") body = h("div", { className: "stashboard-hunt-loading" }, h(Skeleton), h("p", { className: "stashboard-row-message" }, Core.t(lang, "discover.hunt.loading", { name: target.name })));
    else if (!cards.length) body = h(RowMessage, { text: Core.t(lang, "discover.hunt.empty", { name: target.name }) });
    else {
      body = h(React.Fragment, null,
        h(FitGrid, { className: "stashboard-tile" }, cards.slice(0, more.shown).map((card) => h(BoxCard, { key: card.id, card, box, lang, stasharr }))),
        more.button(cards.length));
    }
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, null) },
      only ? null : h("div", { className: "stashboard-hunt-bar" },
        h("div", { className: "stashboard-hunt-targets" },
          chips.map((t) => h("button", {
            key: t.id, type: "button", "data-target": t.id,
            className: `stashboard-hunt-target${target && t.id === target.id ? " is-on" : ""}`,
            "aria-pressed": !!target && t.id === target.id,
            onClick: () => choose(t)
          },
            h("span", { className: "stashboard-hunt-face" }, t.image ? h("img", { src: t.image, alt: "", loading: "lazy", referrerPolicy: "no-referrer", onError: hideBroken }) : null),
            t.name))),
        h("div", { className: "stashboard-hunt-search" },
          h("input", { type: "search", className: "form-control form-control-sm", placeholder: Core.t(lang, "discover.hunt.search"), "aria-label": Core.t(lang, "discover.hunt.search"), value: query, onChange: (e) => setQuery(e.target.value) }),
          found.length
            ? h("ul", { className: "stashboard-hunt-found" },
              found.map((f) => h("li", { key: f.id },
                h("button", { type: "button", onClick: () => choose({ id: f.id, name: f.name, image: f.image }) },
                  h("span", { className: "stashboard-hunt-face" }, f.image ? h("img", { src: f.image, alt: "", loading: "lazy", referrerPolicy: "no-referrer", onError: hideBroken }) : null),
                  h("span", null, f.name, f.disambiguation ? h("small", null, ` (${f.disambiguation})`) : null),
                  f.sceneCount != null ? h("small", { className: "stashboard-scene-meta" }, f.sceneCount) : null))))
            : null)),
      body);
  }

  // What you pinned with 📌, until you take it off again.
  function DiscoverShortlist({ id, env, ctx }) {
    const lang = env.lang;
    const slot = useSlot();
    const box = Core.stashdbBox(env);
    const stasharr = useStasharr();
    const acts = useCardActions(lang);
    const more = useMore(id, lang);
    const [version, setVersion] = useState(0);
    useEffect(() => {
      const changed = () => setVersion((v) => v + 1);
      window.addEventListener(SHORTLIST_EVENT, changed);
      return () => window.removeEventListener(SHORTLIST_EVENT, changed);
    }, []);
    const { ref, state } = useModuleData(() => loadShortlist(box, slot.size.more), `${id}|${version}|${ctx.refresh}`);
    const all = acts.visible((state.data && state.data.cards) || []).filter((c) => acts.shortlisted(c));
    if (state.status === "done" && !all.length) return h(Empty, { id, innerRef: ref });
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, null) },
      moduleBody(state, lang, box, () => h(React.Fragment, null,
        h(FitGrid, { className: "stashboard-tile" }, all.slice(0, more.shown).map((card) => h(BoxCard, { key: card.id, card, box, lang, stasharr, actions: acts.actions(card) }))),
        more.button(all.length))));
  }

  // Performers from your library like one of your favourites (Curator's
  // Similar), or like the one the module is narrowed to.
  function SimilarPerformers({ id, env, ctx }) {
    const lang = env.lang;
    const slot = useSlot();
    const [roll, setRoll] = useState(0);
    const seed = Core.rowSeed(ctx.day, id, ctx.mix + roll * 1000);
    const { ref, state } = useModuleData(() => loadSimilarPerformers(seed, slot.entry.filter, slot.size.count), `${id}|${seed}|${ctx.refresh}`);
    const data = state.data || {};
    const people = data.people || [];
    if (state.status === "done" && !data.source) return h(Empty, { id, innerRef: ref });
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, data.source || null), extra: slot.entry.filter ? null : h(Reroll, { lang, onClick: () => setRoll(roll + 1) }) },
      moduleBody(state, lang, null, () => (people.length
        ? h("div", { className: "stashboard-faces" }, people.map((p) => h("div", { key: p.id, className: "stashboard-face", "data-face": p.id },
          h(Link, { to: `/performers/${p.id}`, className: "stashboard-face-image" },
            p.image_path ? h("img", { src: p.image_path, alt: "", loading: "lazy", onError: hideBroken }) : h("span", { className: "stashboard-face-initial" }, p.name.slice(0, 1))),
          h(Link, { to: `/performers/${p.id}`, className: "stashboard-face-name", title: p.name }, p.name),
          h("div", { className: "stashboard-face-why" }, Core.t(lang, "similar.scenes", { count: p.scene_count })))))
        : h(RowMessage, { text: Core.t(lang, "similar.none") }))));
  }

  function History({ id, env, ctx }) {
    const lang = env.lang;
    const slot = useSlot();
    const { ref, state } = useModuleData(() => loadHistory(slot.size.count), `${id}|${ctx.refresh}`);
    if (state.status === "done" && !state.data.scenes.length) return h(Empty, { id, innerRef: ref });
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, null) },
      moduleBody(state, lang, null, (data) => h(FitGrid, { className: "stashboard-tile" }, data.scenes.map((scene) => h(MiniScene, {
        key: scene.id, scene, meta: Core.t(lang, "history.when", { when: Core.whenText(lang, data.shown[scene.id], ctx.now) })
      })))));
  }

  // On StashDB: performers like one of yours; 🏹 hunts their scenes.
  function DiscoverSimilarPerformers({ id, env, ctx }) {
    const lang = env.lang;
    const slot = useSlot();
    const box = Core.stashdbBox(env);
    const more = useMore(id, lang);
    const [roll, setRoll] = useState(0);
    const seed = Core.rowSeed(ctx.day, id, ctx.mix + roll * 1000);
    const { ref, state } = useModuleData(() => loadSimilarOnBox(box, seed, slot.entry.filter), `${id}|${seed}|${ctx.refresh}`);
    const data = state.data || {};
    const all = data.faces || [];
    if (waitingForExpand(ctx) || (state.status === "done" && !data.source)) return h(Empty, { id, innerRef: ref });
    return h(Module, { id, innerRef: ref, title: titleOf(slot, env, data.source || null), extra: slot.entry.filter ? null : h(Reroll, { lang, onClick: () => setRoll(roll + 1) }) },
      moduleBody(state, lang, box, () => (all.length
        ? h(React.Fragment, null, h(FaceGrid, { faces: all.slice(0, more.shown), lang, ctx }), more.button(Math.min(all.length, slot.size.more)))
        : h(RowMessage, { text: Core.t(lang, "similar.none") }))));
  }

  const DISCOVER_MODULES = {
    performers_like: DiscoverSimilarPerformers,
    pick: DiscoverPick, faces: DiscoverFaces, matches: DiscoverMatches, like: DiscoverLike,
    fresh: DiscoverFresh, hunt: DiscoverHunt, shortlist: DiscoverShortlist
  };

  function moduleFor(id, env, ctx, settings) {
    const row = Core.parseRowId(id);
    if (row.source === "teaser") return h(DiscoverTeaser, { env, ctx });
    if (row.source === "discover") return h(DISCOVER_MODULES[row.kind], { id, env, ctx });
    if (row.source === "spotlight") return h(Spotlight, { env, ctx });
    if (row.source === "radar") return h(RadarModule, { env, ctx, decisionDays: settings.radarDecisionDays });
    if (row.source === "bubbles") return h(Bubbles, { id, env, ctx });
    if (row.source === "box") return h(BoxModule, { id, env, ctx });
    if (row.source === "more") return h(row.kind === "history" ? History : SimilarPerformers, { id, env, ctx });
    if (row.source === "curator" && row.lane === "for_you") return h(TopFive, { id, env, ctx });
    const special = { continue: UpNext, tag_of_the_day: TagTile, studio_spotlight: StudioTile, rediscover: Memory, random: Surprise };
    if (row.source === "local" && special[row.kind]) return h(special[row.kind], { id, env, ctx });
    return h(SceneTile, { id, env, ctx });
  }

  /* ------------------------------------------------------------------ *
   * Slots: a module's place in the grid                                 *
   * ------------------------------------------------------------------ */

  // The grid's rows are this many pixels; a box takes as many as it's high
  // (plus the gap below it), so smaller boxes fit in beside a tall one.
  const ROW_UNIT = 4;

  function Slot({ entry, env, ctx, settings, span, editor, onEmpty }) {
    const height = entry.height || null;
    const ref = useRef(null);
    useLayoutEffect(() => {
      const el = ref.current;
      if (!el) return undefined;
      const place = () => {
        const gap = parseFloat(window.getComputedStyle(el).getPropertyValue("--stashboard-gap")) || 16;
        el.style.gridRowEnd = `span ${Math.max(1, Math.ceil((el.offsetHeight + gap) / ROW_UNIT))}`;
      };
      place();
      const observer = new ResizeObserver(place);
      observer.observe(el);
      return () => observer.disconnect();
    }, []);
    const [wide, setWide] = useState(false);
    const [empty, setEmptyState] = useState(false);
    const setEmpty = useCallback((value) => {
      setEmptyState(value);
      onEmpty(entry.id, value);
    }, [entry.id]);
    useEffect(() => () => onEmpty(entry.id, false), [entry.id]);
    const slot = { entry, lang: env.lang, size: Core.moduleSize(entry.id, entry), setEmpty, setWide };
    // Another count or filter is another module: it loads afresh.
    const key = `${ctx.mix}|${ctx.refresh}|${entry.count}|${JSON.stringify(entry.filter || null)}`;
    const dragged = editor && editor.drag && editor.drag.id === entry.id && editor.drag.moved ? " is-dragged" : "";
    // A module that opened up to the whole width (a performer's scenes)
    // isn't held to its height.
    const fixed = height && !(wide && !editor);
    const resizing = editor && editor.resizing && editor.resizing.ids.includes(entry.id) ? ` is-resizing-${editor.resizing.kind}` : "";
    return h("div", {
      ref,
      className: `stashboard-slot${empty ? " is-empty" : ""}${fixed ? " is-fixed" : ""}${dragged}${resizing}`,
      style: { "--span": wide && !editor ? 12 : span || entry.span, "--h": fixed ? `${height}px` : undefined },
      "data-slot": entry.id
    },
      editor ? h(EditBar, { entry, env, editor }) : null,
      h("div", { className: "stashboard-slot-body" },
        h(SlotContext.Provider, { value: slot },
          h(Boundary, { key, name: entry.id }, moduleFor(entry.id, env, { ...ctx, filter: entry.filter || null }, settings)))),
      editor && empty ? h("div", { className: "stashboard-slot-placeholder" }, Core.t(env.lang, "edit.empty")) : null,
      editor
        ? [-1, 1].map((side) => h("span", {
          key: side,
          className: `stashboard-resize is-${side < 0 ? "left" : "right"}`,
          title: Core.t(env.lang, "edit.resize"),
          "aria-hidden": true,
          onPointerDown: (e) => editor.startResize(e, entry, side)
        }))
        : null,
      editor
        ? h("span", {
          className: "stashboard-resize is-bottom",
          title: Core.t(env.lang, "edit.height"),
          "aria-hidden": true,
          onPointerDown: (e) => editor.startHeight(e, entry),
          onDoubleClick: () => editor.autoHeight(entry.id)
        })
        : null,
      editor && editor.resizing && editor.resizing.id === entry.id ? h("span", { className: "stashboard-resize-label", "aria-hidden": true }, editor.resizing.label) : null);
  }

  /* ------------------------------------------------------------------ *
   * Editing the page                                                    *
   * ------------------------------------------------------------------ */

  function EditBar({ entry, env, editor }) {
    const lang = env.lang;
    const title = Core.entryTitle(lang, entry, env, null);
    const theme = Core.moduleTheme(entry.id);
    const [lo, hi] = Core.countRange(entry.id);
    const step = hi > 40 ? 4 : 1;
    const banner = entry.id === "teaser";
    const button = (name, label, text, onClick, disabled) => h("button", {
      type: "button", className: `stashboard-edit-button is-${name}`, title: label, "aria-label": `${label}: ${title}`, disabled, onClick
    }, text);
    const stepper = (name, text, label, fewer, more, value, min, max, by) => h("span", { className: `stashboard-edit-stepper is-${name}` },
      button(`${name}-down`, Core.t(lang, fewer), "−", () => editor.update(entry.id, { [name]: Math.max(min, value - by) }), value <= min),
      h("span", { title: label }, text),
      button(`${name}-up`, Core.t(lang, more), "+", () => editor.update(entry.id, { [name]: Math.min(max, value + by) }), value >= max));
    return h("div", { className: "stashboard-edit-bar" },
      h("button", {
        type: "button", className: "stashboard-edit-drag", title: Core.t(lang, "edit.drag"),
        onPointerDown: (e) => editor.startDrag(e, entry.id, title)
      }, h("span", { "aria-hidden": true }, "⠿"), h("span", { className: "stashboard-edit-name" }, `${theme ? `${theme.icon} ` : ""}${title}`)),
      h("span", { className: "stashboard-edit-tools" },
        stepper("span", `↔ ${entry.span}/12`, Core.t(lang, "edit.width", { span: entry.span }), "edit.narrower", "edit.wider", entry.span, Core.minSpan(entry.id), 12, 1),
        h("span", { className: "stashboard-edit-stepper is-height" },
          button("height-down", Core.t(lang, "edit.lower"), "−", () => editor.stepHeight(entry.id, -1), editor.heightOf(entry.id) === Core.MIN_HEIGHT),
          h("span", { title: Core.t(lang, "edit.height") }, `↕ ${editor.heightOf(entry.id) || Core.t(lang, "edit.auto")}`),
          button("height-up", Core.t(lang, "edit.higher"), "+", () => editor.stepHeight(entry.id, 1), editor.heightOf(entry.id) === Core.MAX_HEIGHT)),
        lo < hi ? stepper("count", `# ${entry.count}`, Core.t(lang, "edit.entries", { count: entry.count }), "edit.fewer", "edit.more", entry.count, lo, hi, step) : null,
        button("earlier", Core.t(lang, "edit.earlier"), "←", () => editor.step(entry.id, -1)),
        button("later", Core.t(lang, "edit.later"), "→", () => editor.step(entry.id, 1)),
        banner ? null : button("tab", Core.t(lang, entry.tab === "library" ? "edit.toDiscover" : "edit.toHome"), Core.t(lang, entry.tab === "library" ? "edit.toDiscover" : "edit.toHome"),
          () => editor.move(entry.id, { tab: entry.tab === "library" ? "discover" : "library", id: null })),
        banner || entry.id === "spotlight" ? null : button("settings", Core.t(lang, "edit.settings"), "⚙", () => editor.settings(entry.id)),
        button("remove", Core.t(lang, "edit.remove"), "✕", () => editor.remove(entry.id))));
  }

  const TAB_ZONES = { home: "library", discover: "discover" };

  // What's under the pointer while a box is dragged: a place next to
  // another box, the end of the grid, or a tab. KEEP: nothing new (over the
  // dragged box itself, or between boxes), the place stays as it was.
  const KEEP = "keep";
  function dropTarget(x, y, draggedId) {
    const el = document.elementFromPoint(x, y);
    if (!el) return KEEP;
    const tab = el.closest(".stashboard-tabs [data-tab]");
    if (tab) return { tab: TAB_ZONES[tab.getAttribute("data-tab")], id: null, onTab: true };
    const grid = el.closest("[data-grid]");
    if (!grid) return null;
    const zone = grid.getAttribute("data-grid");
    const slot = el.closest("[data-slot]");
    if (!slot) {
      // Below the last box: at the end; in a gap between boxes: as it was.
      const slots = grid.querySelectorAll(":scope > [data-slot]");
      const last = slots[slots.length - 1];
      return !last || y > last.getBoundingClientRect().bottom ? { tab: zone, id: null } : KEEP;
    }
    const id = slot.getAttribute("data-slot");
    if (id === draggedId) return KEEP;
    const rect = slot.getBoundingClientRect();
    // A box as wide as the page has others above and below it, not beside.
    const full = rect.width > grid.clientWidth * 0.9;
    return { tab: zone, id, after: full ? y > rect.top + rect.height / 2 : x > rect.left + rect.width / 2 };
  }

  const SCROLL_EDGE = 70;
  const SNAP = 14;
  const SCROLL_STEP = 18;

  // Calls `move` with every pointer position until the button is let go
  // (`end(true)`) or the drag is called off (`end(false)`).
  function trackPointer(move, end) {
    const stop = (done) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      end(done);
    };
    const up = () => stop(true);
    const cancel = () => stop(false);
    const key = (e) => { if (e.key === "Escape") stop(false); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    return () => stop(false);
  }

  // Dragging boxes (mouse, pen and touch alike) and their edges. While a
  // box is dragged the page shows it where it would land (see Dashboard).
  function useDragging({ onDrop, onResize, onHeight }) {
    const [drag, setDrag] = useState(null);
    const [resizing, setResizing] = useState(null);
    const cancel = useRef(null);
    useEffect(() => () => { if (cancel.current) cancel.current(); }, []);

    const startDrag = (e, id, label) => {
      if (e.button > 0) return;
      e.preventDefault();
      const start = { x: e.clientX, y: e.clientY };
      let point = start;
      let moved = false;
      let current = { id, label, x: start.x, y: start.y, target: null, moved: false };
      const aim = () => {
        const found = moved ? dropTarget(point.x, point.y, id) : null;
        current = { ...current, x: point.x, y: point.y, moved, target: found === KEEP ? current.target : found };
        setDrag(current);
      };
      const scroll = setInterval(() => {
        const dy = !moved ? 0 : point.y < SCROLL_EDGE ? -SCROLL_STEP : point.y > window.innerHeight - SCROLL_EDGE ? SCROLL_STEP : 0;
        if (!dy || (current.target && current.target.onTab)) return;
        // Not while heading for the tabs: the page would scroll them away.
        const over = document.elementFromPoint(point.x, point.y);
        if (over && over.closest(".stashboard-toolbar")) return;
        window.scrollBy(0, dy);
        aim();
      }, 30);
      cancel.current = trackPointer((ev) => {
        point = { x: ev.clientX, y: ev.clientY };
        moved = moved || Math.abs(point.x - start.x) + Math.abs(point.y - start.y) > 6;
        aim();
      }, (done) => {
        clearInterval(scroll);
        cancel.current = null;
        setDrag(null);
        if (done && current.target) onDrop(id, current.target);
      });
      setDrag(current);
    };

    const startResize = (e, entry, side) => {
      if (e.button > 0) return;
      e.preventDefault();
      const grid = e.currentTarget.closest("[data-grid]");
      const width = grid.clientWidth;
      const gap = parseFloat(window.getComputedStyle(grid).columnGap) || 0;
      const x = e.clientX;
      const show = (span) => setResizing({ kind: "width", id: entry.id, ids: [entry.id], label: `↔ ${span}/12` });
      show(entry.span);
      cancel.current = trackPointer(
        (ev) => {
          const span = Core.spanAt(entry.id, entry.span, side * (ev.clientX - x), width, gap);
          show(span);
          onResize(entry.id, span);
        },
        (done) => {
          cancel.current = null;
          setResizing(null);
          if (!done) onResize(entry.id, entry.span);
        });
    };

    // The bottom edge: the box's height. It snaps to the bottom edges of
    // the boxes beside and above it, so a stack of small boxes can end
    // exactly where a tall one does. `before`: the height to go back to on
    // Escape.
    const startHeight = (e, entry, before) => {
      if (e.button > 0) return;
      e.preventDefault();
      const slot = e.currentTarget.closest("[data-slot]");
      const grid = slot.closest("[data-grid]");
      const body = slot.querySelector(".stashboard-slot-body");
      const from = body.getBoundingClientRect().height;
      const y = e.clientY;
      const show = (height, guide) => {
        const g = grid.getBoundingClientRect();
        setResizing({ kind: "height", id: entry.id, ids: [entry.id], label: `↕ ${height} px${guide == null ? "" : " ⟂"}`, guide: guide == null ? null : { y: guide, x: g.left, width: g.width } });
      };
      show(Core.heightOf(from), null);
      cancel.current = trackPointer(
        (ev) => {
          const top = body.getBoundingClientRect().top;
          const wanted = from + ev.clientY - y;
          // Bottom edges of the boxes that start no lower than this one.
          const edges = [...grid.querySelectorAll(":scope > [data-slot]")]
            .filter((el) => el !== slot && el.getBoundingClientRect().top <= top + 1)
            .map((el) => el.querySelector(".stashboard-slot-body").getBoundingClientRect().bottom);
          const near = edges.filter((b) => Math.abs(top + wanted - b) <= SNAP).sort((p, q) => Math.abs(top + wanted - p) - Math.abs(top + wanted - q))[0];
          const height = Core.heightOf(near == null ? wanted : near - top);
          show(height, near == null || Math.abs(top + height - near) > 2 ? null : near);
          onHeight(entry.id, height);
        },
        (done) => {
          cancel.current = null;
          setResizing(null);
          if (!done) onHeight(entry.id, before);
        });
    };

    return { drag, resizing, startDrag, startResize, startHeight };
  }

  // Looking up a tag, studio or performer to narrow a module to. For a
  // stash-box module only those linked to that box.
  const PICKER_QUERIES = {
    tag: { root: "findTags", list: "tags", type: "TagFilterType", arg: "tag_filter", fields: "id name" },
    studio: { root: "findStudios", list: "studios", type: "StudioFilterType", arg: "studio_filter", fields: "id name stash_ids { endpoint stash_id }" },
    performer: { root: "findPerformers", list: "performers", type: "PerformerFilterType", arg: "performer_filter", fields: "id name image_path stash_ids { endpoint stash_id }" }
  };

  async function searchEntities(kind, q, box) {
    const spec = PICKER_QUERIES[kind];
    const data = await stashQuery(
      `query StashboardPick($filter: FindFilterType, $f: ${spec.type}) { ${spec.root}(filter: $filter, ${spec.arg}: $f) { ${spec.list} { ${spec.fields} } } }`,
      { filter: { q, per_page: 12, sort: "name", direction: "ASC" }, f: box ? { stash_id_endpoint: { endpoint: box.endpoint, modifier: "NOT_NULL" } } : {} });
    return data[spec.root][spec.list];
  }

  function EntityPicker({ kind, box, lang, value, onChange }) {
    const [query, setQuery] = useState("");
    const [found, setFound] = useState(null);
    const [focus, setFocus] = useState(false);
    useEffect(() => {
      if (!focus) return undefined;
      let current = true;
      const timer = setTimeout(() => {
        searchEntities(kind, query.trim(), box).then(
          (list) => current && setFound(list),
          (e) => { console.warn(LOG, "Search failed:", e.message); if (current) setFound([]); });
      }, 250);
      return () => { current = false; clearTimeout(timer); };
    }, [query, focus]);
    const label = Core.t(lang, `edit.filter.${kind}`);
    return h("div", { className: "stashboard-picker", "data-picker": kind },
      h("span", { className: "stashboard-picker-label" }, label),
      value
        ? h("span", { className: "stashboard-picker-value" }, value.name,
          h("button", { type: "button", className: "stashboard-icon-button", title: Core.t(lang, "edit.filter.clear"), "aria-label": `${Core.t(lang, "edit.filter.clear")}: ${label}`, onClick: () => onChange(null) }, "✕"))
        : h("div", { className: "stashboard-picker-search" },
          h("input", { type: "search", className: "form-control form-control-sm", placeholder: Core.t(lang, "edit.filter.search"), "aria-label": label, value: query, onFocus: () => setFocus(true), onChange: (e) => setQuery(e.target.value) }),
          found
            ? (found.length
              ? h("ul", { className: "stashboard-picker-found" }, found.map((item) => h("li", { key: item.id },
                h("button", { type: "button", onClick: () => { setFound(null); setQuery(""); setFocus(false); onChange(item); } }, item.name))))
              : h("p", { className: "stashboard-picker-none" }, Core.t(lang, "edit.filter.none")))
            : null));
  }

  // A box's own title, and what it's narrowed to.
  function BoxSettings({ entry, env, onClose, onApply }) {
    const lang = env.lang;
    const [title, setTitle] = useState(entry.title || "");
    const [filter, setFilter] = useState(entry.filter || {});
    const kinds = Core.filterKinds(entry.id);
    const filterBox = Core.filterBox(entry.id, env);
    return h(Modal, { show: true, onHide: onClose, className: "stashboard-box-settings" },
      h(Modal.Header, { closeButton: true }, h(Modal.Title, null, Core.entryTitle(lang, entry, env, null))),
      h(Modal.Body, null,
        h(Form.Group, null,
          h(Form.Label, null, Core.t(lang, "edit.name")),
          h("input", { type: "text", className: "form-control stashboard-box-title", maxLength: 80, value: title, placeholder: Core.t(lang, "edit.name.hint"), onChange: (e) => setTitle(e.target.value) })),
        kinds.length ? h("h6", null, Core.t(lang, "edit.filter")) : null,
        kinds.length && filterBox ? h("p", { className: "text-muted" }, Core.t(lang, "edit.filter.box", { box: filterBox.name })) : null,
        kinds.map((kind) => h(EntityPicker, {
          key: kind, kind, box: filterBox, lang, value: filter[kind],
          onChange: (value) => setFilter((f) => ({ ...f, [kind]: value }))
        }))),
      h(Modal.Footer, null,
        h(Button, { variant: "secondary", onClick: onClose }, Core.t(lang, "action.cancel")),
        h(Button, { variant: "primary", className: "stashboard-box-apply", onClick: () => onApply({ title, filter }) }, Core.t(lang, "edit.done"))));
  }

  function groupOf(lang, id, env) {
    const row = Core.parseRowId(id);
    if (row.source === "curator" || row.source === "more") return Core.t(lang, "source.curator");
    if (row.source === "discover") return Core.t(lang, "source.discover");
    if (row.source === "radar") return Core.t(lang, "source.radar");
    if (row.source === "teaser") return Core.t(lang, "source.teaser");
    if (row.source === "box") {
      const box = env.boxes.find((b) => b.host === row.host);
      return Core.t(lang, "source.box", { box: box ? box.name : row.host });
    }
    return Core.t(lang, "source.local");
  }

  // Every kind of box there is, by source.
  function Catalog({ layout, env, onAdd, onClose }) {
    const lang = env.lang;
    const groups = new Map();
    for (const id of Core.availableRows(env)) {
      const name = groupOf(lang, id, env);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(id);
    }
    return h(Modal, { show: true, onHide: onClose, size: "lg", className: "stashboard-catalog", scrollable: true },
      h(Modal.Header, { closeButton: true }, h(Modal.Title, null, Core.t(lang, "edit.catalog"))),
      h(Modal.Body, null, [...groups].map(([name, ids]) => h(React.Fragment, { key: name },
        h("h6", null, name),
        h("ul", { className: "stashboard-catalog-list" }, ids.map((id) => {
          const theme = Core.moduleTheme(id);
          const there = layout.some((e) => e.on && Core.baseId(e.id) === id);
          const addable = Core.canAdd(layout, id);
          return h("li", { key: id, "data-kind": id },
            h("span", { className: "stashboard-catalog-icon", "aria-hidden": true }, theme ? theme.icon : "▣"),
            h("span", { className: "stashboard-catalog-text" },
              h("strong", null, Core.rowTitle(lang, id, env, null)),
              h("span", null, Core.rowDescription(lang, id))),
            there ? h("span", { className: "stashboard-catalog-on" }, Core.t(lang, "edit.catalog.on")) : null,
            addable
              ? h(Button, { variant: there ? "secondary" : "primary", size: "sm", onClick: () => onAdd(id) }, Core.t(lang, there ? "edit.catalog.again" : "edit.catalog.add"))
              : null);
        }))))));
  }

  function Notices() {
    return h("div", { className: "stashboard-notice" },
      h("p", null, "Copyright 2026 appeasing7597 — ", h("a", { href: "https://github.com/appeasing7597/stashboard", target: "_blank", rel: "noopener noreferrer" }, "github.com/appeasing7597/stashboard")),
      h("p", null, h("strong", null, "This software is vibecoded."), " It was written end to end by an AI (Claude) from natural-language prompts. No human wrote or reviewed the code by hand. It ships with automated tests but no warranty."),
      h("p", null, "Licensed under the GNU Affero General Public License v3.0 only. Includes Stash Curator — ",
        h("a", { href: "https://github.com/mrx-31415/stash-curator", target: "_blank", rel: "noopener noreferrer" }, "github.com/mrx-31415/stash-curator"),
        " — under the same license."));
  }

  /* ------------------------------------------------------------------ *
   * The dashboard                                                       *
   * ------------------------------------------------------------------ */

  // Stash's front page sets no title of its own, so the tab kept whatever
  // the last page (or a plugin) left there. Stashboard names it, the way
  // Stash's pages do ("Stashboard | Stash"), and gives it back on leaving.
  // The Stashboard mark (docs/logo/logo-on-dark.svg, text in currentColor), inline so no asset or CSP entry is needed.
  const STASHBOARD_LOGO = "<svg viewBox=\"0 0 333 64\" aria-hidden=\"true\" focusable=\"false\"><defs><linearGradient id=\"sb-bg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#2d3d4e\"/><stop offset=\"1\" stop-color=\"#1b2631\"/></linearGradient><linearGradient id=\"sb-fr\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#5bb3f2\"/><stop offset=\"1\" stop-color=\"#2a82cc\"/></linearGradient></defs><rect width=\"64\" height=\"64\" rx=\"16\" fill=\"url(#sb-bg)\"/><rect x=\"13\" y=\"19\" width=\"38\" height=\"26\" rx=\"6.5\" fill=\"#d94a97\" transform=\"rotate(-30 32 32)\"/><rect x=\"13\" y=\"19\" width=\"38\" height=\"26\" rx=\"6.5\" fill=\"#e0a526\" transform=\"rotate(-13 32 32)\"/><rect x=\"13\" y=\"19\" width=\"38\" height=\"26\" rx=\"6.5\" fill=\"url(#sb-fr)\" transform=\"rotate(6 32 32)\"/><g transform=\"rotate(6 32 32)\"><path d=\"M32 22.6c-4.6-2.6-9.6.6-9.6 5.8 0 5.6 4.3 9.8 9.6 10.4 5.3-.6 9.6-4.8 9.6-10.4 0-5.2-5-8.4-9.6-5.8z\" fill=\"#ff9d7a\"/><path d=\"M32 23.6c-1.7 4.4-1.7 9.6 0 14.6\" fill=\"none\" stroke=\"#e4624a\" stroke-width=\"1.4\" stroke-linecap=\"round\"/><path d=\"M32.6 22.4c.6-2.6 2.6-4.2 5.2-4.2-.2 2.6-2.2 4.4-5.2 4.2z\" fill=\"#5cc47a\"/></g><path d=\"M51 7l1.6 3.9 3.9 1.6-3.9 1.6L51 18l-1.6-3.9-3.9-1.6 3.9-1.6z\" fill=\"#e0a526\"/><path d=\"M12.5 16.2c-1.9-1.5-4.4.6-2.6 2.6l2.6 2.4 2.6-2.4c1.8-2 -.7-4.1-2.6-2.6z\" fill=\"#ff6b9a\" transform=\"rotate(-14 12.5 18)\"/><path d=\"M10 47l1 2.4 2.4 1-2.4 1L10 53.8l-1-2.4-2.4-1 2.4-1z\" fill=\"#7cc4f5\"/><path transform=\"translate(78 44)\" fill=\"currentColor\" d=\"M13.380623144531251 5.22Q9.96955810546875 5.22 6.911365356445312 4.030200805664062Q3.853172607421875 2.840401611328125 1.9445782470703123 0.40646013532366054Q0.03598388671875 -2.027481340680804 0.03598388671875 -5.6783935546875Q0.03598388671875 -8.89198974609375 1.4045782470703123 -10.684187622070311Q2.7731726074218748 -12.476385498046875 4.810762939453125 -13.196385498046876Q6.848353271484375 -13.916385498046875 8.7455419921875 -13.916385498046875Q6.927550048828125 -11.9783935546875 5.988554077148438 -9.838795166015625Q5.0495581054687495 -7.69919677734375 5.0495581054687495 -5.695442860921224Q5.0495581054687495 -3.5771887207031248 6.079156494140625 -1.7561846923828124Q7.1087548828125 0.0648193359375 9.188353271484374 1.195220947265625Q11.26795166015625 2.32562255859375 14.379299911370799 2.32562255859375Q17.071812821075696 2.32562255859375 19.644658490349265 1.3889591637436225Q22.21750415962283 0.4522957688934949 23.8629287155536 -1.3926472815688775Q25.508353271484374 -3.23759033203125 25.508353271484374 -6.01820614085478Q25.508353271484374 -8.509174469592523 24.128955688476562 -10.304988846124386Q22.74955810546875 -12.10080322265625 20.580562133789062 -13.521004028320313Q18.411566162109374 -14.941204833984374 15.992369384765624 -16.241405639648438Q13.573172607421874 -17.5416064453125 11.406454419161367 -19.036167471197587Q9.239736230900858 -20.530728497082674 7.858060864473867 -22.482808204361156Q6.4763854980468745 -24.434887911639635 6.4763854980468745 -27.18Q6.4763854980468745 -29.660401611328123 7.696184692382811 -32.44020080566406Q8.915983886718749 -35.22 11.185783081054687 -37.68Q13.455582275390624 -40.14 16.664979858398436 -41.67Q19.87437744140625 -43.199999999999996 23.813975830078125 -43.199999999999996Q27.749959716796873 -43.199999999999996 29.32795166015625 -41.470200805664064Q30.905943603515624 -39.740401611328124 30.905943603515624 -37.002008056640626Q30.905943603515624 -34.819963592843905 30.13971475569928 -32.30455122485603Q29.373485907882937 -29.789138856868153 28.270116367027406 -27.516175873746576Q27.166746826171874 -25.243212890625 26.1671484375 -23.643614501953124Q24.9287548828125 -23.923212890625 24.340160522460934 -24.652811279296873Q23.751566162109373 -25.382409667968748 23.751566162109373 -26.540401611328125Q23.751566162109373 -27.800401611328123 24.2794852977688 -29.381988803155405Q24.807404433428232 -30.963575994982687 25.4819677734375 -32.66231779361199Q26.156531113446768 -34.3610595922413 26.684450249106195 -35.97193543576908Q27.212369384765623 -37.58281127929688 27.212369384765623 -38.81984322684151Q27.212369384765623 -39.94441772460937 26.551766967773435 -40.575020141601556Q25.891164550781248 -41.205622558593745 23.95512469714201 -41.205622558593745Q21.111566162109373 -41.205622558593745 18.711566162109374 -39.92522094726562Q16.311566162109376 -38.6448193359375 14.537113509639617 -36.6679655456543Q12.762660857169857 -34.69111175537109 11.786711898311491 -32.513707580566404Q10.810762939453124 -30.33630340576172 10.810762939453124 -28.56Q10.810762939453124 -26.384064372356672 12.162122604782516 -24.82562399039591Q13.513482270111908 -23.26718360843515 15.650516159470016 -22.002788581561326Q17.787550048828123 -20.738393554687498 20.176746826171872 -19.468192749023437Q22.565943603515624 -18.197991943359373 24.702977492873732 -16.62888080968266Q26.84001138223184 -15.059769676005946 28.191371047561233 -12.917329474255048Q29.542730712890624 -10.774889272504149 29.542730712890624 -7.697017433369053Q29.542730712890624 -4.558795166015625 28.142931518554686 -2.1689959716796876Q26.74313232421875 0.22080322265625 24.37373474121094 1.8606024169921873Q22.004337158203125 3.5004016113281247 19.14534118652344 4.360200805664062Q16.28634521484375 5.22 13.380623144531251 5.22Z M38.69759033203125 2.76Q36.07799194335937 2.76 34.53959838867188 1.2204016113281249Q33.001204833984374 -0.31919677734375 33.001204833984374 -3.4175903320312497Q33.001204833984374 -5.938795166015625 33.9516064453125 -9.670200805664063Q34.902008056640625 -13.401606445312499 36.36240966796875 -17.362811279296874Q35.88120483398438 -17.482811279296875 35.32140563964844 -17.572811279296875Q34.7616064453125 -17.662811279296875 34.24200805664062 -17.882409667968748V-19.477188720703126Q35.038795166015625 -19.37759033203125 35.67899597167968 -19.31759033203125Q36.31919677734375 -19.25759033203125 37.04040161132812 -19.19759033203125Q38.30040161132813 -22.397991943359376 39.76020080566406 -25.3883935546875Q41.22 -28.378795166015625 42.66959838867187 -30.728995971679687Q44.119196777343745 -33.079196777343746 45.42899597167968 -34.44959838867187Q46.73879516601562 -35.82 47.71799194335937 -35.82Q48.27718872070312 -35.82 48.76618469238281 -35.41080322265625Q49.2551806640625 -35.0016064453125 49.2551806640625 -34.22281127929688Q49.2551806640625 -33.08401611328125 48.01497985839843 -30.833413696289064Q46.774779052734374 -28.582811279296873 44.95437744140625 -25.54140563964844Q43.13397583007813 -22.5 41.433574218749996 -19.01759033203125Q41.933975830078126 -19.01759033203125 42.44457824707031 -19.01759033203125Q42.955180664062496 -19.01759033203125 43.41598388671875 -19.01759033203125Q45.831566162109375 -19.01759033203125 47.9819677734375 -19.097389526367188Q50.132369384765624 -19.177188720703125 52.35236938476562 -19.417188720703123V-17.743212890625Q49.052369384765626 -17.422811279296873 46.34337341308594 -17.242811279296873Q43.63437744140625 -17.062811279296874 41.27759033203125 -17.023212890625Q41.07718872070313 -17.023212890625 40.886987915039064 -17.023212890625Q40.696787109375 -17.023212890625 40.49638549804688 -17.023212890625Q39.19558227539062 -14.001606445312499 38.25538146972656 -10.819799194335937Q37.3151806640625 -7.637991943359375 37.3151806640625 -4.616385498046875Q37.3151806640625 -2.115582275390625 38.0951806640625 -1.0649798583984373Q38.8751806640625 -0.01437744140625 40.59598388671875 -0.01437744140625Q43.636787109375 -0.01437744140625 46.73578308105469 -2.754578247070312Q49.834779052734376 -5.4947790527343745 52.154377441406254 -10.1951806640625L52.973975830078125 -9.5951806640625Q51.454779052734374 -6.116385498046875 49.18558227539062 -3.29759033203125Q46.91638549804687 -0.478795166015625 44.236787109375 1.1406024169921873Q41.557188720703124 2.76 38.69759033203125 2.76Z M53.776787109375 2.82Q51.83759033203125 2.82 50.42879516601562 1.5306024169921875Q49.019999999999996 0.24120483398437498 49.019999999999996 -2.357991943359375Q49.019999999999996 -4.4783935546875 49.98 -6.948594360351563Q50.94 -9.418795166015625 52.62 -11.828995971679689Q54.3 -14.23919677734375 56.44979919433594 -16.209598388671875Q58.59959838867187 -18.18 61.028995971679684 -19.38Q63.4583935546875 -20.58 65.87759033203125 -20.58Q68.37598388671874 -20.58 70.09437744140624 -19.290602416992186Q71.81277099609375 -18.001204833984374 71.81277099609375 -15.882008056640624Q71.81277099609375 -14.302811279296874 70.78497985839843 -13.64401611328125Q69.75718872070313 -12.985220947265624 68.27879516601563 -13.183212890624999Q68.39879516601562 -13.702811279296874 68.48879516601562 -14.253012084960936Q68.57879516601562 -14.803212890625 68.57879516601562 -15.36240966796875Q68.57879516601562 -16.623614501953124 68.03759033203124 -17.593815307617184Q67.49638549804688 -18.564016113281248 65.91598388671875 -18.564016113281248Q64.23598388671874 -18.564016113281248 62.49598388671875 -17.413815307617185Q60.75598388671875 -16.263614501953125 59.155783081054686 -14.392811279296875Q57.55558227539062 -12.522008056640624 56.29558227539062 -10.301405639648436Q55.035582275390624 -8.08080322265625 54.315582275390625 -5.94Q53.595582275390626 -3.79919677734375 53.595582275390626 -2.0987951660156248Q53.595582275390626 -0.03598388671875 55.057188720703124 -0.03598388671875Q56.43718872070312 -0.03598388671875 58.096787109375 -1.3655822753906248Q59.756385498046875 -2.6951806640625 61.466385498046876 -4.724979858398438Q63.17638549804687 -6.754779052734375 64.73638549804687 -8.894979858398438Q66.29638549804687 -11.0351806640625 67.456787109375 -12.637188720703124Q67.65718872070312 -12.95759033203125 67.87558227539063 -12.95759033203125Q68.15638549804687 -12.89759033203125 68.80558227539063 -12.697791137695312Q69.45477905273438 -12.497991943359375 69.99357421875 -12.118795166015625Q70.53236938476562 -11.739598388671874 70.53236938476562 -11.140803222656249Q70.53236938476562 -10.561204833984375 70.01216857910156 -9.631204833984375Q69.4919677734375 -8.701204833984375 68.81216857910155 -7.560602416992188Q68.13236938476562 -6.42 67.61216857910156 -5.269196777343749Q67.0919677734375 -4.1183935546875 67.0919677734375 -3.077991943359375Q67.0919677734375 -2.257188720703125 67.53236938476562 -1.50598388671875Q67.97277099609374 -0.754779052734375 68.97357421875 -0.754779052734375Q70.47477905273438 -0.754779052734375 73.09497985839843 -2.966385498046875Q75.7151806640625 -5.177991943359375 78.41518066406249 -10.155582275390625L79.37156616210937 -9.199196777343749Q77.99277099609375 -5.95919677734375 75.99297180175782 -3.4793975830078123Q73.99317260742187 -0.999598388671875 71.7629718017578 0.4002008056640624Q69.53277099609375 1.7999999999999998 67.29357421875 1.7999999999999998Q64.9151806640625 1.7999999999999998 63.766184692382815 0.32160644531249993Q62.617188720703126 -1.156787109375 62.53799194335937 -2.8751806640625Q62.53799194335937 -3.076787109375 62.5583935546875 -3.2693975830078124Q62.578795166015624 -3.462008056640625 62.59919677734375 -3.6648193359374996Q60.137991943359374 -0.58080322265625 58.087188720703125 1.119598388671875Q56.036385498046876 2.82 53.776787109375 2.82Z M83.8151806640625 3.06Q80.87638549804687 3.06 79.10759033203124 1.83Q77.33879516601561 0.6 76.58939758300781 -1.2593975830078123Q75.83999999999999 -3.118795166015625 75.83999999999999 -5.037590332031249Q75.83999999999999 -6.797991943359375 76.32 -7.757991943359375Q76.8 -8.717991943359374 77.50979919433593 -9.178192749023438Q78.21959838867187 -9.6383935546875 78.84959838867186 -9.878393554687499Q79.47959838867186 -10.118393554687499 79.75919677734375 -10.397991943359374Q81.36120483398437 -12.10080322265625 82.92060241699218 -14.201405639648437Q84.47999999999999 -16.302008056640624 85.61999999999999 -18.781204833984376V-19.422008056640625Q85.61999999999999 -21.76080322265625 86.40959838867187 -22.730401611328126Q87.19919677734374 -23.7 88.19759033203124 -23.7Q88.83598388671874 -23.7 89.13538146972655 -23.380803222656247Q89.43477905273437 -23.0616064453125 89.47437744140625 -22.642811279296875Q89.47437744140625 -22.303212890624998 89.31417663574217 -21.762008056640624Q89.15397583007811 -21.22080322265625 89.15397583007811 -20.319598388671874Q89.15397583007811 -18.4583935546875 89.99337341308592 -16.1483935546875Q90.83277099609374 -13.8383935546875 91.67216857910155 -11.268594360351562Q92.51156616210936 -8.698795166015625 92.51156616210936 -5.9783935546875Q92.51156616210936 -5.237991943359375 92.4413653564453 -4.586987915039062Q92.37116455078124 -3.9359838867187498 92.23076293945311 -3.3551806640625Q94.17236938476562 -3.7943774414062497 95.99277099609374 -5.363975830078124Q97.81317260742186 -6.93357421875 99.47397583007812 -10.1351806640625L100.13277099609374 -9.574779052734375Q98.99277099609374 -6.195582275390625 96.79196777343749 -4.247991943359375Q94.59116455078124 -2.300401611328125 91.77236938476561 -1.8408032226562498Q90.81236938476562 0.6599999999999999 88.66317260742187 1.8599999999999999Q86.51397583007812 3.06 83.8151806640625 3.06ZM83.57879516601562 0.6036145019531249Q84.61558227539062 0.6036145019531249 85.696787109375 0.04441772460937499Q86.77799194335937 -0.514779052734375 87.39839355468749 -1.9404016113281248Q84.91799194335937 -2.46 82.94819274902343 -3.8808032226562497Q80.97839355468749 -5.301606445312499 79.93919677734374 -6.762008056640624Q78.93598388671874 -6.622811279296875 78.93598388671874 -4.978795166015625Q78.93598388671874 -2.9375903320312498 80.12698791503905 -1.1669879150390625Q81.31799194335937 0.6036145019531249 83.57879516601562 0.6036145019531249ZM87.81718872070311 -3.454779052734375Q87.93718872070312 -3.9359838867187498 87.97738952636718 -4.536586303710937Q88.01759033203125 -5.137188720703125 88.01759033203125 -5.641204833984375Q87.97799194335937 -8.382008056640625 87.3077911376953 -11.073012084960936Q86.63759033203124 -13.764016113281249 86.03879516601562 -16.422008056640625Q84.85678710937499 -14.41919677734375 83.38618469238281 -12.289799194335938Q81.91558227539062 -10.160401611328124 80.61477905273436 -8.82Q81.55437744140625 -7.097991943359375 83.42457824707031 -5.576385498046875Q85.29477905273437 -4.054779052734375 87.81718872070311 -3.454779052734375Z M100.76040161132812 2.28Q99.50160644531249 2.28 98.9010040283203 0.2808032226562499Q98.30040161132811 -1.7183935546875 98.30040161132811 -4.316385498046875Q98.30040161132811 -7.117188720703124 99.24060241699217 -11.03759033203125Q100.18080322265624 -14.957991943359374 101.76060241699219 -19.2983935546875Q103.34040161132812 -23.638795166015623 105.29040161132812 -27.79919677734375Q107.24040161132811 -31.959598388671875 109.30020080566405 -35.359799194335935Q111.35999999999999 -38.76 113.2193975830078 -40.8Q115.07879516601561 -42.839999999999996 116.47799194335937 -42.839999999999996Q117.67678710937498 -42.839999999999996 118.26538146972655 -41.49060241699219Q118.85397583007811 -40.141204833984375 118.85397583007811 -38.743212890624996Q118.85397583007811 -37.10281127929687 118.10397583007811 -34.72261047363281Q117.35397583007811 -32.34240966796875 116.0339758300781 -29.632208862304687Q114.71397583007811 -26.922008056640625 112.95417663574217 -24.301807250976562Q111.19437744140623 -21.6816064453125 109.1345782470703 -19.511405639648437Q107.07477905273436 -17.341204833984374 104.89558227539061 -16.0416064453125Q104.13598388671873 -14.103614501953125 103.66558227539062 -12.201004028320312Q103.19518066406249 -10.2983935546875 102.99477905273437 -8.564979858398438Q102.79437744140624 -6.831566162109374 102.79437744140624 -5.290762939453125Q102.79437744140624 -4.8683532714843745 102.82437744140624 -4.487349243164062Q102.85437744140624 -4.10634521484375 102.87477905273437 -3.7655419921875Q103.31879516601562 -4.839598388671875 104.01180725097655 -6.615020141601562Q104.70481933593749 -8.39044189453125 105.70622497558593 -10.380040283203126Q106.70763061523436 -12.369638671875 108.05702819824218 -14.15642578125Q109.40642578125 -15.943212890624999 111.12361450195311 -17.07Q112.84080322265623 -18.196787109375 114.97558227539062 -18.196787109375Q116.89317260742186 -18.196787109375 117.98216857910155 -17.307590332031246Q119.07116455078125 -16.418393554687498 119.54096374511718 -15.109196777343747Q120.01076293945312 -13.799999999999999 120.01076293945312 -12.440401611328124Q120.01076293945312 -10.54080322265625 119.38076293945312 -8.840401611328124Q118.75076293945311 -7.14 118.11056213378905 -5.618995971679688Q117.470361328125 -4.097991943359375 117.470361328125 -2.716787109375Q117.470361328125 -1.59598388671875 117.96056213378905 -1.1351806640625Q118.45076293945311 -0.67437744140625 119.15156616210936 -0.67437744140625Q120.4919677734375 -0.67437744140625 122.24156616210936 -1.9943774414062498Q123.99116455078124 -3.3143774414062497 125.73056213378905 -5.50437744140625Q127.46995971679686 -7.69437744140625 128.70955810546874 -10.313975830078125L129.60835327148436 -9.39598388671875Q128.26915649414062 -6.416385498046875 126.42955810546874 -3.9473895263671874Q124.58995971679687 -1.4783935546875 122.390361328125 -0.019196777343750027Q120.19076293945312 1.44 117.69236938476561 1.44Q115.49397583007811 1.44 114.34497985839843 0.28080322265624996Q113.19598388671874 -0.8783935546875 113.19598388671874 -2.617188720703125Q113.19598388671874 -3.877188720703125 113.6561846923828 -5.417389526367187Q114.11638549804687 -6.957590332031249 114.54658630371092 -8.537991943359375Q114.97678710937498 -10.118393554687499 114.97678710937498 -11.439598388671875Q114.97678710937498 -12.920401611328124 114.33658630371093 -13.501204833984374Q113.69638549804687 -14.082008056640625 112.77598388671873 -14.082008056640625Q111.27598388671873 -14.082008056640625 110.07598388671875 -12.901807250976562Q108.87598388671874 -11.7216064453125 107.90578308105468 -9.851405639648437Q106.93558227539062 -7.981204833984375 106.08538146972654 -5.901004028320313Q105.23518066406248 -3.82080322265625 104.41558227539062 -1.9506024169921876Q103.59598388671874 -0.080401611328125 102.71698791503906 1.0997991943359373Q101.83799194335937 2.28 100.76040161132812 2.28ZM105.99236938476561 -19.371566162109374Q107.59317260742186 -20.731164550781248 109.08417663574218 -22.691967773437497Q110.57518066406249 -24.65277099609375 111.8561846923828 -26.80437744140625Q113.13718872070311 -28.955983886718748 114.11819274902342 -30.997791137695312Q115.09919677734374 -33.03959838867188 115.65959838867187 -34.681204833984374Q116.21999999999998 -36.32281127929687 116.25959838867186 -37.183212890625Q116.25959838867186 -37.3248193359375 116.23919677734374 -37.375220947265625Q116.21879516601561 -37.42562255859375 116.17799194335936 -37.46522094726562Q115.79759033203123 -37.46522094726562 114.586787109375 -35.934016113281245Q113.37598388671874 -34.40281127929688 111.79497985839842 -31.821004028320313Q110.21397583007811 -29.23919677734375 108.65337341308592 -25.996787109375Q107.09277099609373 -22.75437744140625 105.99236938476561 -19.371566162109374Z M133.3151806640625 4.38Q129.99718872070312 4.38 128.3087951660156 2.2806024169921875Q126.62040161132812 0.18120483398437498 126.62040161132812 -3.4571887207031247Q126.62040161132812 -6.41759033203125 127.64040161132812 -10.457991943359374Q128.66040161132813 -14.4983935546875 130.3404016113281 -18.928795166015625Q132.0204016113281 -23.359196777343747 134.0904016113281 -27.59939758300781Q136.16040161132813 -31.839598388671874 138.3 -35.28959838867188Q140.43959838867187 -38.73959838867187 142.33919677734374 -40.789799194335934Q144.23879516601562 -42.839999999999996 145.55759033203122 -42.839999999999996Q146.69638549804688 -42.839999999999996 147.24538146972657 -41.500803222656245Q147.79437744140625 -40.1616064453125 147.83397583007812 -38.82240966796875Q147.83397583007812 -37.14240966796875 147.11397583007812 -34.74240966796875Q146.39397583007812 -32.34240966796875 145.0739758300781 -29.632208862304687Q143.7539758300781 -26.922008056640625 142.0139758300781 -24.282008056640624Q140.27397583007811 -21.642008056640623 138.22437744140626 -19.47180725097656Q136.17477905273438 -17.301606445312498 133.9955822753906 -16.0416064453125Q133.59598388671873 -15.30240966796875 132.94558227539062 -13.331405639648438Q132.29518066406249 -11.360401611328125 131.76477905273435 -8.828995971679689Q131.23437744140625 -6.29759033203125 131.23437744140625 -3.817188720703125Q131.23437744140625 -1.396787109375 131.94477905273436 0.27240966796875Q132.6551806640625 1.9416064453125 134.41558227539062 1.9416064453125Q136.03678710937498 1.9416064453125 137.8571887207031 0.5118072509765625Q139.67759033203123 -0.917991943359375 140.81759033203124 -3.01919677734375Q138.59759033203125 -4.198795166015625 137.47799194335937 -6.368995971679687Q136.3583935546875 -8.539196777343749 136.3583935546875 -10.877991943359374Q136.3583935546875 -13.79759033203125 137.9177911376953 -15.577188720703123Q139.4771887207031 -17.356787109375 141.6755822753906 -17.356787109375Q143.53437744140624 -17.356787109375 144.71277099609375 -15.907188720703125Q145.89116455078124 -14.45759033203125 145.89116455078124 -11.52Q145.89116455078124 -9.698393554687499 145.41056213378906 -7.697389526367187Q144.92995971679687 -5.696385498046875 143.98915649414062 -3.75598388671875Q144.30955810546874 -3.735582275390625 144.5807629394531 -3.6953814697265623Q144.85196777343748 -3.6551806640624998 145.2323693847656 -3.6551806640624998Q147.35277099609374 -3.6551806640624998 148.83236938476563 -4.764578247070313Q150.3119677734375 -5.873975830078125 151.32176696777344 -7.423775024414063Q152.33156616210937 -8.97357421875 152.9519677734375 -10.27437744140625L153.79076293945312 -9.177590332031249Q152.22955810546875 -5.43357421875 149.99875488281248 -3.746987915039062Q147.76795166015623 -2.0604016113281247 144.65638549804686 -2.0604016113281247Q144.29518066406249 -2.0604016113281247 143.9141766357422 -2.08080322265625Q143.53317260742188 -2.101204833984375 143.1719677734375 -2.161204833984375Q141.5123693847656 0.55919677734375 139.06317260742185 2.469598388671875Q136.61397583007812 4.38 133.3151806640625 4.38ZM141.69477905273436 -4.7339758300781245Q142.2755822753906 -5.9951806640625 142.5761846923828 -7.327188720703125Q142.876787109375 -8.65919677734375 142.876787109375 -10.160401611328124Q142.876787109375 -12.299999999999999 142.34638549804686 -13.381204833984373Q141.81598388671875 -14.46240966796875 141.0551806640625 -14.46240966796875Q140.23437744140625 -14.46240966796875 139.62357421874998 -13.331405639648438Q139.01277099609374 -12.200401611328125 139.01277099609374 -10.577991943359375Q139.01277099609374 -9.195582275390624 139.59357421875 -7.474779052734375Q140.17437744140625 -5.753975830078125 141.69477905273436 -4.7339758300781245ZM134.9723693847656 -19.331967773437498Q136.53357421875 -20.691566162109375 138.00477905273436 -22.592971801757812Q139.47598388671875 -24.49437744140625 140.75698791503908 -26.606385498046876Q142.03799194335937 -28.7183935546875 143.0189959716797 -30.760200805664063Q144.0 -32.802008056640624 144.6 -34.46341369628906Q145.2 -36.124819335937495 145.27919677734374 -37.06441772460937Q145.27919677734374 -37.24562255859375 145.2587951660156 -37.335622558593755Q145.2383935546875 -37.42562255859375 145.19759033203124 -37.46522094726562Q144.67799194335936 -37.34642578125 143.40718872070312 -35.73542175292968Q142.13638549804688 -34.12441772460937 140.56558227539062 -31.512008056640624Q138.99477905273437 -28.899598388671873 137.49357421874998 -25.726787109374996Q135.99236938476562 -22.553975830078123 134.9723693847656 -19.331967773437498Z M155.52120483398437 1.92Q152.86200805664063 1.92 151.84140563964843 0.21120483398437495Q150.82080322265625 -1.49759033203125 150.82080322265625 -3.658795166015625Q150.82080322265625 -5.5583935546875 151.42080322265625 -7.558192749023437Q152.02080322265624 -9.557991943359374 153.05040161132814 -11.297991943359374Q154.08 -13.037991943359375 155.3495983886719 -14.098192749023436Q156.61919677734375 -15.1583935546875 157.91879516601563 -15.1583935546875Q158.29799194335936 -15.1583935546875 158.78638549804685 -15.028795166015625Q159.27477905273437 -14.89919677734375 159.5351806640625 -14.660401611328124Q158.8763854980469 -13.903212890625 158.1263854980469 -12.593413696289062Q157.3763854980469 -11.283614501953124 156.73618469238284 -9.752409667968749Q156.09598388671876 -8.221204833984375 155.70538146972655 -6.680401611328125Q155.31477905273437 -5.139598388671875 155.31477905273437 -3.920401611328125Q155.31477905273437 -2.516385498046875 155.8157830810547 -1.7261846923828124Q156.316787109375 -0.93598388671875 157.39558227539064 -0.93598388671875Q158.57638549804688 -0.93598388671875 160.21738952636719 -2.246385498046875Q161.8583935546875 -3.556787109375 163.38 -5.379598388671875Q161.5416064453125 -6.997188720703125 160.6710040283203 -9.128393554687499Q159.8004016113281 -11.259598388671874 159.8004016113281 -13.995582275390625Q159.8004016113281 -15.500401611328124 160.45080322265625 -17.161204833984375Q161.10120483398438 -18.822008056640623 162.4806024169922 -19.97100402832031Q163.86 -21.119999999999997 166.07638549804688 -21.119999999999997Q168.61558227539064 -21.119999999999997 169.5941766357422 -19.72080322265625Q170.57277099609374 -18.3216064453125 170.57277099609374 -16.3416064453125Q170.57277099609374 -14.08080322265625 169.4129718017578 -11.290200805664062Q168.25317260742187 -8.499598388671874 166.59236938476562 -5.9783935546875Q167.43477905273437 -5.536787109375 168.47638549804688 -5.536787109375Q169.396787109375 -5.536787109375 170.63638549804688 -5.946586303710937Q171.87598388671876 -6.356385498046874 173.0657830810547 -7.336184692382812Q174.25558227539062 -8.31598388671875 174.97558227539062 -9.975582275390625L175.93317260742188 -9.256787109374999Q174.65397583007814 -6.2783935546875 172.46397583007814 -4.949999999999999Q170.27397583007811 -3.6216064453124996 168.21477905273437 -3.6216064453124996Q167.43477905273437 -3.6216064453124996 166.6751806640625 -3.7716064453125Q165.91558227539062 -3.9216064453125 165.25558227539062 -4.182008056640625Q163.21558227539063 -1.68 160.64698791503906 0.12Q158.0783935546875 1.92 155.52120483398437 1.92ZM164.776787109375 -7.177188720703125Q166.23718872070313 -9.317991943359374 167.24698791503909 -11.728192749023437Q168.256787109375 -14.1383935546875 168.256787109375 -16.21919677734375Q168.256787109375 -17.7216064453125 167.80618469238283 -18.412811279296875Q167.35558227539062 -19.10401611328125 166.53598388671875 -19.10401611328125Q165.37558227539063 -19.10401611328125 164.1551806640625 -17.443212890625Q162.93477905273437 -15.78240966796875 162.93477905273437 -13.261204833984374Q162.93477905273437 -11.837991943359375 163.4051806640625 -10.048192749023437Q163.87558227539063 -8.2583935546875 164.776787109375 -7.177188720703125Z M176.896787109375 2.82Q174.95759033203123 2.82 173.54879516601562 1.5306024169921875Q172.14 0.24120483398437498 172.14 -2.357991943359375Q172.14 -4.4783935546875 173.1 -6.948594360351563Q174.06 -9.418795166015625 175.74 -11.828995971679689Q177.42 -14.23919677734375 179.56979919433593 -16.209598388671875Q181.71959838867187 -18.18 184.14899597167968 -19.38Q186.5783935546875 -20.58 188.99759033203125 -20.58Q191.49598388671873 -20.58 193.2143774414062 -19.290602416992186Q194.93277099609372 -18.001204833984374 194.93277099609372 -15.882008056640624Q194.93277099609372 -14.302811279296874 193.9049798583984 -13.64401611328125Q192.87718872070312 -12.985220947265624 191.39879516601562 -13.183212890624999Q191.51879516601562 -13.702811279296874 191.60879516601562 -14.253012084960936Q191.6987951660156 -14.803212890625 191.6987951660156 -15.36240966796875Q191.6987951660156 -16.623614501953124 191.15759033203125 -17.593815307617184Q190.61638549804687 -18.564016113281248 189.03598388671872 -18.564016113281248Q187.35598388671875 -18.564016113281248 185.61598388671874 -17.413815307617185Q183.87598388671873 -16.263614501953125 182.27578308105467 -14.392811279296875Q180.6755822753906 -12.522008056640624 179.4155822753906 -10.301405639648436Q178.1555822753906 -8.08080322265625 177.4355822753906 -5.94Q176.7155822753906 -3.79919677734375 176.7155822753906 -2.0987951660156248Q176.7155822753906 -0.03598388671875 178.1771887207031 -0.03598388671875Q179.55718872070312 -0.03598388671875 181.216787109375 -1.3655822753906248Q182.87638549804686 -2.6951806640625 184.58638549804687 -4.724979858398438Q186.29638549804687 -6.754779052734375 187.85638549804685 -8.894979858398438Q189.41638549804685 -11.0351806640625 190.57678710937498 -12.637188720703124Q190.77718872070312 -12.95759033203125 190.9955822753906 -12.95759033203125Q191.27638549804686 -12.89759033203125 191.9255822753906 -12.697791137695312Q192.57477905273436 -12.497991943359375 193.11357421875 -12.118795166015625Q193.65236938476562 -11.739598388671874 193.65236938476562 -11.140803222656249Q193.65236938476562 -10.561204833984375 193.13216857910157 -9.631204833984375Q192.6119677734375 -8.701204833984375 191.93216857910156 -7.560602416992188Q191.25236938476561 -6.42 190.73216857910154 -5.269196777343749Q190.2119677734375 -4.1183935546875 190.2119677734375 -3.077991943359375Q190.2119677734375 -2.257188720703125 190.65236938476562 -1.50598388671875Q191.09277099609375 -0.754779052734375 192.09357421874998 -0.754779052734375Q193.59477905273437 -0.754779052734375 196.2149798583984 -2.966385498046875Q198.83518066406248 -5.177991943359375 201.5351806640625 -10.155582275390625L202.49156616210936 -9.199196777343749Q201.11277099609373 -5.95919677734375 199.1129718017578 -3.4793975830078123Q197.11317260742186 -0.999598388671875 194.8829718017578 0.4002008056640624Q192.65277099609375 1.7999999999999998 190.41357421875 1.7999999999999998Q188.0351806640625 1.7999999999999998 186.8861846923828 0.32160644531249993Q185.7371887207031 -1.156787109375 185.65799194335938 -2.8751806640625Q185.65799194335938 -3.076787109375 185.6783935546875 -3.2693975830078124Q185.6987951660156 -3.462008056640625 185.71919677734374 -3.6648193359374996Q183.25799194335937 -0.58080322265625 181.20718872070313 1.119598388671875Q179.15638549804686 2.82 176.896787109375 2.82Z M211.01518066406248 1.56Q208.85638549804688 1.56 207.5477911376953 0.42060241699218753Q206.23919677734375 -0.718795166015625 206.23919677734375 -2.617188720703125Q206.23919677734375 -4.337991943359375 207.07919677734375 -6.2783935546875Q207.91919677734376 -8.218795166015624 208.76879516601562 -10.109397583007812Q209.6183935546875 -12.0 209.6183935546875 -13.480803222656249Q209.6183935546875 -15.044417724609374 208.64698791503906 -15.974417724609374Q207.6755822753906 -16.904417724609374 206.49598388671873 -17.56562255859375Q205.15558227539063 -14.184016113281249 203.55658630371096 -11.06341369628906Q201.95759033203126 -7.942811279296874 200.95799194335936 -6.243614501953124L200.1804016113281 -7.738795166015625Q201.0204016113281 -9.298795166015625 202.39020080566405 -12.219598388671875Q203.76 -15.140401611328125 205.04040161132812 -18.78240966796875Q204.44040161132813 -19.382409667968748 204.44040161132813 -20.341204833984374Q204.44040161132813 -21.982811279296875 205.42080322265625 -23.281204833984376Q206.40120483398437 -24.579598388671876 207.1583935546875 -24.579598388671876Q207.85799194335937 -24.579598388671876 208.10638549804688 -23.851204833984376Q208.3547790527344 -23.122811279296876 208.3547790527344 -22.822811279296875Q208.3547790527344 -22.522811279296874 208.06437744140624 -21.712208862304685Q207.77397583007811 -20.9016064453125 207.69477905273436 -20.602811279296873Q207.73437744140625 -19.8816064453125 208.70397583007812 -19.231204833984375Q209.67357421875 -18.58080322265625 210.91317260742187 -17.730602416992188Q212.15277099609375 -16.880401611328125 213.10257019042967 -15.630602416992186Q214.05236938476563 -14.38080322265625 214.05236938476563 -12.46080322265625Q214.05236938476563 -10.700401611328125 213.28257019042968 -8.879999999999999Q212.51277099609374 -7.0595983886718745 211.7429718017578 -5.458795166015625Q210.97317260742187 -3.857991943359375 210.97317260742187 -2.677188720703125Q210.97317260742187 -1.755582275390625 211.45377502441406 -1.4549798583984375Q211.93437744140624 -1.15437744140625 212.5751806640625 -1.15437744140625Q214.01518066406248 -1.15437744140625 215.56497985839843 -2.0345782470703124Q217.11477905273438 -2.914779052734375 218.59437744140627 -4.294779052734375Q220.07397583007813 -5.674779052734375 221.21397583007814 -7.204779052734375Q222.35397583007813 -8.734779052734375 222.93357421874998 -10.0151806640625L224.1491564941406 -9.0983935546875Q223.00915649414063 -6.538795166015625 220.91036132812502 -4.06919677734375Q218.8115661621094 -1.599598388671875 216.24297180175782 -0.019799194335937464Q213.67437744140625 1.56 211.01518066406248 1.56Z M225.57598388671875 1.7999999999999998Q224.47678710937498 1.7999999999999998 223.34759033203125 1.2504016113281249Q222.21839355468748 0.70080322265625 221.44919677734373 -0.478795166015625Q220.67999999999998 -1.6583935546875 220.67999999999998 -3.47759033203125Q220.67999999999998 -5.45759033203125 221.64 -7.91759033203125Q222.6 -10.37759033203125 224.23979919433594 -12.827389526367188Q225.87959838867187 -15.277188720703125 228.0389959716797 -17.327389526367188Q230.1983935546875 -19.37759033203125 232.59718872070312 -20.62738952636719Q234.99598388671873 -21.877188720703124 237.4139758300781 -21.877188720703124Q238.75317260742185 -21.877188720703124 239.50257019042965 -21.427188720703125Q240.25196777343749 -20.977188720703126 240.25196777343749 -19.977590332031248Q240.25196777343749 -19.697991943359373 240.16257019042968 -19.379397583007812Q240.07317260742187 -19.06080322265625 239.73598388671874 -18.781204833984376Q239.47558227539062 -19.182008056640623 238.88578308105468 -19.35240966796875Q238.29598388671874 -19.522811279296874 237.57477905273436 -19.522811279296874Q235.61518066406248 -19.522811279296874 233.80497985839844 -18.39240966796875Q231.99477905273437 -17.262008056640624 230.48457824707032 -15.471004028320312Q228.97437744140623 -13.68 227.8541766357422 -11.59919677734375Q226.73397583007812 -9.5183935546875 226.12377502441404 -7.587590332031249Q225.51357421875 -5.656787109375 225.51357421875 -4.276787109375Q225.51357421875 -3.075582275390625 226.03437744140624 -2.3549798583984374Q226.55518066406248 -1.63437744140625 227.51518066406248 -1.63437744140625Q229.1351806640625 -1.63437744140625 231.4055822753906 -3.5753814697265622Q233.67598388671874 -5.5163854980468745 236.0561846923828 -9.137389526367187Q238.43638549804686 -12.7583935546875 240.35638549804685 -17.738393554687498Q241.67638549804687 -21.178795166015625 243.10618469238278 -24.75899597167969Q244.53598388671872 -28.339196777343748 245.97598388671872 -31.64939758300781Q247.41598388671872 -34.95959838867187 248.8055822753906 -37.54979919433593Q250.1951806640625 -40.14 251.46477905273434 -41.67Q252.73437744140622 -43.199999999999996 253.77357421874999 -43.199999999999996Q254.37236938476562 -43.199999999999996 254.8313653564453 -42.73080322265625Q255.290361328125 -42.261606445312495 255.290361328125 -41.54281127929687Q255.290361328125 -40.543212890625 254.300361328125 -38.272811279296874Q253.310361328125 -36.00240966796875 251.75995971679686 -32.85180725097656Q250.20955810546874 -29.701204833984374 248.4497589111328 -26.02020080566406Q246.68995971679686 -22.339196777343748 245.13955810546872 -18.49859436035156Q243.5891564941406 -14.657991943359374 242.59915649414063 -10.9883935546875Q241.60915649414062 -7.318795166015625 241.60915649414062 -4.160401611328125Q241.60915649414062 -2.638795166015625 241.84855407714844 -2.0165863037109375Q242.08795166015625 -1.39437744140625 242.870361328125 -1.39437744140625Q244.16995971679685 -1.39437744140625 245.810361328125 -2.434779052734375Q247.4507629394531 -3.4751806640625 249.13076293945312 -5.474979858398438Q250.8107629394531 -7.474779052734375 252.14995971679687 -10.27437744140625L253.1471484375 -9.457188720703124Q251.88835327148436 -6.238795166015625 249.86875488281248 -3.7493975830078123Q247.8491564941406 -1.26 245.5397589111328 0.15000000000000002Q243.23036132812499 1.56 241.0319677734375 1.56Q238.65357421874998 1.56 237.72417663574217 0.030602416992187575Q236.79477905273436 -1.498795166015625 236.79477905273436 -3.4151806640625Q236.79477905273436 -4.395582275390625 236.99578308105467 -5.620200805664062Q237.19678710937498 -6.844819335937499 237.49919677734374 -8.17204833984375Q235.61879516601562 -5.3088354492187495 233.51819274902343 -3.0360241699218746Q231.41759033203124 -0.763212890625 229.40698791503905 0.5183935546874999Q227.39638549804687 1.7999999999999998 225.57598388671875 1.7999999999999998Z\"/></svg>";
  const TAB_TITLE = "Stashboard";

  function useTabTitle() {
    useEffect(() => {
      const before = document.title;
      const site = (before.split(" | ").pop() || "Stash").trim() || "Stash";
      const title = `${TAB_TITLE} | ${site}`;
      document.title = title;
      // Stash's pages set theirs through react-helmet when they mount; keep
      // ours while the dashboard is up, in case something resets it.
      const observer = new MutationObserver(() => {
        if (document.title !== title && document.title.split(" | ").length <= 1) document.title = title;
      });
      const head = document.querySelector("title");
      if (head) observer.observe(head, { childList: true });
      return () => {
        observer.disconnect();
        if (document.title === title) document.title = before;
      };
    }, []);
  }

  const MIX_KEY = "stashboard:mix";

  // While Curator still builds its StashDB catalogue, say so (once), with a
  // button to start that.
  function ExpandNotice({ lang }) {
    const [started, setStarted] = useState(false);
    const [error, setError] = useState(null);
    const start = () => startExpandRefresh().then(() => setStarted(true), (e) => setError(e));
    return h("p", { className: "stashboard-notice-bar stashboard-expand-building", role: "status" },
      Core.t(lang, "discover.notReady"), " ",
      started
        ? Core.t(lang, "discover.building")
        : h(Button, { variant: "primary", size: "sm", onClick: start, className: "stashboard-expand-build" }, Core.t(lang, "discover.build")),
      error ? ` ${errorText(error, lang, null)}` : null);
  }

  // On top of the Discover tab: what it is.
  function DiscoverIntro({ lang }) {
    return h("header", { className: "stashboard-discover-head" },
      h("div", null,
        h("h2", { className: "stashboard-discover-title" }, Core.t(lang, "zone.discover")),
        h("p", { className: "stashboard-discover-sub" }, Core.t(lang, "zone.discover.sub"))));
  }

  // At the end of the start page: a window into the Discover tab.
  function DiscoverTeaser({ env, ctx }) {
    const lang = env.lang;
    const box = Core.stashdbBox(env);
    const { entry } = useSlot();
    const ref = useRef(null);
    const near = useNearScreen(ref);
    const state = useRowData(() => (box ? loadExpandScenes(box, "match", 1, 12) : Promise.resolve({ cards: [] })), `teaser|${ctx.refresh}`, near);
    const cards = ((state.data && state.data.cards) || []).filter((c) => c.image).slice(0, 5);
    return h(Link, { to: `/${Core.tabSearch("", "discover")}`, innerRef: ref, className: "stashboard-teaser", "data-row": "teaser", "data-zone": "discover-teaser" },
      h("span", { className: "stashboard-teaser-art", "aria-hidden": true },
        cards.map((c) => h("img", { key: c.id, src: c.image, alt: "", loading: "lazy", referrerPolicy: "no-referrer", onError: hideBroken }))),
      h("span", { className: "stashboard-teaser-text" },
        h("span", { className: "stashboard-teaser-title" }, entry.title || Core.t(lang, "zone.discover")),
        h("span", { className: "stashboard-teaser-sub" }, Core.t(lang, "discover.teaser")),
        h("span", { className: "stashboard-teaser-cta" }, Core.t(lang, "discover.teaser.open"), h(Icon, { name: "arrow" }))));
  }

  function Dashboard({ onSettings, tab }) {
    const history = useHistory();
    const [state, setState] = useState(null);
    const [failed, setFailed] = useState(null);
    const [mix, setMix] = useState(() => sessionNumber(MIX_KEY));
    const [refresh, setRefresh] = useState(0);
    // While editing, the layout being worked on.
    const [draft, setDraft] = useState(null);
    const [catalog, setCatalog] = useState(false);
    const [configuring, setConfiguring] = useState(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState(null);
    const [empties, setEmpties] = useState(() => new Set());
    const reveal = useRef(null);
    const onEmpty = useCallback((id, empty) => setEmpties((before) => {
      if (before.has(id) === empty) return before;
      const next = new Set(before);
      if (empty) next.add(id);
      else next.delete(id);
      return next;
    }), []);
    const change = useCallback((fn) => setDraft((layout) => layout && fn(layout)), []);
    const dragging = useDragging({
      onDrop: (id, target) => change((layout) => Core.moveEntry(layout, id, target.tab, target.id, target.after)),
      onResize: (id, span) => change((layout) => (layout.some((e) => e.id === id && e.span !== span) ? Core.updateEntry(layout, id, { span }) : layout)),
      onHeight: (id, height) => change((layout) => (layout.some((e) => e.id === id && (e.height || null) !== height)
        ? Core.updateEntry(layout, id, { height })
        : layout))
    });
    // Where the boxes were at the last render, to slide them to their new
    // places when the order changes (a drag's preview, ←/→, a drop).
    const places = useRef({ order: "", rects: new Map() });
    useLayoutEffect(() => {
      const slots = [...document.querySelectorAll(".stashboard-grid > [data-slot]")];
      const order = slots.map((el) => el.getAttribute("data-slot")).join("|");
      const rects = new Map(slots.map((el) => {
        const r = el.getBoundingClientRect();
        return [el.getAttribute("data-slot"), { x: r.left + window.scrollX, y: r.top + window.scrollY }];
      }));
      const before = places.current;
      places.current = { order, rects };
      if (draft === null || order === before.order || !before.order) return;
      const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduce) return;
      for (const el of slots) {
        const was = before.rects.get(el.getAttribute("data-slot"));
        const now = rects.get(el.getAttribute("data-slot"));
        if (!was || !el.animate) continue;
        const dx = was.x - now.x;
        const dy = was.y - now.y;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 200, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" });
      }
    });
    const [hunt, setHunt] = useState(null);
    const scrollToHunt = useRef(null);

    const reload = useCallback(() => {
      loadEnvironment().then((loaded) => {
        setState(loaded);
        onSettings(loaded.settings);
      }, (e) => {
        console.error(LOG, "Couldn't load Stashboard's settings:", e);
        setFailed(e);
        onSettings(null);
      });
    }, []);
    useEffect(reload, []);
    useTabTitle();

    const editing = draft !== null;
    // While a box is dragged, the page as it would be if let go there.
    const aimed = dragging.drag && dragging.drag.target && !dragging.drag.target.onTab ? dragging.drag : null;
    const layout = aimed && draft
      ? Core.moveEntry(draft, aimed.id, aimed.target.tab, aimed.target.id, aimed.target.after)
      : draft || (state && state.layout);
    const tabs = state ? Core.tabEntries(layout, state.env) : { library: [], discover: [] };
    const hasDiscover = editing || tabs.discover.length > 0;
    const shownTab = hasDiscover ? tab : "home";
    const entries = tabs[TAB_ZONES[shownTab]];
    const usesExpand = entries.some((e) => e.id.startsWith("discover:"));
    const expand = useRowData(expandStatus, `expand|${refresh}`, usesExpand);
    useEffect(() => {
      if (!scrollToHunt.current && !reveal.current) return;
      const selector = scrollToHunt.current ? `[data-slot="${scrollToHunt.current}"]` : `[data-slot="${reveal.current}"]`;
      const el = document.querySelector(selector);
      if (!el) return;
      scrollToHunt.current = null;
      reveal.current = null;
      if (el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    if (failed) return null;
    if (!state) return h("div", { className: "stashboard stashboard-loading", "aria-busy": true });

    const { env, settings } = state;
    const lang = env.lang;
    const now = Date.now();
    const openTab = (next) => history.push(`/${Core.tabSearch("", next)}`);
    const ctx = {
      day: Core.dayKey(new Date(now)),
      now,
      mix,
      refresh,
      hideOwned: settings.hideOwned,
      cacheHours: settings.cacheHours,
      watchedPercent: settings.watchedPercent,
      expand: expand.data,
      hunt,
      setHunt,
      huntFor: null
    };
    // From anywhere: hunt for this performer in the Performer Hunt that
    // isn't narrowed to one, wherever it is.
    const huntBox = [...tabs.library, ...tabs.discover].find((e) => Core.baseId(e.id) === "discover:hunt" && !e.filter);
    if (huntBox) {
      ctx.huntFor = (target) => {
        setHunt(target);
        scrollToHunt.current = huntBox.id;
        const home = huntBox.tab === "discover" ? "discover" : "home";
        if (shownTab !== home) openTab(home);
      };
    }

    const newMix = () => {
      setMix(mix + 1);
      setSessionNumber(MIX_KEY, mix + 1);
    };
    const refreshAll = () => {
      Core.cacheClear(storage());
      setRefresh(refresh + 1);
    };
    const save = async () => {
      setSaving(true);
      try {
        await saveSettings(state.raw, { modules: Core.serializeLayout(draft) });
        setState({ ...state, layout: draft });
        setDraft(null);
        reload();
      } catch (e) {
        console.error(LOG, "Couldn't save the layout:", e);
        setSaveError(e);
      } finally {
        setSaving(false);
      }
    };
    const startEditing = () => {
      setSaveError(null);
      setDraft(state.layout.map((e) => ({ ...e })));
    };
    const measured = (id) => {
      const el = document.querySelector(`[data-slot="${id}"] > .stashboard-slot-body`);
      return el ? el.getBoundingClientRect().height : Core.MIN_HEIGHT;
    };
    const editor = editing
      ? {
        drag: dragging.drag,
        resizing: dragging.resizing,
        startDrag: dragging.startDrag,
        startResize: dragging.startResize,
        startHeight: (e, entry) => dragging.startHeight(e, entry, entry.height || null),
        heightOf: (id) => (draft.find((x) => x.id === id) || {}).height || null,
        autoHeight: (id) => change((l) => Core.updateEntry(l, id, { height: null })),
        stepHeight: (id, dir) => {
          const own = (draft.find((x) => x.id === id) || {}).height;
          const from = own || measured(id);
          change((l) => Core.updateEntry(l, id, { height: Math.round(from / 40 + dir) * 40 }));
        },
        update: (id, changes) => change((l) => Core.updateEntry(l, id, changes)),
        step: (id, dir) => change((l) => Core.stepEntry(l, id, dir, env)),
        move: (id, target) => change((l) => Core.moveEntry(l, id, target.tab, target.id, target.after)),
        remove: (id) => change((l) => Core.removeEntry(l, id)),
        settings: setConfiguring
      }
      : null;
    const add = (kind) => {
      const added = Core.addEntry(draft, kind, kind === "teaser" ? "library" : TAB_ZONES[shownTab]);
      setCatalog(false);
      if (!added.id) return;
      reveal.current = added.id;
      setDraft(added.layout);
    };

    const spans = editing ? new Map() : Core.shownSpans(entries, empties);
    const grid = (zone) => h("div", { className: "stashboard-grid", "data-grid": zone, "data-zone": zone === "library" ? "library" : undefined },
      entries.map((entry) => h(Slot, { key: entry.id, entry, env, ctx, settings, span: spans.get(entry.id), editor, onEmpty })),
      editing && !entries.length ? h("p", { className: "stashboard-grid-hint" }, Core.t(lang, "edit.noBoxes")) : null);
    const dropTab = dragging.drag && dragging.drag.target && dragging.drag.target.onTab ? dragging.drag.target.tab : null;
    const tabButton = (name) => h(Link, {
      to: `/${Core.tabSearch("", name)}`,
      className: `stashboard-tab${shownTab === name ? " is-on" : ""}${dropTab === TAB_ZONES[name] ? " is-drop" : ""}`,
      "data-tab": name,
      draggable: false,
      "aria-current": shownTab === name ? "page" : undefined
    }, h(Icon, { name: name === "home" ? "home" : "compass" }), Core.t(lang, `tab.${name}`));
    // The toolbar's buttons: an icon and a label (only the icon on phones,
    // the label then stays for screen readers and as the tooltip).
    const toolButton = ({ icon, label, title, className, onClick }) => h(Button, {
      variant: "secondary", size: "sm", onClick, title: title || label, className: `stashboard-tool ${className}`
    }, h(Icon, { name: icon }), h("span", { className: "stashboard-tool-label" }, label));
    const discovering = shownTab === "discover";
    const building = usesExpand && expand.data === "building";

    const hints = [];
    if (!env.boxes.length && !env.disableExternal) hints.push(Core.t(lang, "customise.noBoxes"));
    if (env.unsupported.length) hints.push(Core.t(lang, "customise.unsupported", { known: Core.KNOWN_BOXES.map((b) => b.name).join(", "), names: env.unsupported.join(", ") }));
    const configured = configuring && editing ? draft.find((e) => e.id === configuring) : null;

    return h("div", { className: `stashboard is-${shownTab}${editing ? " is-editing" : ""}${dragging.drag ? " is-dragging" : ""}${dragging.resizing ? ` is-resizing-${dragging.resizing.kind}` : ""}` },
      h("div", { className: "stashboard-toolbar" },
        h("span", { className: "stashboard-brand", role: "img", "aria-label": "Stashboard" },
          h("span", { className: "stashboard-logo", dangerouslySetInnerHTML: { __html: STASHBOARD_LOGO } })),
        hasDiscover ? h("nav", { className: "stashboard-tabs", "aria-label": TAB_TITLE }, tabButton("home"), tabButton("discover")) : null,
        editing
          ? h("span", { className: "stashboard-toolbar-actions" },
            h(Button, { variant: "success", size: "sm", onClick: () => setCatalog(true), className: "stashboard-add" }, Core.t(lang, "edit.add")),
            h(Button, { variant: "outline-secondary", size: "sm", onClick: () => setDraft(Core.defaultLayout(env)), className: "stashboard-reset" }, Core.t(lang, "action.reset")),
            h(Button, { variant: "secondary", size: "sm", onClick: () => setDraft(null), className: "stashboard-cancel" }, Core.t(lang, "action.cancel")),
            h(Button, { variant: "primary", size: "sm", disabled: saving, onClick: save, className: "stashboard-save" }, Core.t(lang, "action.save")))
          : h("span", { className: "stashboard-toolbar-actions" },
            toolButton({ icon: "shuffle", className: "stashboard-mix", onClick: newMix,
              label: Core.t(lang, discovering ? "discover.shuffle" : "action.mix"),
              title: discovering ? Core.t(lang, "discover.shuffle.title") : Core.t(lang, "action.mix") }),
            toolButton({ icon: "refresh", className: "stashboard-refresh", onClick: refreshAll, label: Core.t(lang, "action.refresh") }),
            toolButton({ icon: "sliders", className: "stashboard-customise-open", onClick: startEditing, label: Core.t(lang, "action.customise") }))),
      editing
        ? h("div", { className: "stashboard-edit-intro" },
          h("p", null, h("strong", null, Core.t(lang, "edit.title")), " — ", Core.t(lang, "edit.hint")),
          hints.map((text, i) => h("p", { key: i, className: "stashboard-customise-hint" }, text)),
          saveError ? h("p", { className: "stashboard-notice-bar", role: "alert" }, errorText(saveError, lang, null)) : null)
        : null,
      env.oldCurator ? h("p", { className: "stashboard-notice-bar", role: "status" }, Core.t(lang, "notice.oldCurator")) : null,
      discovering
        ? h("section", { className: "stashboard-discover", "data-zone": "discover" },
          h(DiscoverIntro, { lang }),
          building ? h(ExpandNotice, { lang }) : null,
          grid("discover"))
        : h(React.Fragment, null,
          building ? h(ExpandNotice, { lang }) : null,
          grid("library")),
      editing ? h(Notices) : null,
      dragging.resizing && dragging.resizing.guide
        ? h("div", { className: "stashboard-snap-guide", style: { top: dragging.resizing.guide.y, left: dragging.resizing.guide.x, width: dragging.resizing.guide.width }, "aria-hidden": true })
        : null,
      dragging.drag && dragging.drag.moved ? h("div", { className: "stashboard-drag-ghost", style: { left: dragging.drag.x, top: dragging.drag.y }, "aria-hidden": true }, dragging.drag.label) : null,
      catalog && editing ? h(Catalog, { layout: draft, env, onAdd: add, onClose: () => setCatalog(false) }) : null,
      configured
        ? h(BoxSettings, {
          entry: configured, env, onClose: () => setConfiguring(null),
          onApply: (changes) => {
            change((l) => Core.updateEntry(l, configured.id, changes));
            setConfiguring(null);
          }
        })
        : null);
  }

  // Stash's own front page, rendered as its own component so its hooks
  // live in their own fiber.
  function NativeFrontPage({ render, args }) {
    return render(...args);
  }

  // Shows Stash's own rows below the dashboard (not under Discover) unless
  // switched off. They wait for the settings, so they don't flash up before
  // the dashboard; if Stashboard fails, they show.
  function FrontPage({ args, render }) {
    const location = useLocation();
    const [showNative, setShowNative] = useState(false);
    const onSettings = useCallback((settings) => setShowNative(!settings || !settings.hideNativeRows), []);
    const failed = useCallback(() => setShowNative(true), []);
    const tab = Core.tabOf(location.search);
    return h("div", { className: "recommendations-container stashboard-front" },
      h(Boundary, { name: "dashboard", fallback: null, onError: failed }, h(Dashboard, { onSettings, tab })),
      showNative && tab !== "discover" ? h("div", { className: "stashboard-native" }, h(NativeFrontPage, { render, args })) : null);
  }

  // 📡 on every performer card (scene pages, performer lists) and on the
  // performer page, next to Stash's own controls.
  Api.patch.after("PerformerCard.Overlays", function (...args) {
    const result = args[args.length - 1];
    return h(React.Fragment, null, result,
      h(Boundary, { name: "radar on a card" }, h(RadarToggle, { performer: args[0] && args[0].performer, variant: "card" })));
  });

  Api.patch.after("PerformerDetailsPanel", function (...args) {
    const result = args[args.length - 1];
    return h(React.Fragment, null,
      h(Boundary, { name: "radar on the performer page" }, h(RadarToggle, { performer: args[0] && args[0].performer, variant: "page" })),
      result);
  });

  Api.patch.instead("FrontPage", function (...args) {
    const render = args[args.length - 1];
    const own = args.slice(0, -1);
    return h(Boundary, { name: "front page", fallback: h(NativeFrontPage, { render, args: own }) },
      h(FrontPage, { args: own, render }));
  });
})();
