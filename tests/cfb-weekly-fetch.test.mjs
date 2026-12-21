import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const teamProjectorUrl = moduleUrl(`
export function projectCfbWeeklyTeams(board, summaries, week) {
  const event = board.events[0];
  return {
    season: 2026, week, games: 1, observedAt: "2026-09-20T00:00:00.000Z",
    rows: [{ teamId: "espn:cfb:team:194", team: "Home", gameId: "espn:cfb:game:" + event.id, values: { "total-offense": 100 } }],
    excludedNonFbs: 0, unverifiedTeams: 0, excludedTeamIds: [], unverifiedTeamIds: [],
    complete: false, pendingTeams: [], completedTeams: []
  };
}
`);
const scoreboardNormalizerUrl = moduleUrl(`
export function normalizeCfbScoreboard(raw, week) {
  return { week: week ?? raw.week ?? null, games: raw.games ?? [] };
}
`);
let source = await readFile(new URL("../app/lib/cfb-weekly-fetch.ts", import.meta.url), "utf8");
source = source
  .replace('import { normalizeCfbScoreboard } from "./cfb-scoreboard-client";', `import { normalizeCfbScoreboard } from "${scoreboardNormalizerUrl}";`)
  .replace('import { projectCfbWeeklyTeams } from "./cfb-weekly-team-stats";', `import { projectCfbWeeklyTeams } from "${teamProjectorUrl}";`);
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
const { fetchCfbWeeklyPlayerStats, fetchCfbWeeklyTeamStats, fetchCfbWeeklyScoreboard, mergeCfbWeeklyTeams } =
  await import(moduleUrl(js));

function summary({ id, week }) {
  const competition = {
    id: String(id),
    status: { type: { state: "post", completed: true } },
    competitors: [
      { homeAway: "home", team: { id: "194", displayName: "Home" }, score: "20" },
      { homeAway: "away", team: { id: "130", displayName: "Away" }, score: "10" }
    ]
  };
  return {
    header: { id: String(id), season: { year: 2026, type: 2 }, week, competitions: [competition] },
    boxscore: {
      teams: [
        { team: { id: "194" }, statistics: [{ name: "turnovers", displayValue: "1" }] },
        { team: { id: "130" }, statistics: [{ name: "turnovers", displayValue: "2" }] }
      ],
      players: [
        { team: { id: "194", displayName: "Home" }, statistics: [
          { name: "passing", labels: ["YDS"], athletes: [{ athlete: { id: "10", displayName: "Home QB" }, stats: ["123"] }] },
          { name: "defensive", labels: ["TOT", "SACKS", "TFL", "PD", "TD"], totals: ["7", "2", "3", "4", "1"], athletes: [] }
        ] },
        { team: { id: "130", displayName: "Away" }, statistics: [
          { name: "passing", labels: ["YDS"], athletes: [{ athlete: { id: "20", displayName: "Away QB" }, stats: ["99"] }] },
          { name: "defensive", labels: ["TOT", "SACKS", "TFL", "PD", "TD"], totals: ["5", "1", "2", "3", "0"], athletes: [] }
        ] }
      ]
    }
  };
}

test("weekly scoreboard retries a transient ESPN 403 before normalizing in the browser", async () => {
  let calls = 0;
  const request = async url => {
    calls += 1;
    assert.equal(String(url), "/api/cfb/weekly-scoreboard?week=5");
    if (calls === 1) return new Response("rate limited", { status: 403 });
    return Response.json({ week: 5, games: [{ id: 505 }] });
  };
  const board = await fetchCfbWeeklyScoreboard(5, request);
  assert.equal(calls, 2);
  assert.equal(board.week, 5);
  assert.deepEqual(board.games, [{ id: 505 }]);
});

test("weekly player stats fetch one streamed summary and one history record set per game", async () => {
  const calls = [];
  let active = 0, maximum = 0;
  const request = async url => {
    const value = String(url);
    calls.push(value);
    active++;
    maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, 3));
    active--;
    const parsed = new URL(value, "https://hub.test");
    if (parsed.pathname === "/api/cfb/weekly-summary") {
      const id = Number(parsed.searchParams.get("gameId"));
      return Response.json(summary({ id, week: 5 }));
    }
    if (parsed.pathname === "/api/cfb/weekly-history") {
      const gameId = parsed.searchParams.get("gameId");
      return Response.json([{
        player_id: "10", game_id: gameId, team_id: "194", season: 2026, week: 5,
        season_type: "regular", category: "passing", previous_high: 100,
        complete: true, reason: null, revision: 1,
        captured_at: "2026-10-01T00:00:00Z", source: "CFBD"
      }]);
    }
    throw new Error("Unexpected route: " + parsed.pathname);
  };
  const games = Array.from({ length: 11 }, (_, index) => ({
    id: 100 + index,
    startDate: `2026-10-${String(index + 1).padStart(2, "0")}T18:00:00Z`,
    homeTeamId: 194, awayTeamId: 130, completed: true
  }));
  const rows = await fetchCfbWeeklyPlayerStats(games, 5, request);
  const summaryCalls = calls.filter(url => url.includes("/api/cfb/weekly-summary"));
  const historyCalls = calls.filter(url => url.includes("/api/cfb/weekly-history"));
  assert.equal(summaryCalls.length, games.length);
  assert.equal(historyCalls.length, games.length);
  assert.ok(maximum > 1 && maximum <= 8, `observed concurrency ${maximum}`);
  assert.ok(summaryCalls.every(url => new URL(url, "https://hub.test").searchParams.get("week") === "5"));
  assert.equal(rows.length, games.length * 14);
  for (const game of games) {
    const gameRows = rows.filter(row => row.gameId === game.id);
    const playerRows = gameRows.filter(row => row.playerId !== undefined);
    const teamRows = gameRows.filter(row => row.playerId === undefined);
    assert.equal(playerRows.length, 2);
    assert.equal(teamRows.length, 12);
    assert.deepEqual(playerRows.map(row => row.player).sort(), ["Away QB", "Home QB"]);
    assert.ok(playerRows.every(row => row.stat === "YDS" && row.category === "passing"));
    assert.equal(playerRows.find(row => row.player === "Home QB").seasonHigh, true);
    assert.equal(playerRows.find(row => row.player === "Away QB").seasonHigh, undefined);
    assert.equal(teamRows.filter(row => row.stat === "MARGIN").length, 2);
    assert.equal(teamRows.filter(row => row.stat === "SACKS").length, 2);
  }
});

