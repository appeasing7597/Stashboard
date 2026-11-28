// The favourite sync, run like Stash runs it, against a fake Stash that is
// also the stash-box.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

const root = path.join(__dirname, "..");

async function run(mode, { settings = {}, args = {}, favorites = ["b", "foreign"], failing = [] } = {}) {
  const mutations = [];
  let requests = 0;
  const entries = (favorite, other) => [
    { favorite, stash_ids: [{ endpoint: "BOX", stash_id: "a" }] },
    { favorite: other, stash_ids: [{ endpoint: "BOX", stash_id: "b" }, { endpoint: "elsewhere", stash_id: "x" }] }
  ];
  let endpoint;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      requests++;
      const { query, variables } = JSON.parse(body);
      const list = JSON.parse(JSON.stringify(entries(true, false)).replaceAll('"BOX"', JSON.stringify(endpoint)));
      let data = {};
      let errors;
      if (req.url === "/graphql") {
        if (query.includes("configuration")) data = { configuration: { general: { stashBoxes: [{ endpoint, api_key: "k", name: "Box" }, { endpoint: "https://nokey.invalid/graphql", api_key: "" }] }, plugins: { stashboard: settings } } };
        else if (query.includes("findPerformers")) data = { findPerformers: { performers: list } };
        else if (query.includes("findStudios")) data = { findStudios: { studios: [] } };
        else data = { findPerformer: list[Number(variables.id)] };
      } else {
        assert.equal(req.headers.apikey, "k");
        if (query.startsWith("mutation")) {
          if (failing.includes(variables.id)) errors = [{ message: "gone" }];
          else mutations.push([variables.id, variables.favorite]);
        } else if (query.includes("queryPerformers")) data = { queryPerformers: { count: favorites.length, performers: favorites.map((id) => ({ id })) } };
        else if (query.includes("queryStudios")) data = { queryStudios: { count: 0, studios: [] } };
        else data = { findPerformer: { is_favorite: favorites.includes(variables.id) } };
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data, errors }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  endpoint = `http://127.0.0.1:${port}/box`;
  const child = spawn("python3", ["-S", "-B", "-c", "import sys; sys.path.insert(0, 'plugin'); import stashboard_favorites as f; f.main(sys.argv[1])", mode], { cwd: root });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.resume();
  child.stdin.end(JSON.stringify({ server_connection: { Scheme: "http", Port: port }, args }));
  await new Promise((r) => child.on("close", r));
  server.close();
  return { result: JSON.parse(out), mutations, requests };
}

const hook = (id, type = "Performer.Update.Post", inputFields = ["id", "favorite"]) => ({ hookContext: { id, type, inputFields } });
const on = { syncFavorites: true };

test("the task makes the box match Stash, for entries Stash knows only", async () => {
  const { result, mutations } = await run("favorites-sync");
  assert.deepEqual(mutations, [["a", true], ["b", false]]);
  assert.match(result.output, /1 added, 1 removed/);
});

test("one failing entry doesn't stop the task, which then reports it", async () => {
  const { result, mutations } = await run("favorites-sync", { failing: ["a"] });
  assert.deepEqual(mutations, [["b", false]]);
  assert.match(result.error, /1 error\(s\).*gone/);
});

test("the hook passes on one change, both ways, and only a difference", async () => {
  assert.deepEqual((await run("favorites-hook", { settings: on, args: hook(0) })).mutations, [["a", true]]);
  assert.deepEqual((await run("favorites-hook", { settings: on, args: hook(1) })).mutations, [["b", false]]);
  assert.deepEqual((await run("favorites-hook", { settings: on, args: hook(0), favorites: ["a"] })).mutations, []);
});

test("the hook does nothing unless switched on", async () => {
  assert.deepEqual((await run("favorites-hook", { args: hook(0) })).mutations, []);
  assert.deepEqual((await run("favorites-hook", { settings: { ...on, disableExternal: true }, args: hook(0) })).mutations, []);
});

test("the hook ignores updates of other fields without asking anyone", async () => {
  const { requests } = await run("favorites-hook", { settings: on, args: hook(0, "Performer.Update.Post", ["id", "rating100"]) });
  assert.equal(requests, 0);
});

test("\"Don't contact stash-boxes\" also stops the task", async () => {
  const { result, mutations } = await run("favorites-sync", { settings: { disableExternal: true } });
  assert.deepEqual(mutations, []);
  assert.ok(result.error);
});
