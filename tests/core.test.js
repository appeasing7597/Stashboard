const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../plugin/stashboard-core.js");

const STASHDB = { endpoint: "https://stashdb.org/graphql", api_key: "key", name: "StashDB" };
const box = c.boxFromConfig(STASHDB);
const env = (extra = {}) => ({ curator: false, boxes: [box], disableExternal: false, ...extra });

test("known stash-boxes are recognised by host, anything else is not", () => {
  assert.deepEqual(box, { host: "stashdb.org", name: "StashDB", endpoint: "https://stashdb.org/graphql", site: "https://stashdb.org", apiKey: "key" });
  assert.equal(c.boxFromConfig({ endpoint: "https://STASHDB.org/graphql", api_key: "" }).host, "stashdb.org");
  assert.equal(c.boxFromConfig({ endpoint: "http://stashdb.org/graphql" }), null, "plain http is not the real StashDB");
  assert.equal(c.boxFromConfig({ endpoint: "https://theporndb.net/graphql" }), null);
  assert.equal(c.boxFromConfig({ endpoint: "not a url" }), null);
  assert.equal(c.boxFromConfig(null), null);
});

test("usableBoxes keeps one box per host and names the unsupported ones", () => {
  const { boxes, unsupported } = c.usableBoxes([
    STASHDB,
    { endpoint: "https://stashdb.org/graphql", api_key: "other", name: "StashDB again" },
    { endpoint: "https://fansdb.cc/graphql", api_key: "k", name: "" },
    { endpoint: "https://theporndb.net/graphql", api_key: "k", name: "TPDB" }
  ]);
  assert.deepEqual(boxes.map((b) => [b.host, b.name, b.apiKey]), [["stashdb.org", "StashDB", "key"], ["fansdb.cc", "FansDB", "k"]]);
  assert.deepEqual(unsupported, ["TPDB"]);
});

test("the default layout turns on the default rows that are available", () => {
  const plain = c.defaultLayout(env({ boxes: [] }));
  assert.deepEqual(plain.filter((r) => r.on).map((r) => r.id), [
    "spotlight", "local:continue", "bubbles", "local:tag_of_the_day", "local:studio_spotlight", "local:rediscover", "local:random", "teaser", "radar"
  ]);
  const full = c.defaultLayout(env({ curator: true }));
  const on = full.filter((r) => r.on).map((r) => r.id);
  assert.deepEqual(on.slice(0, 4), ["spotlight", "local:continue", "bubbles", "curator:for_you"]);
  assert.deepEqual(on.slice(-3), ["radar", "box:stashdb.org:trending", "box:stashdb.org:favorites"]);
  assert.ok(full.some((r) => r.id === "local:recently_added" && !r.on), "the other library modules are offered, switched off");
  assert.ok(full.some((r) => r.id === "box:stashdb.org:performers" && !r.on));
  assert.ok(full.some((r) => r.id === "curator:dormant" && !r.on), "other Curator lanes are offered, switched off");
  assert.ok(full.some((r) => r.id === "box:stashdb.org:new" && !r.on));
});

test("only the first stash-box gets default rows; further ones are offered switched off", () => {
  const fans = c.boxFromConfig({ endpoint: "https://fansdb.cc/graphql", api_key: "k", name: "FansDB" });
  const layout = c.defaultLayout(env({ boxes: [box, fans] }));
  assert.ok(layout.some((r) => r.id === "box:stashdb.org:trending" && r.on));
  assert.ok(layout.filter((r) => r.id.startsWith("box:fansdb.cc:")).every((r) => !r.on));
});

test("disableExternal drops every stash-box row", () => {
  assert.ok(c.availableRows(env({ disableExternal: true })).every((id) => !id.startsWith("box:")));
});

test("a saved layout keeps its order and choices, and new rows join in their default place", () => {
  const saved = [
    { id: "local:random", on: true },
    { id: "local:continue", on: false },
    { id: "spotlight", on: true },
    { id: "bogus:row", on: true },
    { id: "local:random", on: false }
  ];
  const layout = c.resolveLayout(saved, env({ curator: true }));
  const discover = c.DISCOVER_ROWS.filter((k) => k !== "performers_like");
  assert.deepEqual(layout.slice(0, 2 + discover.length).map((r) => [r.id, r.on]),
    [["local:random", true], ...discover.map((k) => [`discover:${k}`, true]), ["radar", true]]);
  assert.deepEqual(layout.slice(2 + discover.length, 4 + discover.length).map((r) => r.id), ["box:stashdb.org:trending", "box:stashdb.org:favorites"]);
  assert.deepEqual(layout.slice(layout.findIndex((r) => r.id === "local:continue")).slice(0, 3).map((r) => r.id), ["local:continue", "bubbles", "curator:for_you"]);
  assert.ok(!layout.some((r) => r.id === "bogus:row"));
  assert.deepEqual(c.tabEntries(layout, env({ curator: true })).library.slice(-1).map((r) => r.id), ["teaser"], "the banner joins at the end");
  assert.equal(layout.filter((r) => r.id === "local:random").length, 1);
  assert.equal(new Set(layout.map((r) => r.id)).size, layout.length);
});

test("rows of a missing source stay in the saved layout but aren't shown, and return with it", () => {
  const withCurator = c.resolveLayout([{ id: "curator:revisit", on: true }, { id: "local:random", on: true }], env({ curator: true }));
  const without = c.resolveLayout(withCurator, env({ curator: false }));
  assert.ok(without.some((r) => r.id === "curator:revisit" && r.on));
  assert.ok(!c.visibleRows(without, env({ curator: false })).includes("curator:revisit"));
  assert.ok(c.visibleRows(without, env({ curator: true })).includes("curator:revisit"));
});

