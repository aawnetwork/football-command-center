import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const contextStub = moduleUrl([
  "export function contextSelection(params, league) {",
  "  return { season: Number(params.get('season')), seasonType: Number(params.get('seasontype')), ...(params.has('week') ? { week: Number(params.get('week')) } : {}) };",
  "}",
  "export function normalizeGameContext(league, event, feed, selection, checkedAt) {",
  "  return { league, season: 2026, eventId: String(event.id), identity: league + ':2026:' + event.id,",
  "    seasonType: 'regular', regularWeek: selection.week ?? event.week?.number ?? null,",
  "    postseasonRound: null, competitionKind: 'regular', competitionLabel: null, kickoffAt: event.date,",
  "    homeTeamId: '194', awayTeamId: '130', status: 'completed', sourceCheckedAt: checkedAt,",
  "    sourceUpdatedAt: null, verified: true, issues: [] };",
  "}"
].join("\n"));
const statusStub = moduleUrl([
  "export function isTeamPlaying() { return false; }",
  "export function possessionSide() { return null; }"
].join("\n"));
let source = await readFile(new URL("../app/lib/cfb-scoreboard-client.ts", import.meta.url), "utf8");
source = source
  .replace('import teamDisplay from "./cfb-team-display-2026.json";',
    'const teamDisplay = { teams: { "194": { name: "Ohio State Buckeyes", logo: "home-logo.png" }, "130": { name: "Michigan Wolverines", logo: "away-logo.png" } } };')
  .replace('import { contextSelection, normalizeGameContext } from "./game-context";',
    'import { contextSelection, normalizeGameContext } from "' + contextStub + '";')
  .replace('import { isTeamPlaying, possessionSide } from "./gameday-status";',
    'import { isTeamPlaying, possessionSide } from "' + statusStub + '";');
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
const { normalizeCfbScoreboard } = await import(moduleUrl(js));

function event(id, date, week = 2) {
  return {
    id: String(id), date, season: { year: 2026, type: 2 }, week: { number: week },
    competitions: [{
      id: String(id),
      status: { type: { state: "post", name: "STATUS_FINAL", completed: true } },
      competitors: [
        { homeAway: "home", team: { id: "194", displayName: "Ohio State", logo: "home.png" }, score: "35", records: [{ summary: "10-2" }] },
        { homeAway: "away", team: { id: "130", displayName: "Michigan", logo: "away.png" }, score: "21", records: [{ summary: "8-4" }] }
      ]
    }]
  };
}

function cfbdGame(id, week, startDate = "2026-09-12T18:00:00Z") {
  return {
    id,
    season: 2026,
    week,
    seasonType: "regular",
    startDate,
    homeId: 194,
    awayId: 130,
    homeTeam: "Ohio State",
    awayTeam: "Michigan",
    homePoints: 35,
    awayPoints: 21,
    completed: true,
    neutralSite: false
  };
}

test("ESPN scoreboard normalization preserves the existing CFB game contract", () => {
  const result = normalizeCfbScoreboard({
    season: { year: 2026, type: 2 }, week: { number: 2 },
    events: [event(123, "2026-09-12T18:00:00Z")]
  }, 2);
  assert.equal(result.week, 2);
  assert.equal(result.season, 2026);
  assert.equal(result.seasonType, 2);
  assert.equal(result.games.length, 1);
  const game = result.games[0];
  assert.equal(game.id, 123);
  assert.equal(game.homeTeam, "Ohio State");
  assert.equal(game.awayTeam, "Michigan");
  assert.equal(game.homeTeamId, "194");
  assert.equal(game.awayTeamId, "130");
  assert.equal(game.homeLogo, "home.png");
  assert.equal(game.awayLogo, "away.png");
  assert.equal(game.homePoints, 35);
  assert.equal(game.awayPoints, 21);
  assert.equal(game.homeRecord, "10-2");
  assert.equal(game.awayRecord, "8-4");
  assert.equal(game.context.verified, true);
  assert.equal(result.contextCoverage.complete, false);
});

test("CFBD regular-season scoreboard normalization restores weekly games and team identity", () => {
  const result = normalizeCfbScoreboard([cfbdGame(401, 2)], 2);
  assert.equal(result.week, 2);
  assert.equal(result.season, 2026);
  assert.equal(result.seasonType, 2);
  assert.equal(result.games.length, 1);
  const game = result.games[0];
  assert.equal(game.id, 401);
  assert.equal(game.homeTeam, "Ohio State Buckeyes");
  assert.equal(game.awayTeam, "Michigan Wolverines");
  assert.equal(game.homeTeamId, "194");
  assert.equal(game.awayTeamId, "130");
  assert.equal(game.homeLogo, "home-logo.png");
  assert.equal(game.awayLogo, "away-logo.png");
  assert.equal(game.homePoints, 35);
  assert.equal(game.awayPoints, 21);
  assert.equal(game.completed, true);
  assert.equal(game.live, false);
  assert.equal(game.context.verified, true);
  assert.equal(result.contextCoverage.complete, false);
});

test("CFBD Week 0 and Week 1 are distinguished by their actual API week numbers", () => {
  const raw = [cfbdGame(100, 0, "2026-08-29T18:00:00Z"), cfbdGame(101, 1, "2026-09-05T18:00:00Z")];
  assert.deepEqual(normalizeCfbScoreboard(raw, 0).games.map(game => game.id), [100]);
  assert.deepEqual(normalizeCfbScoreboard(raw, 1).games.map(game => game.id), [101]);
});

test("CFBD normalization excludes records outside the selected season week", () => {
  const raw = [cfbdGame(200, 2), cfbdGame(201, 3), { ...cfbdGame(202, 2), season: 2025 }];
  assert.deepEqual(normalizeCfbScoreboard(raw, 2).games.map(game => game.id), [200]);
});

test("ESPN Week 0 and Week 1 remain separated by the 2026 kickoff cutoff", () => {
  const raw = {
    season: { year: 2026, type: 2 }, week: { number: 1 },
    events: [
      event(100, "2026-08-29T18:00:00Z", 1),
      event(101, "2026-09-05T18:00:00Z", 1)
    ]
  };
  assert.deepEqual(normalizeCfbScoreboard(raw, 0).games.map(game => game.id), [100]);
  assert.deepEqual(normalizeCfbScoreboard(raw, 1).games.map(game => game.id), [101]);
});