test("weekly team requests fetch one summary per game and merge game/team identities", async () => {
  const calls = [];
  const request = async url => {
    const value = String(url);
    calls.push(value);
    const parsed = new URL(value, "https://hub.test");
    if (parsed.pathname === "/api/cfb/weekly-scoreboard") {
      return Response.json({ week: 3, games: [
        { id: 301, startDate: "2026-09-19T18:00:00Z", homeTeamId: 194, awayTeamId: 130, completed: true },
        { id: 302, startDate: "2026-09-19T20:00:00Z", homeTeamId: 194, awayTeamId: 130, completed: true }
      ] });
    }
    if (parsed.pathname === "/api/cfb/weekly-summary") {
      const id = Number(parsed.searchParams.get("gameId"));
      return Response.json(summary({ id, week: 3 }));
    }
    throw new Error("Unexpected route: " + parsed.pathname);
  };
  const result = await fetchCfbWeeklyTeamStats(3, request);
  assert.equal(calls[0], "/api/cfb/weekly-scoreboard?week=3");
  assert.equal(calls.filter(url => url.includes("/api/cfb/weekly-summary")).length, 2);
  assert.equal(calls.length, 3);
  assert.equal(result.games, 2);
  assert.equal(result.rows.length, 2);
  assert.equal(result.week, 3);
});

test("Week 7 keeps its retained team snapshot and does not fan out to game summaries", async () => {
  const calls = [];
  const snapshot = { season: 2026, week: 7, games: 55, rows: [], complete: false, snapshot: true };
  const request = async url => {
    calls.push(String(url));
    if (String(url) === "/api/cfb/weekly-scoreboard?week=7") return Response.json({ week: 7, games: [] });
    if (String(url) === "/cfb-team-week7-2026.json") return Response.json(snapshot);
    throw new Error("Unexpected route: " + String(url));
  };
  const result = await fetchCfbWeeklyTeamStats(7, request);
  assert.deepEqual(calls, ["/api/cfb/weekly-scoreboard?week=7", "/cfb-team-week7-2026.json"]);
  assert.equal(result.snapshot, true);
});

test("invalid weeks, malformed game identities and mismatched ESPN summaries fail closed", async () => {
  let calls = 0;
  const request = async url => {
    calls++;
    const parsed = new URL(String(url), "https://hub.test");
    return Response.json(summary({ id: Number(parsed.searchParams.get("gameId")), week: 3 }));
  };
  await assert.rejects(fetchCfbWeeklyTeamStats(0, request), /Invalid/);
  await assert.rejects(fetchCfbWeeklyPlayerStats([{ id: 1, startDate: "2026-09-01T00:00:00Z" }], 15, request), /Invalid/);
  await assert.rejects(fetchCfbWeeklyPlayerStats([{ id: 1, startDate: "bad", homeTeamId: 194, awayTeamId: 130 }], 2, request), /invalid/);
  await assert.rejects(fetchCfbWeeklyPlayerStats([{ id: 1, startDate: "2026-09-12T18:00:00Z", homeTeamId: 194, awayTeamId: 130 }], 2, request), /does not match/);
  assert.equal(calls, 1);
});

test("merging rejects duplicate team/game observations", () => {
  const part = {
    season: 2026, week: 2, games: 1, observedAt: "2026-09-01T00:00:00Z",
    rows: [{ teamId: "espn:cfb:team:1", team: "One", gameId: "espn:cfb:game:1", values: {} }],
    excludedNonFbs: 0, unverifiedTeams: 0, complete: false
  };
  assert.throws(() => mergeCfbWeeklyTeams(2, [part, part]), /Duplicate/);
});

test("Week 7 static asset remains identical to the retained canonical snapshot", async () => {
  const [sourceSnapshot, publicSnapshot] = await Promise.all([
    readFile(new URL("../app/lib/cfb-team-week7-2026.json", import.meta.url), "utf8"),
    readFile(new URL("../public/cfb-team-week7-2026.json", import.meta.url), "utf8")
  ]);
  assert.equal(publicSnapshot, sourceSnapshot);
});
