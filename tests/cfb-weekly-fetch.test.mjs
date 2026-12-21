import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../app/lib/cfb-weekly-fetch.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
const { fetchCfbWeeklyPlayerStats, fetchCfbWeeklyTeamStats, mergeCfbWeeklyTeams } =
  await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));

test("weekly player stats use bounded one-game requests and preserve every returned row", async () => {
  const calls = [];
  let active = 0, maximum = 0;
  const request = async (url) => {
    calls.push(String(url));
    active++;
    maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, 3));
    active--;
    const params = new URL(String(url), "https://hub.test").searchParams;
    const gameId = Number(params.get("gameId"));
    const teamId = Number(params.get("teamId"));
    return Response.json([{ gameId, teamId, playerId: gameId * 10 + teamId, value: gameId * 10 }]);
  };
  const games = Array.from({ length: 11 }, (_, index) => ({
    id: 100 + index,
    startDate: `2026-10-${String(index + 1).padStart(2, "0")}T18:00:00Z`,
    homeTeamId: 194, awayTeamId: 130,
  }));
  const rows = await fetchCfbWeeklyPlayerStats(games, 5, request);
  assert.equal(calls.length, games.length * 2);
  assert.ok(maximum > 1 && maximum <= 4, `observed concurrency ${maximum}`);
  assert.ok(calls.every(url => url.includes("gameId=") && url.includes("teamId=") && url.includes("week=5") && url.includes("date=")));
  assert.ok(calls.every(url => new URL(url, "https://hub.test").searchParams.get("historyGameIds") === games.map(game => game.id).join(",")));
  assert.equal(rows.length, games.length * 2);
  for (const game of games) assert.deepEqual(rows.filter(row => row.gameId === game.id).map(row => row.teamId).sort(), [130, 194]);
});

test("weekly team requests merge per-game rows and deduplicate coverage identities", async () => {
  const calls = [];
  const request = async url => {
    const value = String(url);
    calls.push(value);
    if (value === "/api/scoreboard?week=3") {
      return Response.json({ week: 3, games: [
        { id: 301, startDate: "2026-09-19T18:00:00Z" },
        { id: 302, startDate: "2026-09-19T20:00:00Z" },
      ] });
    }
    const params = new URL(value, "https://hub.test").searchParams;
    const id = params.get("gameId");
    return Response.json({
      season: 2026, week: 3, games: 1, observedAt: "2026-09-20T00:00:00.000Z",
      rows: [{ teamId: "espn:cfb:team:1", team: "One", gameId: `espn:cfb:game:${id}`, values: { "total-offense": 100 } }],
      excludedNonFbs: 1, unverifiedTeams: 1,
      excludedTeamIds: ["2775"], unverifiedTeamIds: ["999"],
      complete: false, pendingTeams: ["espn:cfb:team:2"], completedTeams: ["espn:cfb:team:1"],
    });
  };
  const result = await fetchCfbWeeklyTeamStats(3, request);
  assert.deepEqual(calls.slice(0, 1), ["/api/scoreboard?week=3"]);
  assert.equal(calls.length, 3);
  assert.equal(result.games, 2);
  assert.equal(result.rows.length, 2);
  assert.equal(result.excludedNonFbs, 1);
  assert.equal(result.unverifiedTeams, 1);
  assert.deepEqual(result.pendingTeams, ["espn:cfb:team:2"]);
  assert.deepEqual(result.completedTeams, ["espn:cfb:team:1"]);
});

test("Week 7 keeps its retained snapshot and never fans out to game summaries", async () => {
  const calls = [];
  const snapshot = { season: 2026, week: 7, games: 55, rows: [], complete: false, snapshot: true };
  const request = async url => {
    calls.push(String(url));
    if (String(url) === "/api/scoreboard?week=7") return Response.json({ week: 7, games: [] });
    return Response.json(snapshot);
  };
  const result = await fetchCfbWeeklyTeamStats(7, request);
  assert.deepEqual(calls, ["/api/scoreboard?week=7", "/api/player-stats?view=teams&week=7"]);
  assert.equal(result.snapshot, true);
});

test("invalid team weeks and failed game shards fail closed rather than returning partial rankings", async () => {
  let calls = 0;
  const request = async () => { calls++; return Response.json({}); };
  await assert.rejects(fetchCfbWeeklyTeamStats(0, request), /Invalid/);
  assert.equal(calls, 0);
  await assert.rejects(fetchCfbWeeklyPlayerStats([{ id: 1, startDate: "2026-09-01T00:00:00Z" }], 15, request), /Invalid/);
  await assert.rejects(fetchCfbWeeklyPlayerStats([{ id: 1, startDate: "2026-09-01T00:00:00Z" }], 2, request), /team IDs/);
  await assert.rejects(fetchCfbWeeklyPlayerStats([{ id: 1, startDate: "bad", homeTeamId: 194, awayTeamId: 130 }], 2, request), /invalid/);
  assert.equal(calls, 0);
});

test("merging rejects duplicate team/game observations", () => {
  const part = {
    season: 2026, week: 2, games: 1, observedAt: "2026-09-01T00:00:00Z",
    rows: [{ teamId: "espn:cfb:team:1", team: "One", gameId: "espn:cfb:game:1", values: {} }],
    excludedNonFbs: 0, unverifiedTeams: 0, complete: false,
  };
  assert.throws(() => mergeCfbWeeklyTeams(2, [part, part]), /Duplicate/);
});