test("settings fall back to defaults and clamp numbers", () => {
  assert.deepEqual(c.readSettings(undefined), { hideNativeRows: false, disableExternal: false, hideOwned: false, syncFavorites: false, cacheHours: 6, radarDecisionDays: 30, watchedPercent: 80, layout: null });
  assert.equal(c.readSettings({ radarDecisionDays: 0 }).radarDecisionDays, 1);
  const s = c.readSettings({ hideOwned: true, cacheHours: 500, modules: "[{\"id\":\"spotlight\",\"on\":true}]" });
  assert.equal(s.hideOwned, true);
  assert.equal(s.cacheHours, 168);
  assert.deepEqual(s.layout, [{ id: "spotlight", on: true }]);
  assert.equal(c.readSettings({ layout: "[{\"id\":\"spotlight\",\"on\":true}]" }).layout, null, "the rows of 1.x don't carry over");
  assert.equal(c.readSettings({ modules: "{broken" }).layout, null);
  assert.equal(c.readSettings({ modules: "{\"a\":1}" }).layout, null);
  assert.equal(c.readSettings({ hideNativeRows: "true" }).hideNativeRows, false, "only a real boolean counts");
});

test("serializeLayout round-trips through readSettings", () => {
  const layout = c.defaultLayout(env());
  assert.deepEqual(c.readSettings({ modules: c.serializeLayout(layout) }).layout, layout);
});

test("seeds are stable per day, row and mix, and fit Stash's random sort", () => {
  const day = c.dayKey(new Date(2026, 9, 23, 13, 5));
  assert.equal(day, "20261023");
  assert.equal(c.rowSeed(day, "local:random", 0), c.rowSeed(day, "local:random", 0));
  assert.notEqual(c.rowSeed(day, "local:random", 0), c.rowSeed(day, "local:random", 1));
  assert.notEqual(c.rowSeed(day, "local:random", 0), c.rowSeed(day, "local:top_rated", 0));
  assert.notEqual(c.rowSeed(day, "local:random", 0), c.rowSeed("20261024", "local:random", 0));
  for (let i = 0; i < 200; i++) {
    const s = c.hashSeed(`x${i}`);
    assert.ok(Number.isInteger(s) && s >= 1 && s < 1e9);
  }
});

test("local row queries", () => {
  const now = Date.UTC(2026, 9, 23, 12);
  const ctx = { count: 12, seed: 42, now };
  assert.deepEqual(c.localRowQuery("continue", ctx), {
    filter: { per_page: 12, sort: "last_played_at", direction: "DESC" },
    scene_filter: { resume_time: { value: 0, modifier: "GREATER_THAN" } }
  });
  assert.deepEqual(c.localRowQuery("rediscover", ctx).scene_filter.last_played_at, { value: "2026-07-25", modifier: "LESS_THAN" });
  assert.equal(c.localRowQuery("random", ctx).filter.sort, "random_42");
  assert.deepEqual(c.localRowQuery("unwatched_favorites", ctx).scene_filter, {
    performer_favorite: true, play_count: { value: 0, modifier: "EQUALS" }, resume_time: { value: 0, modifier: "EQUALS" }
  });
  assert.equal(c.localRowQuery("tag_of_the_day", ctx), null, "nothing without a picked tag");
  assert.deepEqual(c.localRowQuery("tag_of_the_day", { ...ctx, pickedId: "7" }).scene_filter, { tags: { value: ["7"], modifier: "INCLUDES", depth: 0 } });
  assert.deepEqual(c.localRowQuery("studio_spotlight", { ...ctx, pickedId: "3" }).scene_filter, { studios: { value: ["3"], modifier: "INCLUDES", depth: 0 } });
  assert.equal(c.localRowQuery("nope", ctx), null);
});

test("pick queries want enough scenes and use the seed", () => {
  const q = c.pickQuery("tag_of_the_day", 9);
  assert.match(q.query, /findTags/);
  assert.deepEqual(q.variables, { filter: { per_page: 1, sort: "random_9" }, f: { scene_count: { value: 3, modifier: "GREATER_THAN" } } });
  assert.deepEqual(q.path, ["findTags", "tags"]);
  assert.match(c.pickQuery("studio_spotlight", 9).query, /findStudios/);
  assert.equal(c.pickQuery("random", 9), null);
});

test("box row inputs stop at today and follow up to 50 performers", () => {
  const now = Date.UTC(2026, 9, 23, 12);
  const ctx = { count: 12, now };
  assert.deepEqual(c.boxRowInput("trending", ctx), { page: 1, per_page: 12, direction: "DESC", sort: "TRENDING" });
  assert.deepEqual(c.boxRowInput("favorites", ctx), { page: 1, per_page: 12, direction: "DESC", sort: "DATE", favorites: "ALL", date: { value: "2026-10-24", modifier: "LESS_THAN" } });
  assert.equal(c.boxRowInput("performers", ctx), null);
  const ids = Array.from({ length: 70 }, (_, i) => `p${i}`);
  assert.equal(c.boxRowInput("performers", { ...ctx, performerIds: ids }).performers.value.length, 50);
});

test("followed performers: favourites first, only IDs of this box, no duplicates", () => {
  const ep = "https://stashdb.org/graphql";
  const ids = c.followedPerformerIds([
    { favorite: false, stash_ids: [{ endpoint: ep, stash_id: "a" }] },
    { favorite: true, stash_ids: [{ endpoint: "https://fansdb.cc/graphql", stash_id: "x" }, { endpoint: ep, stash_id: "b" }] },
    { favorite: false, stash_ids: [{ endpoint: ep, stash_id: "a" }] },
    { favorite: false, stash_ids: [] }
  ], ep);
  assert.deepEqual(ids, ["b", "a"]);
});

