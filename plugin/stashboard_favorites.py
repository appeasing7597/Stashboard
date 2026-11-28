"""Favourite sync: performers and studios favourited in Stash are mirrored to
every stash-box configured in Stash that has an API key. Stash leads.

Only entries Stash knows under a box's endpoint (their stash ID) are touched:
a favourite on the box for something that isn't in Stash stays.

Two ways in, both through stashboard-launcher.py:
  favorites-sync  the task: compares everything
  favorites-hook  after a performer or studio is created or changed; only
                  with the "Sync favourites to stash-boxes" setting on

Runs with `python -S`, standard library only.
"""

import json
import sys
import urllib.request

MODES = ("favorites-sync", "favorites-hook")
SETTINGS_QUERY = """query {
  configuration {
    general { stashBoxes { endpoint api_key name } }
    plugins(include: ["stashboard"])
  }
}"""
# Hook type prefix → (query for one, queries on Stash, queries on a box).
KINDS = {
    "Performer": {
        "one": "findPerformer", "all": "findPerformers", "rows": "performers",
        "box_find": "findPerformer", "box_query": "queryPerformers",
        "box_input": "PerformerQueryInput", "mutation": "favoritePerformer",
    },
    "Studio": {
        "one": "findStudio", "all": "findStudios", "rows": "studios",
        "box_find": "findStudio", "box_query": "queryStudios",
        "box_input": "StudioQueryInput", "mutation": "favoriteStudio",
    },
}
ENTRY = "favorite stash_ids { endpoint stash_id }"
# Stash waits for hooks before it answers, so a hook gives up early.
HOOK_TIMEOUT = 10
TASK_TIMEOUT = 30
PAGE_SIZE = 100


def log(level, message):
    """Stash's plugin log protocol on stderr: i(nfo), w(arning), e(rror), p(rogress)."""
    sys.stderr.write(f"\x01{level}\x02{message}\n")
    sys.stderr.flush()


def graphql(url, headers, query, variables, timeout, opener=None):
    request = urllib.request.Request(
        url,
        data=json.dumps({"query": query, "variables": variables or {}}).encode("utf-8"),
        headers={"Content-Type": "application/json", "Accept": "application/json", **headers},
    )
    send = opener.open if opener else urllib.request.urlopen
    with send(request, timeout=timeout) as response:
        body = json.loads(response.read().decode("utf-8"))
    if body.get("errors"):
        raise RuntimeError(body["errors"][0].get("message", "GraphQL error"))
    return body.get("data") or {}


def stash_client(server, timeout):
    """Stash itself, as Curator's backend reaches it: never through a proxy."""
    host = server.get("Host") or "127.0.0.1"
    if host == "0.0.0.0":
        host = "127.0.0.1"
    url = f"{server.get('Scheme') or 'http'}://{host}:{int(server.get('Port') or 9999)}/graphql"
    cookie = server.get("SessionCookie") or {}
    headers = {}
    if cookie.get("Name") and cookie.get("Value"):
        headers["Cookie"] = f"{cookie['Name']}={cookie['Value']}"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return lambda query, variables=None: graphql(url, headers, query, variables, timeout, opener)


def box_client(box, timeout):
    headers = {"ApiKey": box["api_key"], "User-Agent": "stashboard"}
    return lambda query, variables=None: graphql(box["endpoint"], headers, query, variables, timeout)


def box_name(box):
    return box.get("name") or box["endpoint"]


def known_ids(entries, endpoint):
    """{stash ID on this endpoint: favourite in Stash}. Two Stash entries with
    the same ID count as favourite if either is one."""
    known = {}
    for entry in entries:
        for stash_id in entry.get("stash_ids") or []:
            if stash_id.get("endpoint") == endpoint:
                key = stash_id["stash_id"]
                known[key] = known.get(key, False) or entry.get("favorite") is True
    return known


def plan(entries, endpoint, box_favorites):
    """What to change on the box: (IDs to favourite, IDs to unfavourite)."""
    known = known_ids(entries, endpoint)
    on_box = set(box_favorites)
    add = sorted(i for i, favorite in known.items() if favorite and i not in on_box)
    remove = sorted(i for i in on_box if i in known and not known[i])
    return add, remove


def box_favorites(ask, kind):
    query = (f"query($input: {kind['box_input']}!) {{ "
             f"{kind['box_query']}(input: $input) {{ count {kind['rows']} {{ id }} }} }}")
    ids, page = [], 1
    while True:
        result = ask(query, {"input": {"is_favorite": True, "page": page, "per_page": PAGE_SIZE}})[kind["box_query"]]
        rows = result[kind["rows"]]
        ids.extend(row["id"] for row in rows)
        if not rows or len(ids) >= result["count"]:
            return ids
        page += 1


