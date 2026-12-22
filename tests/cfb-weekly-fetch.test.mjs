import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const teamProjectorUrl = moduleUrl([
  "export function projectCfbWeeklyTeams(board, summaries, week) {",
  "  const event = board.events[0];",
  "  return { season: 2026, week, games: 1, observedAt: '2026-09-20T00:00:00.000Z',",
  "    rows: [{ teamId: 'espn:cfb:team:194', team: 'Home', gameId: 'espn:cfb:game:' + event.id, values: { 'total-offense': 100 } }],",
  "    excludedNonFbs: 0, unverifiedTeams: 0, excludedTeamIds: [], unverifiedTeamIds: [],",
  "    complete: false, pendingTeams: [], completedTeams: [] };",
  "}"
].join("\n"));
const scoreboardNormalizerUrl = moduleUrl([
  "export function normalizeCfbScoreboard(raw, week) {",
  "  const rows = Array.isArray(raw) ? raw : (raw.games || []);",
  "  const games = rows.map(game => Array.isArray(raw) ? ({",
  "    id: Number(game.id), startDate: game.startDate, homeTeamId: String(game.homeId), awayTeamId: String(game.awayId),",
  "    homeTeam: game.homeTeam, awayTeam: game.awayTeam, homePoints: game.homePoints, awayPoints: game.awayPoints,",
  "    completed: game.completed === true, live: false",
  "  }) : game);",
  "  return { week: week ?? (typeof raw.week === \"number\" ? raw.week : raw.week?.number ?? null), games };",
  "}"
].join("\n"));
let source = await readFile(new URL("../app/lib/cfb-weekly-fetch.ts", import.meta.url), "utf8");
source = source
  .replace('import { normalizeCfbScoreboard } from "./cfb-scoreboard-client";', 'import { normalizeCfbScoreboard } from "' + scoreboardNormalizerUrl + '";')
  .replace('import { projectCfbWeeklyTeams } from "./cfb-weekly-team-stats";', 'import { projectCfbWeeklyTeams } from "' + teamProjectorUrl + '";');
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
const { fetchCfbWeeklyPlayerStats, fetchCfbWeeklyTeamStats, fetchCfbWeeklyScoreboard, mergeCfbWeeklyTeams } =
  await import(moduleUrl(js));

function scheduleGame(id, week = 5) {
  return {
    id,
    startDate: "2026-10-10T18:00:00Z",
    homeTeamId: "194",
    awayTeamId: "130",
    homeTeam: "Home",
    awayTeam: "Away",
    homePoints: 20,
    awayPoints: 10,
    completed: true,
    live: false,
  };
}

function cfbdPlayerGame(id) {
  const team = (name, side, playerId, playerName, yards) => ({
    team: name,
    homeAway: side,
    points: side === "home" ? 20 : 10,
    categories: [
      {
        name: "passing",
        types: [
          { name: "YDS", athletes: [{ id: String(playerId), name: playerName, stat: String(yards) }] },
          { name: "INT", athletes: [] },
        ],
      },
      {
        name: "defensive",
        types: [
          { name: "TOT", athletes: [] },
          { name: "SACKS", athletes: [] },
          { name: "TFL", athletes: [] },
          { name: "PD", athletes: [] },
          { name: "TD", athletes: [] },
        ],
      },
      { name: "fumbles", types: [{ name: "LOST", athletes: [] }] },
    ],
  });
  return {
    id,
    teams: [
      team("Home", "home", 10, "Home QB", 123),
      team("Away", "away", 20, "Away QB", 99),
    ],
  };
}

function cfbdTeamGame(id) {
  return {
    id,
    teams: [
      { teamId: 194, team: "Home", homeAway: "home", points: 20, stats: [
        { category: "totalYards", stat: "200" },
        { category: "netPassingYards", stat: "123" },
        { category: "rushingYards", stat: "77" },
        { category: "turnovers", stat: "0" },
      ] },
      { teamId: 130, team: "Away", homeAway: "away", points: 10, stats: [
        { category: "totalYards", stat: "149" },
        { category: "netPassingYards", stat: "99" },
        { category: "rushingYards", stat: "50" },
        { category: "turnovers", stat: "0" },
      ] },
    ],
  };
}