test("box scenes become cards; women are named first", () => {
  const card = c.normalizeBoxScene({
    id: "s1", title: "A Title", release_date: "2026-10-01", duration: 1830,
    studio: { name: "Acme" },
    images: [{ url: "tall", width: 400, height: 900 }, { url: "wide-big", width: 1920, height: 1080 }, { url: "wide", width: 600, height: 338 }],
    performers: [{ as: null, performer: { name: "Jim", gender: "MALE" } }, { as: "Janie", performer: { name: "Jane", gender: "FEMALE" } }]
  }, box);
  assert.deepEqual(card, {
    id: "s1", title: "A Title", date: "2026-10-01", duration: 1830, studio: "Acme",
    performers: ["Janie", "Jim"], image: "wide", url: "https://stashdb.org/scenes/s1"
  });
  assert.equal(c.normalizeBoxScene({ id: "s2", images: [], performers: [] }, box).image, null);
  assert.equal(c.pickImage([{ url: "only-tall", width: 100, height: 300 }]), "only-tall");
});

test("ownership marks or hides scenes already in the library", () => {
  const ep = "https://stashdb.org/graphql";
  const owned = c.ownedMap([
    { id: "1", stash_ids: [{ endpoint: ep, stash_id: "s1" }] },
    { id: "9", stash_ids: [{ endpoint: "https://fansdb.cc/graphql", stash_id: "s2" }] }
  ], ep);
  assert.deepEqual(owned, { s1: "1" });
  const cards = [{ id: "s1" }, { id: "s2" }];
  assert.deepEqual(c.applyOwnership(cards, owned, false), [{ id: "s1", localId: "1" }, { id: "s2" }]);
  assert.deepEqual(c.applyOwnership(cards, owned, true), [{ id: "s2" }]);
});

function memoryStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i],
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k)
  };
}

test("cache entries expire, survive broken storage and can be cleared", () => {
  const s = memoryStorage();
  c.cacheSet(s, "row", { a: 1 }, 1000);
  assert.deepEqual(c.cacheGet(s, "row", 500, 1400), { a: 1 });
  assert.equal(c.cacheGet(s, "row", 500, 1500), null, "expired");
  assert.equal(c.cacheGet(s, "row", 500, 900), null, "from the future");
  assert.equal(c.cacheGet(s, "row", 0, 1001), null, "caching off");
  s.setItem(c.CACHE_PREFIX + "bad", "{nope");
  assert.equal(c.cacheGet(s, "bad", 500, 1000), null);
  s.setItem("other-app", "x");
  c.cacheClear(s);
  assert.equal(s.length, 1);
  assert.equal(s.getItem("other-app"), "x");
  const throwing = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  assert.equal(c.cacheGet(throwing, "row", 500, 1000), null);
  assert.doesNotThrow(() => c.cacheSet(throwing, "row", 1, 1000));
  assert.doesNotThrow(() => c.cacheClear(throwing));
});

test("Curator's order is kept; a separate Stash Curator still on is noticed", () => {
  assert.equal(c.oldCuratorEnabled([{ id: "stash-curator", enabled: true }]), true);
  assert.equal(c.oldCuratorEnabled([{ id: "stash-curator", enabled: false }, { id: "stashboard", enabled: true }]), false);
  assert.equal(c.oldCuratorEnabled(null), false);
  assert.deepEqual(c.curatorSceneIds({ items: [{ scene_id: "5" }, { scene_id: 3 }, { scene_id: "5" }, { scene_id: "x" }, {}] }), ["5", "3"]);
  assert.deepEqual(c.curatorSceneIds(null), []);
  assert.deepEqual(c.orderByIds([{ id: "3" }, { id: "5" }], ["5", "9", "3"]).map((s) => s.id), ["5", "3"]);
});

test("texts: German and English, fallbacks, placeholders", () => {
  assert.equal(c.langOf("de-DE"), "de");
  assert.equal(c.langOf("fr-FR"), "en");
  assert.equal(c.langOf(undefined), "en");
  assert.equal(c.t("de", "row.box.trending", { box: "StashDB" }), "Angesagt auf StashDB");
  assert.equal(c.t("en", "unknown.key"), "unknown.key");
  assert.equal(c.rowTitle("en", "local:tag_of_the_day", env(), { id: "1", name: "Outdoor" }), "Tag of the day: Outdoor");
  assert.equal(c.rowTitle("en", "local:tag_of_the_day", env(), null), "Tag of the day");
  assert.equal(c.rowTitle("de", "box:stashdb.org:favorites", env()), "Neu von deinen StashDB-Favoriten");
  assert.equal(c.rowTitle("en", "curator:for_you", env()), "Curator: your top 5 today");
});

test("every text exists in both languages", () => {
  assert.deepEqual(Object.keys(c.STRINGS.de).sort(), Object.keys(c.STRINGS.en).sort());
  for (const id of c.availableRows(env({ curator: true }))) {
    assert.notEqual(c.rowTitle("de", id, env()), id, id);
  }
});

test("durations", () => {
  assert.equal(c.formatDuration(1830), "30:30");
  assert.equal(c.formatDuration(3725), "1:02:05");
  assert.equal(c.formatDuration(0), "");
  assert.equal(c.formatDuration(null), "");
});

test("local row links", () => {
  assert.equal(c.localRowLink("recently_added"), "/scenes?sortby=created_at&sortdir=desc");
  assert.equal(c.localRowLink("tag_of_the_day", { id: "4" }), "/tags/4");
  assert.equal(c.localRowLink("studio_spotlight", null), null);
  assert.equal(c.localRowLink("random"), null);
});