def set_favorite(ask, kind, box_id, favorite):
    ask(f"mutation($id: ID!, $favorite: Boolean!) {{ {kind['mutation']}(id: $id, favorite: $favorite) }}",
        {"id": box_id, "favorite": favorite})


def sync_all(stash, boxes):
    """The task. One failing entry or box doesn't stop the others."""
    entries = {
        name: stash(f"query {{ {kind['all']}(filter: {{ per_page: -1 }}) {{ {kind['rows']} {{ {ENTRY} }} }} }}")
        [kind["all"]][kind["rows"]]
        for name, kind in KINDS.items()
    }
    added = removed = done = 0
    errors = []
    for box in boxes:
        ask = box_client(box, TASK_TIMEOUT)
        for name, kind in KINDS.items():
            where = f"{box_name(box)} ({kind['rows']})"
            try:
                add, remove = plan(entries[name], box["endpoint"], box_favorites(ask, kind))
            except Exception as error:  # noqa: BLE001 - reported, the rest goes on
                errors.append(f"{where}: {error}")
                add, remove = [], []
            for box_id, favorite in [(i, True) for i in add] + [(i, False) for i in remove]:
                try:
                    set_favorite(ask, kind, box_id, favorite)
                    added += favorite
                    removed += not favorite
                except Exception as error:  # noqa: BLE001
                    errors.append(f"{where} {box_id}: {error}")
            log("i", f"{where}: checked")
            done += 1
            log("p", done / (len(boxes) * len(KINDS)))
    summary = f"Favourites synced to {len(boxes)} stash-box(es): {added} added, {removed} removed"
    log("i", summary)
    for message in errors:
        log("e", message)
    if errors:
        raise RuntimeError(f"{summary}; {len(errors)} error(s), first: {errors[0]}")
    return summary


def hook_matters(context):
    """False for updates that touch neither the favourite nor the stash IDs."""
    fields = context.get("inputFields") or []
    if not str(context.get("type", "")).endswith(".Update.Post") or not fields:
        return True
    return "favorite" in fields or "stash_ids" in fields


def sync_one(stash, boxes, context):
    """The hook: brings one performer or studio up to date on its boxes."""
    kind = KINDS[context["type"].split(".")[0]]
    entry = stash(f"query($id: ID!) {{ {kind['one']}(id: $id) {{ {ENTRY} }} }}",
                  {"id": str(context["id"])})[kind["one"]]
    if not entry:
        return
    for box in boxes:
        ask = box_client(box, HOOK_TIMEOUT)
        for box_id, favorite in known_ids([entry], box["endpoint"]).items():
            try:
                found = ask(f"query($id: ID!) {{ {kind['box_find']}(id: $id) {{ is_favorite }} }}",
                            {"id": box_id})[kind["box_find"]]
                if found and found["is_favorite"] != favorite:
                    set_favorite(ask, kind, box_id, favorite)
                    log("i", f"{box_name(box)}: {box_id} {'favourited' if favorite else 'unfavourited'}")
            except Exception as error:  # noqa: BLE001 - the task catches up later
                log("w", f"Favourite sync to {box_name(box)} failed: {error}")


def run(mode, payload):
    context = (payload.get("args") or {}).get("hookContext") or {}
    hook = mode == "favorites-hook"
    if hook and (context.get("type", "").split(".")[0] not in KINDS or not hook_matters(context)):
        return "nothing to sync"
    stash = stash_client(payload.get("server_connection") or {}, HOOK_TIMEOUT if hook else TASK_TIMEOUT)
    configuration = stash(SETTINGS_QUERY)["configuration"]
    settings = (configuration.get("plugins") or {}).get("stashboard") or {}
    if hook and settings.get("syncFavorites") is not True:
        return "favourite sync is off"
    if settings.get("disableExternal") is True:
        if hook:
            return "stash-boxes are off"
        raise RuntimeError("\"Don't contact stash-boxes\" is on in Stashboard's settings")
    boxes = [b for b in configuration["general"]["stashBoxes"] if b.get("endpoint") and b.get("api_key")]
    if not boxes:
        if hook:
            return "no stash-box with an API key"
        raise RuntimeError("No stash-box with an API key is configured in Stash")
    if hook:
        sync_one(stash, boxes, context)
        return "synced"
    return sync_all(stash, boxes)


def main(mode):
    try:
        result = {"output": run(mode, json.load(sys.stdin))}
    except Exception as error:  # noqa: BLE001 - Stash shows it on the task
        log("e", f"Favourite sync: {error}")
        result = {"error": str(error)}
    sys.stdout.write(json.dumps(result) + "\n")
