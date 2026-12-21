import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const route = await readFile(new URL("../app/api/player-stats/route.ts", import.meta.url), "utf8");
const executable = route
  .replace("import {indexCfbHistory,loadCfbPreviousHighs,seasonHighEligible} from '../../lib/cfb-history';", `
    const indexCfbHistory = () => new Map();
    const loadCfbPreviousHighs = async ids => { globalThis.__historyCalls = (globalThis.__historyCalls ?? []); globalThis.__historyCalls.push(ids); globalThis.__historyIds = ids; return []; };
    const seasonHighEligible = () => false;
  `)
  .replace('import { NextResponse } from "next/server";', 'const NextResponse = { json: (body, init) => new Response(JSON.stringify(body), init) };')
  .replace('import { createCfbPlayerStatsFlights } from "../../lib/cfb-player-stats-flight";', 'const createCfbPlayerStatsFlights = () => (_request, load) => load();')
  .replace('import { isTeamPlaying } from "../../lib/gameday-status";', 'const isTeamPlaying = () => false;');
const js = ts.transpileModule(executable, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
const { GET } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));

function summary({ id = "102", week = 2 } = {}) {
  const competition = {
    id,
    status: { type: { state: "post", completed: true } },
    competitors: [
      { homeAway: "home", team: { id: "1", displayName: "Home" }, score: "20" },
      { homeAway: "away", team: { id: "2", displayName: "Away" }, score: "10" },
    ],
  };
  return {
    header: { id, season: { year: 2026, type: 2 }, week, competitions: [competition] },
    boxscore: {
      teams: [],
      players: [{
        team: { id: "1", displayName: "Home" },
        statistics: [{
          name: "passing", labels: ["YDS"],
          athletes: [{ athlete: { id: "10", displayName: "Test Quarterback" }, stats: ["123"] }],
        }],
      }],
    },
  };
}

test("weekly stats game shard fetches exactly one summary and returns the original player-stat contract", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    assert.match(String(url), /\/summary\?event=102$/);
    return Response.json(summary());
  };
  try {
    const response = await GET(new Request("https://hub.test/api/player-stats?gameId=102&teamId=1&week=2&date=2026-09-12T18%3A00%3A00Z"));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "public, max-age=60, s-maxage=300");
    const rows = await response.json();
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], {
      playerId: 10, player: "Test Quarterback", team: "Home", playingNow: false,
      category: "passing", stat: "YDS", value: 123, gameId: 102, opponent: "Away",
    });
    assert.deepEqual(calls, ["https://site.api.espn.com/apis/site/v2/sports/football/college-football/summary?event=102"]);
    assert.deepEqual(globalThis.__historyIds, ["102"]);
  } finally {
    globalThis.fetch = original;
    delete globalThis.__historyIds;
  }
});

test("Week 0 and Week 1 both map to ESPN Week 1 but remain separated by the original kickoff cutoff", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json(summary({ id: "100", week: 1 }));
  try {
    const weekZero = await GET(new Request("https://hub.test/api/player-stats?gameId=100&teamId=1&week=0&date=2026-08-29T18%3A00%3A00Z"));
    assert.equal(weekZero.status, 200);
    const weekOne = await GET(new Request("https://hub.test/api/player-stats?gameId=100&teamId=1&week=1&date=2026-09-05T18%3A00%3A00Z"));
    assert.equal(weekOne.status, 200);
    const wrongWeek = await GET(new Request("https://hub.test/api/player-stats?gameId=100&teamId=1&week=1&date=2026-08-29T18%3A00%3A00Z"));
    assert.equal(wrongWeek.status, 400);
  } finally {
    globalThis.fetch = original;
  }
});

test("game shard rejects malformed identities and upstream season/week mismatches before returning stats", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json(summary({ id: "102", week: 3 })); };
  try {
    const malformed = await GET(new Request("https://hub.test/api/player-stats?gameId=abc&week=2&date=2026-09-12T18%3A00%3A00Z"));
    assert.equal(malformed.status, 400);
    const mismatched = await GET(new Request("https://hub.test/api/player-stats?gameId=102&teamId=1&week=2&date=2026-09-12T18%3A00%3A00Z"));
    assert.equal(mismatched.status, 404);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test("weekly history lookups are cached per game shard and shared by both team requests", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.__historyCalls = [];
  globalThis.__historyIds = undefined;
  globalThis.fetch = async url => {
    calls.push(String(url));
    const id = new URL(String(url)).searchParams.get("event");
    return Response.json(summary({ id, week: 2 }));
  };
  const makeRequest = (id, teamId, historyIds) => new Request(
    `https://hub.test/api/player-stats?gameId=${id}&teamId=${teamId}&week=2&date=2026-09-12T18%3A00%3A00Z&historyGameIds=${historyIds}`
  );
  try {
    const first = await GET(makeRequest("102", "1", "102%2C103"));
    const secondTeam = await GET(makeRequest("102", "2", "102%2C103"));
    const secondGame = await GET(makeRequest("103", "1", "102%2C103"));
    const refreshed = await GET(makeRequest("102", "1", "102%2C104"));
    assert.equal(first.status, 200);
    assert.equal(secondTeam.status, 200);
    assert.equal(secondGame.status, 200);
    assert.equal(refreshed.status, 200);
    assert.equal(calls.length, 4);
    assert.deepEqual(globalThis.__historyCalls, [["102"], ["103"], ["102"]]);
  } finally {
    globalThis.fetch = original;
    delete globalThis.__historyCalls;
    delete globalThis.__historyIds;
  }
});