test("download links: StashDB scenes not in the library, opening with stasharr's search", () => {
  const card = { id: "s1", url: "https://stashdb.org/scenes/s1" };
  assert.equal(c.downloadLink(card, box), "https://stashdb.org/scenes/s1#stasharr-search");
  assert.equal(c.downloadLink({ ...card, localId: "4" }, box), null, "already in the library");
  const fans = c.boxFromConfig({ endpoint: "https://fansdb.cc/graphql", api_key: "k" });
  assert.equal(c.downloadLink({ id: "x", url: "https://fansdb.cc/scenes/x" }, fans), null, "stasharr only works on StashDB");
  assert.equal(c.downloadLink(null, box), null);
});

const radar = (id, since, extra = {}) => ({ id, name: `P${id}`, custom_fields: since ? { radar: since } : {}, ...extra });

test("radar: the day comes from the custom field, in local days", () => {
  assert.equal(c.radarSince(radar("1", "2026-10-01")), "2026-10-01");
  assert.equal(c.radarSince(radar("1", null)), null);
  assert.equal(c.radarSince({ id: "1", custom_fields: { radar: "soon" } }), null);
  assert.equal(c.radarSince({ id: "1" }), null);
  assert.equal(c.radarDays("2026-10-01", new Date(2026, 9, 27, 23, 59)), 26);
  assert.equal(c.radarDays("2026-10-27", new Date(2026, 9, 27, 0, 1)), 0);
  assert.equal(c.radarDays("2026-10-28", new Date(2026, 9, 27)), 0, "never negative");
  assert.equal(c.localIsoDate(new Date(2026, 0, 5, 23, 30)), "2026-01-05");
});

test("radar: one performer at random, not the one shown last", () => {
  const people = [radar("1", "2026-09-01"), radar("2", "2026-10-20"), radar("3", "2026-10-25"), radar("4", null)];
  assert.equal(c.radarPick(people, null, 0).id, "1");
  assert.equal(c.radarPick(people, null, 0.99).id, "3");
  assert.equal(c.radarPick(people, "1", 0).id, "2", "the last one is left out");
  for (let i = 0; i < 20; i++) assert.notEqual(c.radarPick(people, "2", i / 20).id, "2");
  assert.ok(c.radarPick(people, null, 0.5).id !== "4", "only performers on the radar");
  assert.equal(c.radarPick(people.slice(0, 1), "1", 0.5).id, "1", "alone, the same one again");
  assert.equal(c.radarPick([], null, 0.5), null);
  assert.equal(c.radarPick([radar("4", null)], null, 0.5), null);
});

test("zones: the radar and stash-box rows are Discover, the rest the library", () => {
  assert.equal(c.rowZone("radar"), "discover");
  assert.equal(c.rowZone("box:stashdb.org:trending"), "discover");
  assert.equal(c.rowZone("spotlight"), "library");
  assert.equal(c.rowZone("curator:best_bets"), "library");
  assert.equal(c.rowZone("local:continue"), "library");
  assert.deepEqual(c.byZone(["box:stashdb.org:new", "spotlight", "radar", "local:random"]),
    { library: ["spotlight", "local:random"], discover: ["box:stashdb.org:new", "radar"] });
  const ids = c.defaultLayout({ curator: true, boxes: [{ host: "stashdb.org" }] }).filter((r) => r.on).map((r) => r.id);
  const first = ids.findIndex((id) => c.rowZone(id) === "discover");
  assert.ok(first > 0 && ids.slice(first).every((id) => c.rowZone(id) === "discover"), "by default, Discover comes after the library");
});

test("radar: the decision is due after the set days or three scenes watched", () => {
  assert.equal(c.radarDecisionDue(29, 2, 30), false);
  assert.equal(c.radarDecisionDue(30, 0, 30), true);
  assert.equal(c.radarDecisionDue(2, 3, 30), true);
});

test("radar: queries for the library part and the stash-box part", () => {
  const now = Date.UTC(2026, 9, 27, 12);
  assert.deepEqual(c.radarLocalQuery(5, { count: 12, seed: 7 }), {
    filter: { per_page: 12, sort: "random_7" },
    scene_filter: { performers: { value: ["5"], modifier: "INCLUDES" }, play_count: { value: 0, modifier: "EQUALS" } }
  });
  assert.deepEqual(c.radarBoxInput("sdb-1", { count: 24, now }), {
    page: 1, per_page: 24, direction: "DESC", sort: "POPULARITY",
    date: { value: "2026-10-28", modifier: "LESS_THAN" },
    performers: { value: ["sdb-1"], modifier: "INCLUDES" }
  });
});

test("radar: StashDB first for the stash-box part, else another box the performer is on", () => {
  const fans = c.boxFromConfig({ endpoint: "https://fansdb.cc/graphql", api_key: "k" });
  const both = { stash_ids: [{ endpoint: "https://fansdb.cc/graphql", stash_id: "f1" }, { endpoint: "https://stashdb.org/graphql", stash_id: "s1" }] };
  assert.deepEqual(c.radarBox(both, [fans, box]), { box, stashId: "s1" });
  assert.deepEqual(c.radarBox({ stash_ids: [{ endpoint: "https://fansdb.cc/graphql", stash_id: "f1" }] }, [box, fans]), { box: fans, stashId: "f1" });
  assert.equal(c.radarBox({ stash_ids: [] }, [box]), null);
});

test("radar: Curator's hunt becomes cards, best match first, without what Curator finds locally", () => {
  const scene = (title) => ({ title, release_date: "2026-10-01", images: [{ url: `${title}.jpg`, width: 640, height: 360 }], performers: [], studio: { name: "S" } });
  const cards = c.curatorHuntCards({ items: [
    { id: "h1", score: 0.2, payload: scene("one") },
    { id: "h2", score: 0.9, payload: scene("two") },
    { id: "h3", score: 0.95, payload: { ...scene("three"), curator_local_match: { type: "phash" } } },
    { id: "h4", payload: null }
  ] }, box);
  assert.deepEqual(cards.map((x) => [x.id, x.title, x.url]), [["h2", "two", "https://stashdb.org/scenes/h2"], ["h1", "one", "https://stashdb.org/scenes/h1"]]);
  assert.deepEqual(c.curatorHuntCards(null, box), []);
});

