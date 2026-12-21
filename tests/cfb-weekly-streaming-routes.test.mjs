import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;

test("regular weekly scoreboard streams CFBD schedule data using the existing server-side key", async () => {
  const source = await readFile(new URL("../app/api/cfb/weekly-scoreboard/route.ts", import.meta.url), "utf8");
  const { GET } = await import(moduleUrl(compile(source)));
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.CFBD_API_KEY;
  process.env.CFBD_API_KEY = "test-cfbd-token";
  const body = JSON.stringify([{ id: 123, week: 2 }]);
  let requested;
  let init;
  globalThis.fetch = async (url, options) => {
    requested = new URL(String(url));
    init = options;
    return new Response(body, { headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await GET(new Request("https://hub.test/api/cfb/weekly-scoreboard?week=2"));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), body);
    assert.equal(response.headers.get("cache-control"), "public, max-age=60, s-maxage=300");
    assert.equal(response.headers.get("x-aaw-cfb-source"), "cfbd");
    assert.equal(requested.origin, "https://api.collegefootballdata.com");
    assert.equal(requested.pathname, "/games");
    assert.equal(requested.searchParams.get("year"), "2026");
    assert.equal(requested.searchParams.get("week"), "2");
    assert.equal(requested.searchParams.get("seasonType"), "regular");
    assert.equal(requested.searchParams.get("classification"), "fbs");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer test-cfbd-token");

    const weekZero = await GET(new Request("https://hub.test/api/cfb/weekly-scoreboard?week=0"));
    assert.equal(weekZero.status, 200);
    assert.equal(requested.searchParams.get("week"), "1");
    const weekOne = await GET(new Request("https://hub.test/api/cfb/weekly-scoreboard?week=1"));
    assert.equal(weekOne.status, 200);
    assert.equal(requested.searchParams.get("week"), "1");

    const bowl = await GET(new Request("https://hub.test/api/cfb/weekly-scoreboard?week=15"));
    assert.equal(bowl.status, 200);
    assert.equal(requested.origin, "https://site.api.espn.com");
    assert.equal(requested.searchParams.get("seasontype"), "3");
    assert.equal(requested.searchParams.get("groups"), "80");
    assert.equal(requested.searchParams.get("week"), "15");

    const current = await GET(new Request("https://hub.test/api/cfb/weekly-scoreboard"));
    assert.equal(current.status, 200);
    assert.equal(requested.searchParams.get("seasontype"), "2");
    assert.equal(requested.searchParams.has("week"), false);

    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error("invalid week must not fetch"); };
    assert.equal((await GET(new Request("https://hub.test/api/cfb/weekly-scoreboard?week=17"))).status, 400);
    assert.equal(calls, 0);

    delete process.env.CFBD_API_KEY;
    assert.equal((await GET(new Request("https://hub.test/api/cfb/weekly-scoreboard?week=2"))).status, 503);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.CFBD_API_KEY;
    else process.env.CFBD_API_KEY = originalKey;
  }
});

test("regular weekly player route streams one authenticated CFBD weekly feed", async () => {
  const source = await readFile(new URL("../app/api/cfb/weekly-players/route.ts", import.meta.url), "utf8");
  const { GET } = await import(moduleUrl(compile(source)));
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.CFBD_API_KEY;
  process.env.CFBD_API_KEY = "test-cfbd-token";
  const body = JSON.stringify([{ id: 123, teams: [] }]);
  let requested;
  let init;
  globalThis.fetch = async (url, options) => {
    requested = new URL(String(url));
    init = options;
    return new Response(body, { headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await GET(new Request("https://hub.test/api/cfb/weekly-players?week=4"));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), body);
    assert.equal(response.headers.get("cache-control"), "public, max-age=60, s-maxage=300");
    assert.equal(requested.origin, "https://api.collegefootballdata.com");
    assert.equal(requested.pathname, "/games/players");
    assert.equal(requested.searchParams.get("year"), "2026");
    assert.equal(requested.searchParams.get("week"), "4");
    assert.equal(requested.searchParams.get("seasonType"), "regular");
    assert.equal(requested.searchParams.get("classification"), "fbs");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer test-cfbd-token");

    const weekZero = await GET(new Request("https://hub.test/api/cfb/weekly-players?week=0"));
    assert.equal(weekZero.status, 200);
    assert.equal(requested.searchParams.get("week"), "1");

    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error("invalid week must not fetch"); };
    assert.equal((await GET(new Request("https://hub.test/api/cfb/weekly-players?week=15"))).status, 400);
    assert.equal(calls, 0);

    delete process.env.CFBD_API_KEY;
    assert.equal((await GET(new Request("https://hub.test/api/cfb/weekly-players?week=4"))).status, 503);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.CFBD_API_KEY;
    else process.env.CFBD_API_KEY = originalKey;
  }
});

