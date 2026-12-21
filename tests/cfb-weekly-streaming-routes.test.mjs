import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;

test("weekly scoreboard route streams the raw ESPN body and applies historical cache headers", async () => {
  const source = await readFile(new URL("../app/api/cfb/weekly-scoreboard/route.ts", import.meta.url), "utf8");
  const { GET } = await import(moduleUrl(compile(source)));
  const original = globalThis.fetch;
  const body = JSON.stringify({ season: { year: 2026 }, events: [{ id: "123" }] });
  let requested;
  globalThis.fetch = async url => {
    requested = new URL(String(url));
    return new Response(body, { headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await GET(new Request("https://hub.test/api/cfb/weekly-scoreboard?week=2"));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), body);
    assert.equal(response.headers.get("cache-control"), "public, max-age=60, s-maxage=300");
    assert.equal(requested.searchParams.get("seasontype"), "2");
    assert.equal(requested.searchParams.get("groups"), "80");
    assert.equal(requested.searchParams.get("year"), "2026");
    assert.equal(requested.searchParams.get("week"), "2");
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error("invalid week must not fetch"); };
    assert.equal((await GET(new Request("https://hub.test/api/cfb/weekly-scoreboard?week=17"))).status, 400);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test("weekly summary route streams one ESPN event and does not parse its body in the Worker", async () => {
  const source = await readFile(new URL("../app/api/cfb/weekly-summary/route.ts", import.meta.url), "utf8");
  const { GET } = await import(moduleUrl(compile(source)));
  const original = globalThis.fetch;
  const body = JSON.stringify({ header: { id: "123" }, boxscore: { players: [] } });
  let requested;
  globalThis.fetch = async url => {
    requested = String(url);
    return new Response(body, { headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await GET(new Request("https://hub.test/api/cfb/weekly-summary?gameId=123&week=2&date=2026-09-12T18%3A00%3A00Z&completed=true"));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), body);
    assert.equal(response.headers.get("cache-control"), "public, max-age=60, s-maxage=300");
    assert.match(requested, /summary\\?event=123$/);
    const live = await GET(new Request("https://hub.test/api/cfb/weekly-summary?gameId=124&week=2&date=2026-09-12T18%3A00%3A00Z&completed=false"));
    assert.equal(live.headers.get("cache-control"), "no-store");
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error("invalid identity must not fetch"); };
    assert.equal((await GET(new Request("https://hub.test/api/cfb/weekly-summary?gameId=abc&week=2&date=2026-09-12T18%3A00%3A00Z"))).status, 400);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test("weekly history route returns only per-game read-only facts and caches the bounded result", async () => {
  const path = new URL("../app/api/cfb/weekly-history/route.ts", import.meta.url);
  let source = await readFile(path, "utf8");
  source = source.replace(
    'import { loadCfbPreviousHighs, type PreviousHigh } from "../../../lib/cfb-history";',
    'type PreviousHigh = any; const loadCfbPreviousHighs = async ids => { globalThis.__historyCalls.push(ids); return globalThis.__historyFacts; };'
  );
  const { GET } = await import(moduleUrl(compile(source)));
  const originalCalls = globalThis.__historyCalls;
  const originalFacts = globalThis.__historyFacts;
  globalThis.__historyCalls = [];
  globalThis.__historyFacts = [{ player_id: "10", game_id: "123", category: "passing", previous_high: 100 }];
  try {
    const request = new Request("https://hub.test/api/cfb/weekly-history?gameId=123");
    const first = await GET(request);
    const second = await GET(request);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "public, max-age=60, s-maxage=300");
    assert.deepEqual(await first.json(), globalThis.__historyFacts);
    assert.deepEqual(await second.json(), globalThis.__historyFacts);
    assert.deepEqual(globalThis.__historyCalls, [["123"]]);
    assert.equal((await GET(new Request("https://hub.test/api/cfb/weekly-history?gameId=0"))).status, 400);
  } finally {
    if (originalCalls === undefined) delete globalThis.__historyCalls; else globalThis.__historyCalls = originalCalls;
    if (originalFacts === undefined) delete globalThis.__historyFacts; else globalThis.__historyFacts = originalFacts;
  }
});