test("followed performers: favourites, then the radar, then the rest", () => {
  const ep = "https://stashdb.org/graphql";
  const p = (sid, extra) => ({ stash_ids: [{ endpoint: ep, stash_id: sid }], ...extra });
  assert.deepEqual(c.followedPerformerIds([p("rest"), p("radar", { custom_fields: { radar: "2026-10-01" } }), p("fav", { favorite: true })], ep), ["fav", "radar", "rest"]);
});

test("module titles for the radar and your performers", () => {
  assert.equal(c.rowTitle("de", "radar", env(), { name: "Jane Doe" }), "Auf deinem Radar");
  assert.equal(c.rowTitle("en", "bubbles", env(), null), "Your performers");
});

test("modules: sizes, and plain tiles for the rest", () => {
  assert.equal(c.moduleSize("spotlight").span + c.moduleSize("local:continue").span, 12, "spotlight and up next share a line");
  assert.equal(c.moduleSize("box:stashdb.org:trending").count, 5);
  assert.deepEqual(c.moduleSize("box:fansdb.cc:new"), { span: 4, count: 4, more: 16 });
  assert.equal(c.moduleSize("radar").more, 12, "Discover modules keep more for More");
  assert.equal(c.moduleSize("local:top_rated").more, undefined);
  assert.deepEqual(c.moduleSize("local:top_rated"), { span: 6, count: 4 });
  assert.deepEqual(c.parseRowId("bubbles"), { source: "bubbles" });
  assert.ok(c.availableRows(env()).includes("bubbles"));
});

test("scene helpers: titles, progress, minutes left, days ago", () => {
  const scene = { id: "7", title: "", resume_time: 600, files: [{ duration: 2400, basename: "clip.mp4" }] };
  assert.equal(c.sceneTitle(scene), "clip.mp4");
  assert.equal(c.sceneTitle({ id: "7", files: [] }), "#7");
  assert.equal(c.sceneProgress(scene), 0.25);
  assert.equal(c.minutesLeft(scene), 30);
  assert.equal(c.minutesLeft({ resume_time: 0, files: [{ duration: 100 }] }), null);
  assert.equal(c.sceneProgress({ resume_time: 10, files: [] }), null);
  const now = new Date(2026, 10, 13, 9, 0);
  assert.equal(c.daysAgo(new Date(2026, 10, 12, 23, 0).toISOString(), now), 1);
  assert.equal(c.whenText("de", new Date(2026, 10, 13, 1, 0).toISOString(), now), "heute");
  assert.equal(c.whenText("en", new Date(2026, 9, 14).toISOString(), now), "30 days ago");
  assert.equal(c.whenText("en", "nonsense", now), "");
  assert.equal(c.whenText("en", null, now), "", "never played: nothing, not 1970");
  assert.equal(c.stars(90), "4.5");
  assert.equal(c.stars(null), "");
});

