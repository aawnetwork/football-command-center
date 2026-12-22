import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;

const membershipSource = await readFile(new URL("../app/lib/cfb-weekly-team-stats.ts", import.meta.url), "utf8");
const membershipStub = 'const membership = { teams: { "194": { name: "Home", fbs: true }, "130": { name: "Away", fbs: true } } };';
const teamStatsSource = membershipSource.replace(
  "import membership from './cfb-team-membership-2026.json';",
  membershipStub
);
const teamStatsUrl = moduleUrl(compile(teamStatsSource));

const scoreboardStub = moduleUrl([
  "export function normalizeCfbScoreboard(raw, week) {",
  "  return { week, games: raw.map(game => ({",
  "    id: Number(game.id), startDate: game.startDate, homeTeamId: String(game.homeId), awayTeamId: String(game.awayId),",
  "    homeTeam: game.homeTeam, awayTeam: game.awayTeam, homePoints: game.homePoints, awayPoints: game.awayPoints,",
  "    completed: game.completed === true, live: false",
  "  })) };",
  "}"
].join("\n"));

let fetchSource = await readFile(new URL("../app/lib/cfb-weekly-fetch.ts", import.meta.url), "utf8");
fetchSource = fetchSource
  .replace('import { normalizeCfbScoreboard } from "./cfb-scoreboard-client";',
    'import { normalizeCfbScoreboard } from "' + scoreboardStub + '";')
  .replace('import { projectCfbWeeklyTeams } from "./cfb-weekly-team-stats";',
    'import { projectCfbWeeklyTeams } from "' + teamStatsUrl + '";');
const { fetchCfbWeeklyTeamStats } = await import(moduleUrl(compile(fetchSource)));

function cfbdTeam(name, side, players) {
  return {
    team: name,
    homeAway: side,
    points: side === "home" ? 20 : 10,
    categories: [
      { name: "passing", types: [{ name: "YDS", athletes: [{ id: side === "home" ? "10" : "20", name: name + " QB", stat: side === "home" ? "123" : "99" }] }, { name: "INT", athletes: [] }] },
      { name: "rushing", types: [{ name: "YDS", athletes: [{ id: side === "home" ? "11" : "21", name: name + " RB", stat: side === "home" ? "77" : "50" }] }] },
      { name: "defensive", types: [
        { name: "TOT", athletes: [{ id: side === "home" ? "12" : "22", name: name + " LB", stat: side === "home" ? "8" : "7" }] },
        { name: "SACKS", athletes: [{ id: side === "home" ? "12" : "22", name: name + " LB", stat: side === "home" ? "2" : "1" }] },
        { name: "TFL", athletes: [{ id: side === "home" ? "12" : "22", name: name + " LB", stat: side === "home" ? "3" : "2" }] },
        { name: "PD", athletes: [{ id: side === "home" ? "13" : "23", name: name + " DB", stat: side === "home" ? "4" : "3" }] },
        { name: "TD", athletes: [{ id: side === "home" ? "13" : "23", name: name + " DB", stat: side === "home" ? "1" : "0" }] },
      ] },
      { name: "fumbles", types: [{ name: "LOST", athletes: [] }] },
    ],
  };
}

function cfbdTeamBox(id) {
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

test("CFBD weekly player data projects complete per-game team boxscore values", async () => {
  const schedule = [{
    id: 401,
    season: 2026,
    week: 1,
    seasonType: "regular",
    startDate: "2026-08-29T18:00:00Z",
    homeId: 194,
    awayId: 130,
    homeTeam: "Home",
    awayTeam: "Away",
    homePoints: 20,
    awayPoints: 10,
    completed: true,
  }];
  const players = [{
    id: 401,
    teams: [
      cfbdTeam("Home", "home"),
      cfbdTeam("Away", "away"),
    ],
  }];
  const teamStats = [cfbdTeamBox(401)];
  const request = async url => {
    const path = String(url);
    if (path === "/api/cfb/weekly-scoreboard?week=0") return Response.json(schedule);
    if (path === "/api/cfb/weekly-players?week=0") return Response.json(players);
    if (path === "/api/cfb/weekly-teams?week=0") return Response.json(teamStats);
    throw new Error("Unexpected request: " + path);
  };

  const result = await fetchCfbWeeklyTeamStats(0, request);
  assert.equal(result.season, 2026);
  assert.equal(result.week, 0);
  assert.equal(result.games, 1);
  assert.equal(result.rows.length, 2);
  assert.equal(result.excludedNonFbs, 0);
  assert.equal(result.unverifiedTeams, 0);

  const home = result.rows.find(row => row.teamId === "espn:cfb:team:194");
  const away = result.rows.find(row => row.teamId === "espn:cfb:team:130");
  assert.ok(home);
  assert.ok(away);
  assert.equal(home.values["total-offense"], 200);
  assert.equal(home.values["passing-offense"], 123);
  assert.equal(home.values["rushing-offense"], 77);
  assert.equal(home.values["total-defense"], 8);
  assert.equal(home.values.sacks, 2);
  assert.equal(home.values["yards-allowed"], 149);
  assert.equal(home.values["scoring-defense"], 10);
  assert.equal(away.values["total-offense"], 149);
  assert.equal(away.values["passing-offense"], 99);
  assert.equal(away.values["rushing-offense"], 50);
  assert.equal(away.values["total-defense"], 7);
  assert.equal(away.values.sacks, 1);
  assert.equal(away.values["yards-allowed"], 200);
  assert.equal(away.values["scoring-defense"], 20);
});