function cfbdScheduleGame(id, week = 3) {
  return {
    id,
    season: 2026,
    week,
    seasonType: "regular",
    startDate: "2026-09-19T18:00:00Z",
    homeId: 194,
    awayId: 130,
    homeTeam: "Home",
    awayTeam: "Away",
    homePoints: 20,
    awayPoints: 10,
    completed: true,
  };
}

test("weekly scoreboard fetches one CFBD regular-season schedule response", async () => {
  let calls = 0;
  const request = async url => {
    calls += 1;
    assert.equal(String(url), "/api/cfb/weekly-scoreboard?week=5");
    return Response.json([cfbdScheduleGame(505, 5)]);
  };
  const board = await fetchCfbWeeklyScoreboard(5, request);
  assert.equal(calls, 1);
  assert.equal(board.week, 5);
  assert.equal(board.games.length, 1);
  assert.equal(board.games[0].id, 505);
  await assert.rejects(fetchCfbWeeklyScoreboard(17, request), /Invalid/);
  assert.equal(calls, 1);
});

test("Week 0 team statistics retain AAW Week 0 while using the shared CFBD opening-week feeds", async () => {
  const game = { ...cfbdScheduleGame(250, 0), startDate: "2026-08-29T18:00:00Z" };
  const calls = [];
  const request = async url => {
    const value = String(url); calls.push(value);
    if (value === "/api/cfb/weekly-scoreboard?week=0") return Response.json([game]);
    if (value === "/api/cfb/weekly-players?week=0") return Response.json([cfbdPlayerGame(250)]);
    if (value === "/api/cfb/weekly-teams?week=0") return Response.json([cfbdTeamGame(250)]);
    throw new Error("Unexpected route: " + value);
  };
  const result = await fetchCfbWeeklyTeamStats(0, request);
  assert.equal(result.week, 0);
  assert.equal(result.games, 1);
  assert.deepEqual(calls, [
    "/api/cfb/weekly-scoreboard?week=0",
    "/api/cfb/weekly-players?week=0",
    "/api/cfb/weekly-teams?week=0"
  ]);
});
test("weekly player stats use one CFBD feed and one batched history lookup", async () => {
  const calls = [];
  const games = Array.from({ length: 11 }, (_, index) => scheduleGame(100 + index));
  const rawGames = games.map(game => cfbdPlayerGame(game.id));
  const rawTeamGames = games.map(game => cfbdTeamGame(game.id));
  const request = async url => {
    const value = String(url);
    calls.push(value);
    const parsed = new URL(value, "https://hub.test");
    if (parsed.pathname === "/api/cfb/weekly-players") {
      assert.equal(parsed.searchParams.get("week"), "5");
      return Response.json(rawGames);
    }
    if (parsed.pathname === "/api/cfb/weekly-teams") {
      assert.equal(parsed.searchParams.get("week"), "5");
      return Response.json(rawTeamGames);
    }
    if (parsed.pathname === "/api/cfb/weekly-history") {
      assert.equal(parsed.searchParams.get("gameIds"), games.map(game => game.id).join(","));
      return Response.json(games.map(game => ({
        player_id: "10", game_id: String(game.id), team_id: "194", season: 2026, week: 5,
        season_type: "regular", category: "passing", previous_high: 100,
        complete: true, reason: null, revision: 1,
        captured_at: "2026-10-01T00:00:00Z", source: "CFBD"
      })));
    }
    throw new Error("Unexpected route: " + parsed.pathname);
  };

  const rows = await fetchCfbWeeklyPlayerStats(games, 5, request);
  assert.equal(calls.length, 3);
  assert.ok(calls.some(url => url.includes("/api/cfb/weekly-players")));
  assert.ok(calls.some(url => url.includes("/api/cfb/weekly-teams")));
  assert.ok(calls.some(url => url.includes("/api/cfb/weekly-history")));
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

test("weekly team view uses one CFBD schedule and one weekly player-stat feed", async () => {
  const calls = [];
  const schedule = [cfbdScheduleGame(301), cfbdScheduleGame(302)];
  const players = schedule.map(game => cfbdPlayerGame(game.id));
  const teamStats = schedule.map(game => cfbdTeamGame(game.id));
  const request = async url => {
    const value = String(url);
    calls.push(value);
    const parsed = new URL(value, "https://hub.test");
    if (parsed.pathname === "/api/cfb/weekly-scoreboard") return Response.json(schedule);
    if (parsed.pathname === "/api/cfb/weekly-players") return Response.json(players);
    if (parsed.pathname === "/api/cfb/weekly-teams") return Response.json(teamStats);
    throw new Error("Unexpected route: " + parsed.pathname);
  };
  const result = await fetchCfbWeeklyTeamStats(3, request);
  assert.equal(calls.length, 3);
  assert.equal(result.games, 2);
  assert.equal(result.rows.length, 2);
  assert.equal(result.week, 3);
});

test("postseason Team Stats retain the existing ESPN team-view route", async () => {
  const calls = [];
  const postseason = { season: 2026, week: 15, games: 2, observedAt: "2026-12-20T00:00:00Z", rows: [], excludedNonFbs: 0, unverifiedTeams: 0, complete: false };
  const request = async url => {
    calls.push(String(url));
    assert.equal(String(url), "/api/player-stats?view=teams&week=15");
    return Response.json(postseason);
  };
  const result = await fetchCfbWeeklyTeamStats(15, request);
  assert.deepEqual(calls, ["/api/player-stats?view=teams&week=15"]);
  assert.equal(result.week, 15);
});
test("Current Week falls back to ESPN Team Stats when the current slate is postseason", async () => {
  const calls = [];
  const postseason = { season: 2026, week: 16, games: 1, rows: [], complete: false };
  const request = async url => {
    const value = String(url); calls.push(value);
    if (value === "/api/cfb/weekly-scoreboard") return Response.json({ week: { number: 16 }, games: [{ id: 901, completed: false }] });
    if (value === "/api/player-stats?view=teams&week=16") return Response.json(postseason);
    throw new Error("Unexpected route: " + value);
  };
  const result = await fetchCfbWeeklyTeamStats(null, request);
  assert.deepEqual(calls, ["/api/cfb/weekly-scoreboard", "/api/player-stats?view=teams&week=16"]);
  assert.equal(result.week, 16);
  assert.equal(result.refreshable, true);
});
test("Week 7 uses its retained static team snapshot without upstream requests", async () => {
  const calls = [];
  const snapshot = { season: 2026, week: 7, games: 55, rows: [], complete: false, snapshot: true };
  const request = async url => {
    calls.push(String(url));
    if (String(url) === "/cfb-team-week7-2026.json") return Response.json(snapshot);
    throw new Error("Unexpected route: " + String(url));
  };
  const result = await fetchCfbWeeklyTeamStats(7, request);
  assert.deepEqual(calls, ["/cfb-team-week7-2026.json"]);
  assert.equal(result.snapshot, true);
  assert.equal(result.refreshable, false);
});

test("invalid weeks, duplicate game IDs and missing completed-game stats fail closed", async () => {
  let calls = 0;
  const request = async url => {
    calls += 1;
    const parsed = new URL(String(url), "https://hub.test");
    if (parsed.pathname === "/api/cfb/weekly-players") return Response.json([]);
    if (parsed.pathname === "/api/cfb/weekly-teams") return Response.json([]);
    if (parsed.pathname === "/api/cfb/weekly-history") return Response.json([]);
    throw new Error("Unexpected route: " + parsed.pathname);
  };
  await assert.rejects(fetchCfbWeeklyTeamStats(-1, request), /Invalid/);
  await assert.rejects(fetchCfbWeeklyPlayerStats([scheduleGame(1)], 15, request), /Invalid/);
  await assert.rejects(fetchCfbWeeklyPlayerStats([scheduleGame(1), scheduleGame(1)], 2, request), /duplicated/);
  await assert.rejects(fetchCfbWeeklyPlayerStats([scheduleGame(1)], 2, request), /missing completed game/);
  assert.equal(calls, 3);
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