test("weekly history route batches read-only facts for the selected game IDs", async () => {
  const path = new URL("../app/api/cfb/weekly-history/route.ts", import.meta.url);
  let source = await readFile(path, "utf8");
  source = source.replace(
    'import { getCloudflareContext } from "@opennextjs/cloudflare";\nimport { loadCfbPreviousHighs, type CfbHistoryRuntimeConfig, type PreviousHigh } from "../../../lib/cfb-history";',
    "type PreviousHigh = any; const getCloudflareContext = () => ({ env: {} }); const loadCfbPreviousHighs = async ids => { globalThis.__historyCalls.push(ids); return globalThis.__historyFacts; };"
  );
  const { GET } = await import(moduleUrl(compile(source)));
  const originalCalls = globalThis.__historyCalls;
  const originalFacts = globalThis.__historyFacts;
  globalThis.__historyCalls = [];
  globalThis.__historyFacts = [
    { player_id: "10", game_id: "123", category: "passing", previous_high: 100 },
    { player_id: "20", game_id: "124", category: "rushing", previous_high: 80 },
  ];
  try {
    const request = new Request("https://hub.test/api/cfb/weekly-history?gameIds=123%2C124");
    const first = await GET(request);
    const second = await GET(request);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "public, max-age=60, s-maxage=300");
    assert.deepEqual(await first.json(), globalThis.__historyFacts);
    assert.deepEqual(await second.json(), globalThis.__historyFacts);
    assert.deepEqual(globalThis.__historyCalls, [["123", "124"]]);
    assert.equal((await GET(new Request("https://hub.test/api/cfb/weekly-history?gameIds=0"))).status, 400);
    assert.equal((await GET(new Request("https://hub.test/api/cfb/weekly-history?gameIds=123%2Cabc"))).status, 400);
    const tooMany = Array.from({ length: 201 }, (_, index) => String(index + 1)).join(",");
    assert.equal((await GET(new Request("https://hub.test/api/cfb/weekly-history?gameIds=" + tooMany))).status, 400);
  } finally {
    if (originalCalls === undefined) delete globalThis.__historyCalls; else globalThis.__historyCalls = originalCalls;
    if (originalFacts === undefined) delete globalThis.__historyFacts; else globalThis.__historyFacts = originalFacts;
  }
});


test("regular weekly team route streams exact CFBD team boxscores", async () => {
  const source = await readFile(new URL("../app/api/cfb/weekly-teams/route.ts", import.meta.url), "utf8");
  const { GET } = await import(moduleUrl(compile(source)));
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.CFBD_API_KEY;
  process.env.CFBD_API_KEY = "test-cfbd-token";
  const body = JSON.stringify([{ id: 123, teams: [] }]);
  let requested;
  let init;
  globalThis.fetch = async (url, options) => {
    requested = new URL(String(url));
    init = options;
    return new Response(body, { headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await GET(new Request("https://hub.test/api/cfb/weekly-teams?week=4"));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), body);
    assert.equal(response.headers.get("cache-control"), "public, max-age=60, s-maxage=300");
    assert.equal(requested.origin, "https://api.collegefootballdata.com");
    assert.equal(requested.pathname, "/games/teams");
    assert.equal(requested.searchParams.get("year"), "2026");
    assert.equal(requested.searchParams.get("week"), "4");
    assert.equal(requested.searchParams.get("seasonType"), "regular");
    assert.equal(requested.searchParams.get("classification"), "fbs");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer test-cfbd-token");

    const weekZero = await GET(new Request("https://hub.test/api/cfb/weekly-teams?week=0"));
    assert.equal(weekZero.status, 200);
    assert.equal(requested.searchParams.get("week"), "1");

    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error("invalid week must not fetch"); };
    assert.equal((await GET(new Request("https://hub.test/api/cfb/weekly-teams?week=15"))).status, 400);
    assert.equal(calls, 0);

    delete process.env.CFBD_API_KEY;
    assert.equal((await GET(new Request("https://hub.test/api/cfb/weekly-teams?week=4"))).status, 503);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.CFBD_API_KEY;
    else process.env.CFBD_API_KEY = originalKey;
  }
});