test("performer bubbles: favourites then radar, once each, with something new first", () => {
  const fav = [{ id: "1", name: "A" }, { id: "2", name: "B" }, { id: "3", name: "C" }];
  const radar = [{ id: "2", name: "B" }, { id: "9", name: "R", custom_fields: { radar: "2026-11-01" } }];
  const asked = c.bubbleOrder(fav, radar, null);
  assert.deepEqual(asked.map((p) => p.id), ["1", "2", "3", "9"], "without counts, in the order asked");
  const counts = { p0: { count: 0 }, p1: { count: 2 }, p2: { count: 5 }, p3: { count: 2 } };
  const people = c.bubbleOrder(fav, radar, counts);
  assert.deepEqual(people.map((p) => [p.id, p.unwatched]), [["3", 5], ["2", 2], ["9", 2], ["1", 0]]);
  assert.equal(people.find((p) => p.id === "9").radar, true);
  const query = c.unwatchedCountsQuery(["1", "2"]);
  assert.ok(/p0: findScenes\(scene_filter: \{ performers: \{ value: \["1"\]/.test(query) && /p1: /.test(query));
  assert.equal(c.bubbleOrder(Array.from({ length: 30 }, (_, i) => ({ id: String(i) })), [], null).length, c.BUBBLES_MAX);
});

test("pastWatched: resume point past the watched percentage", () => {
  const scene = (resume, duration) => ({ resume_time: resume, files: duration == null ? [] : [{ duration }] });
  assert.equal(c.pastWatched(scene(800, 1000), 80), true);
  assert.equal(c.pastWatched(scene(799, 1000), 80), false);
  assert.equal(c.pastWatched(scene(900, 1000), 0), false);
  assert.equal(c.pastWatched(scene(0, 1000), 80), false);
  assert.equal(c.pastWatched(scene(900, null), 80), false);
  assert.equal(c.pastWatched(scene(900, 0), 80), false);
});

test("the separate Curator's settings are taken over once, without overwriting Stashboard's", () => {
  const taken = c.takeOverCuratorSettings({ hideOwned: true, hideCardRatings: false }, { hideCardRatings: true, homeForYou: false });
  assert.deepEqual(taken, { hideOwned: true, hideCardRatings: false, homeForYou: false, curatorSettingsTaken: true });
  assert.equal(c.takeOverCuratorSettings({ curatorSettingsTaken: true }, { homeForYou: false }), null, "only once");
  assert.equal(c.takeOverCuratorSettings({}, undefined), null, "no old Curator");
  assert.equal(c.takeOverCuratorSettings({ hideCardRatings: true }, { hideCardRatings: false }), null, "nothing new to take");
});

test("modules have a colour and a symbol each, all different", () => {
  const ids = ["local:continue", "curator:for_you", "local:tag_of_the_day", "local:studio_spotlight", "local:rediscover", "local:random",
    "local:recently_added", "local:unwatched_favorites", "local:top_rated", "curator:best_bets", "curator:revisit", "curator:stretch",
    "curator:blind_spots", "curator:dormant", "radar", "box:stashdb.org:trending", "box:stashdb.org:favorites", "box:fansdb.cc:performers", "box:stashdb.org:new"];
  const themes = ids.map((id) => c.moduleTheme(id));
  assert.ok(themes.every((t) => t && t.icon && typeof t.hue === "number"), "every module but the spotlight and the bubbles");
  assert.equal(new Set(themes.map((t) => t.icon)).size, ids.length, "symbols differ");
  assert.equal(c.moduleTheme("spotlight"), null);
  assert.equal(c.moduleTheme("bubbles"), null);
});

test("Discover's own modules need Curator and StashDB, and live in the Discover tab", () => {
  const ids = c.availableRows(env({ curator: true }));
  assert.ok(c.DISCOVER_ROWS.every((k) => ids.includes(`discover:${k}`)));
  assert.ok(!c.availableRows(env({ curator: true, disableExternal: true })).some((id) => id.startsWith("discover:")));
  assert.ok(!c.availableRows({ curator: true, boxes: [] }).some((id) => id.startsWith("discover:")));
  assert.equal(c.rowZone("discover:hunt"), "discover");
  assert.deepEqual(c.parseRowId("discover:like"), { source: "discover", kind: "like" });
  assert.equal(c.parseRowId("discover:nope"), null);
  assert.equal(c.rowTitle("de", "discover:like", env({}), { name: "Sunset" }), "Mehr wie „Sunset“");
  assert.equal(c.rowTitle("en", "discover:like", env({}), null), "More like this");
  for (const k of c.DISCOVER_ROWS) assert.ok(c.moduleTheme(`discover:${k}`), k);
});

test("Expand's answers become cards and faces; not ready, dismissed and local ones are left out", () => {
  const box = { site: "https://stashdb.org", host: "stashdb.org", name: "StashDB" };
  assert.equal(c.expandReady({ ready: false, items: [] }), false);
  assert.equal(c.expandReady({ ready: true, initializing: true }), false);
  assert.equal(c.expandReady({ items: [] }), true);
  const cards = c.expandCards({ items: [
    { id: "a", score: 0.9, shortlisted: true, payload: { title: "A", why: ["Studio you like", ""], tags: [{ name: "Outdoor" }], images: [{ url: "u", width: 1280, height: 720 }] } },
    { id: "b", payload: { title: "B", curator_local_match: { type: "phash" } } },
    { id: "c", dismissed: { kind: "not_interested" }, payload: { title: "C" } },
    { id: "d", entity_type: "performer", payload: { name: "D" } }
  ] }, box);
  assert.deepEqual(cards.map((x) => [x.id, x.title, x.why, x.tags, x.shortlisted, x.url]), [["a", "A", ["Studio you like"], ["Outdoor"], true, "https://stashdb.org/scenes/a"]]);
  const faces = c.expandPerformers({ items: [
    { id: "p1", payload: { name: "Pia", why: ["Similar to Jane"], images: [{ url: "wide", width: 800, height: 400 }, { url: "tall", width: 400, height: 600 }] } },
    { id: "p2", name: "Search hit", scene_count: 12, images: [] },
    { id: "p3", payload: {} }
  ] }, box);
  assert.deepEqual(faces.map((f) => [f.id, f.name, f.image, f.why, f.sceneCount]), [["p1", "Pia", "tall", "Similar to Jane", null], ["p2", "Search hit", null, "", 12]]);
});

test("Discover helpers: similar ids, pages, picks, hunt targets and the tab in the URL", () => {
  assert.deepEqual(c.similarSceneIds({ items: [{ entity_id: "4" }, { entity_id: 7 }, { entity_id: "4" }, { entity_id: "x" }] }), ["4", "7"]);
  assert.equal(c.discoverPage(123, 0), 1);
  const pages = [1, 2, 3, 4, 5, 6, 7].map((roll) => c.discoverPage(123, roll));
  assert.ok(pages.every((p) => p >= 2 && p <= c.DISCOVER_PAGES), pages);
  assert.ok(pages.every((p, i) => i === 0 || p !== pages[i - 1]), pages);
  assert.equal(c.seededPick([], 3), null);
  assert.equal(c.seededPick(["a", "b"], 3), "b");
  const ep = "https://stashdb.org/graphql";
  assert.deepEqual(c.huntTargets([
    { id: 1, name: "Jane", image_path: "j", stash_ids: [{ endpoint: ep, stash_id: "s1" }] },
    { id: 2, name: "No id", stash_ids: [] },
    { id: 3, name: "Jane again", stash_ids: [{ endpoint: ep, stash_id: "s1" }] }
  ], ep), [{ id: "s1", name: "Jane", image: "j", localId: "1" }]);
  assert.equal(c.tabOf("?stashboard=discover"), "discover");
  assert.equal(c.tabOf(""), "home");
  assert.equal(c.tabSearch("?a=1", "discover"), "?a=1&stashboard=discover");
  assert.equal(c.tabSearch("?stashboard=discover", "home"), "");
});

test("every module says what it's about, in both languages", () => {
  for (const id of c.availableRows(env({ curator: true }))) {
    for (const lang of ["en", "de"]) {
      const text = c.rowDescription(lang, id);
      assert.ok(text && !/^(about|row)\./.test(text), `${lang} ${id}`);
      assert.ok(!c.rowTitle(lang, id, env({ curator: true }), null).startsWith("row."), `${lang} title ${id}`);
    }
    assert.ok(["spotlight", "bubbles", "teaser"].includes(id) || c.moduleTheme(id), `theme ${id}`);
  }
});

const everything = () => env({ curator: true });
const sum = (list) => list.reduce((n, e) => n + e.span, 0);

test("the default layout fills its lines on both tabs", () => {
  const tabs = c.tabEntries(c.defaultLayout(everything()), everything());
  for (const tab of ["library", "discover"]) {
    assert.ok(c.packLines(tabs[tab]).every((line) => sum(line) === 12), tab);
  }
});

test("a 3.x layout keeps the look of stretched lines; a 4.0 layout is taken as it is", () => {
  const first = ["local:random", "local:rediscover", "bubbles"];
  const saved = [...first, ...c.availableRows(everything()).filter((id) => !first.includes(id))].map((id) => ({ id, on: first.includes(id) }));
  const old = c.resolveLayout(saved, everything());
  assert.deepEqual(old.slice(0, 2).map((e) => [e.id, e.span, e.tab]), [["local:random", 5, "library"], ["local:rediscover", 7, "library"]]);
  const now = c.resolveLayout([{ id: "local:random", on: true, span: 3, tab: "discover" }], everything());
  assert.deepEqual(now[0], { id: "local:random", on: true, tab: "discover", span: 3, count: 1 });
});

test("widths and counts stay in their bounds, titles and filters are cleaned", () => {
  const [e] = c.resolveLayout([{ id: "spotlight", on: true, span: 1, count: 30, title: "  Mine  ", tab: "nowhere", filter: { tag: { id: 1, name: "x" } } }], everything());
  assert.deepEqual(e, { id: "spotlight", on: true, tab: "library", span: 4, count: 5, title: "Mine" });
  assert.deepEqual(c.moduleSize("local:top_rated", { span: 40, count: 99 }), { span: 12, count: 40 });
  assert.deepEqual(c.moduleSize("box:fansdb.cc:new", { count: 24 }), { span: 4, count: 24, more: 24 });
  assert.deepEqual(c.cleanFilter("local:tag_of_the_day", { tag: { id: 5, name: "A" }, studio: { id: 1, name: "S" } }), { tag: { id: "5", name: "A" } });
  assert.equal(c.cleanFilter("local:continue", { tag: { id: "5", name: "A" } }), null);
  assert.equal(c.resolveLayout([{ id: "teaser", on: true, span: 6, tab: "discover" }], everything())[0].tab, "library", "the banner stays on Home");
});

test("only kinds with a filter can be on the page more than once", () => {
  assert.deepEqual(c.parseRowId("local:top_rated#2"), { source: "local", kind: "top_rated" });
  for (const id of ["spotlight#2", "local:continue#2", "local:top_rated#x", "local:top_rated#2#3"]) assert.equal(c.parseRowId(id), null, id);
  const layout = c.defaultLayout(everything());
  const first = c.addEntry(layout, "local:tag_of_the_day", "library");
  assert.equal(first.id, "local:tag_of_the_day#2");
  const second = c.addEntry(first.layout, "local:tag_of_the_day", "discover");
  assert.equal(second.id, "local:tag_of_the_day#3");
  assert.equal(c.tabEntries(second.layout, everything()).discover.slice(-1)[0].id, second.id);
  assert.equal(c.addEntry(layout, "spotlight", "library").id, null);
  assert.equal(c.addEntry(layout, "local:top_rated", "library").id, "local:top_rated", "the switched-off one first");
  assert.equal(c.moduleTheme(second.id).icon, "🏷");
  assert.equal(c.rowDescription("en", second.id), c.rowDescription("en", "local:tag_of_the_day"));
  const filtered = c.updateEntry(second.layout, second.id, { filter: { tag: { id: "3", name: "Outdoor" } } });
  assert.equal(c.entryTitle("de", filtered.find((e) => e.id === second.id), everything(), null), "Tag: Outdoor");
  assert.equal(c.entryTitle("de", { id: "curator:best_bets", filter: { studio: { id: "1", name: "Acme" } } }, everything(), null), "Beste Treffer · Acme");
  assert.equal(c.entryTitle("de", { id: "curator:best_bets", title: "Meins" }, everything(), null), "Meins");
  assert.ok(!c.removeEntry(filtered, second.id).some((e) => e.id === second.id), "a further one is gone");
  const base = c.removeEntry(c.updateEntry(filtered, "local:tag_of_the_day", { title: "T" }), "local:tag_of_the_day").find((e) => e.id === "local:tag_of_the_day");
  assert.equal(base.on, false);
  assert.equal(base.title, undefined);
  assert.deepEqual(c.resolveLayout(c.readSettings({ modules: c.serializeLayout(filtered) }).layout, everything()), filtered);
});

test("moving: before, after, onto the other tab, step by step", () => {
  const layout = c.defaultLayout(everything());
  const ids = (l, tab) => c.tabEntries(l, everything())[tab].map((e) => e.id);
  assert.deepEqual(ids(c.moveEntry(layout, "bubbles", "library", "spotlight", false), "library").slice(0, 2), ["bubbles", "spotlight"]);
  assert.deepEqual(ids(c.moveEntry(layout, "bubbles", "discover", "discover:pick", true), "discover").slice(0, 2), ["discover:pick", "bubbles"]);
  assert.equal(ids(c.moveEntry(layout, "radar", "library", null), "library").slice(-1)[0], "radar");
  assert.equal(c.moveEntry(layout, "radar", "library", "radar"), layout);
  assert.deepEqual(ids(c.stepEntry(layout, "local:continue", -1, everything()), "library").slice(0, 2), ["local:continue", "spotlight"]);
  assert.deepEqual(c.stepEntry(layout, "spotlight", -1, everything()), layout);
});

test("the banner needs something in Discover", () => {
  let layout = c.defaultLayout(everything());
  for (const e of c.tabEntries(layout, everything()).discover) layout = c.removeEntry(layout, e.id);
  assert.ok(!c.tabEntries(layout, everything()).library.some((e) => e.id === "teaser"));
});

test("resizing snaps to twelfths and respects a module's smallest width", () => {
  assert.equal(c.spanAt("local:random", 6, 0, 1184, 16), 6);
  assert.equal(c.spanAt("local:random", 6, 210, 1184, 16), 8);
  assert.equal(c.spanAt("local:random", 6, -900, 1184, 16), 3);
  assert.equal(c.spanAt("spotlight", 8, -900, 1184, 16), 4);
  assert.equal(c.spanAt("local:random", 6, 5000, 1184, 16), 12);
});

test("only a line with an empty module stretches", () => {
  const list = [["a", 8], ["b", 4], ["c", 4], ["d", 5], ["e", 3], ["f", 6]].map(([id, span]) => ({ id, span }));
  const grow = (...empty) => [...c.growingIds(list, new Set(empty))].sort();
  assert.deepEqual(grow(), []);
  assert.deepEqual(grow("d"), ["c", "e"]);
  assert.deepEqual(grow("a"), ["b", "c"]);
  const leading = [["h", 12], ["r", 4], ["t", 4], ["f", 4], ["x", 12]].map(([id, span]) => ({ id, span }));
  assert.deepEqual([...c.growingIds(leading, new Set(["r"]))].sort(), ["f", "t"], "the empty one first in its line");
});

test("filters reach the queries", () => {
  const filter = { tag: { id: "1", name: "Outdoor" }, studio: { id: "2", name: "Acme" }, performer: { id: "3", name: "Jane" } };
  const q = c.narrowQuery(c.localRowQuery("top_rated", { count: 4, seed: 1, now: 0 }), filter);
  assert.deepEqual(q.scene_filter.tags, { value: ["1"], modifier: "INCLUDES", depth: 0 });
  assert.deepEqual(q.scene_filter.performers, { value: ["3"], modifier: "INCLUDES" });
  assert.ok(q.scene_filter.rating100);
  assert.deepEqual(c.slateFilterArgs(filter), { include_tags: ["Outdoor"], studio_ids: ["2"], performer_ids: ["3"] });
  assert.deepEqual(c.expandFilterArgs(filter), { include_tags: ["Outdoor"], studio_names: ["Acme"], performer_names: ["Jane"] });
  assert.deepEqual(c.slateFilterArgs(null), {});
  assert.equal(c.stashIdFor({ stash_ids: [{ endpoint: "x", stash_id: "y" }] }, { endpoint: "x" }), "y");
  assert.deepEqual(c.boxRowInput("new", { count: 4, now: 0, studioIds: ["s"] }).studios, { value: ["s"], modifier: "INCLUDES" });
});

test("fitGrid: even rows in a free height, everything inside a fixed one", () => {
  // Seven in a free height: no row with one left over.
  const free = c.fitGrid({ n: 7, width: 600, gap: 8, min: 150 });
  assert.equal(free.cols, 4);
  assert.equal(free.rows, 2);
  assert.equal(free.fill, true);
  // Seven in 600×300: the biggest pictures that all fit.
  const fixed = c.fitGrid({ n: 7, width: 600, height: 300, gap: 8, caption: 0 });
  assert.ok(fixed.rows * fixed.tile * 9 / 16 + (fixed.rows - 1) * 8 <= 300, JSON.stringify(fixed));
  assert.ok(fixed.cols * fixed.tile + (fixed.cols - 1) * 8 <= 600, JSON.stringify(fixed));
  assert.ok(fixed.cols * fixed.rows >= 7);
  // A low line: one row.
  assert.equal(c.fitGrid({ n: 7, width: 1200, height: 90, gap: 8 }).rows, 1);
  // Number one over two by two places once there are three columns.
  const top = c.fitGrid({ n: 5, width: 700, gap: 8, min: 170, feature: true });
  assert.equal(top.feature, true);
  assert.equal(top.cols * top.rows, 8);
  assert.equal(c.fitGrid({ n: 0, width: 500 }), null);
});

test("line heights: a line is as high as its highest chosen height, saved with the layout", () => {
  const layout = [
    { id: "spotlight", on: true, tab: "library", span: 8, count: 5 },
    { id: "local:continue", on: true, tab: "library", span: 4, count: 4 },
    { id: "bubbles", on: true, tab: "library", span: 12, count: 16 }
  ];
  assert.deepEqual(c.lineOf(layout, "local:continue"), ["spotlight", "local:continue"]);
  const set = c.setLineHeight(layout, c.lineOf(layout, "spotlight"), 433);
  assert.equal(set[0].height, 430);
  assert.equal(set[1].height, 430);
  assert.equal(set[2].height, undefined);
  const heights = c.lineHeights([{ ...set[0], height: 300 }, set[1], set[2]]);
  assert.equal(heights.get("spotlight"), 430);
  assert.equal(heights.get("local:continue"), 430);
  assert.equal(heights.has("bubbles"), false);
  assert.equal(c.heightOf(20), c.MIN_HEIGHT);
  assert.equal(c.heightOf(99999), c.MAX_HEIGHT);
  assert.equal(c.heightOf(null), null);
  assert.deepEqual(c.readSettings({ modules: c.serializeLayout(set) }).layout.slice(0, 3).map((e) => e.height), [430, 430, undefined]);
  assert.equal(c.setLineHeight(set, ["spotlight", "local:continue"], null)[0].height, undefined);
});
