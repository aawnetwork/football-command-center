import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const contextStub = moduleUrl(`
export function contextSelection(params, league) {
  return { season: Number(params.get("season")), seasonType: Number(params.get("seasontype")), ...(params.has("week") ? { week: Number(params.get("week")) } : {}) };
}
export function normalizeGameContext(league, event, feed, selection, checkedAt) {
  return { league, season: 2026, eventId: String(event.id), identity: league + ":2026:" + event.id,
    seasonType: "regular", regularWeek: selection.week ?? event.week?.number ?? null,
    postseasonRound: null, competitionKind: "regular", competitionLabel: null, kickoffAt: event.date,
    homeTeamId: "194", awayTeamId: "130", status: "completed", sourceCheckedAt: checkedAt,
    sourceUpdatedAt: null, verified: true, issues: [] };
}
`);
const statusStub = moduleUrl(`
export function isTeamPlaying() { return false; }
export function possessionSide() { return null; }
`);
let source = await readFile(new URL("../app/lib/cfb-scoreboard-client.ts", import.meta.url), "utf8");
source = source
  .replace('import { contextSelection, normalizeGameContext } from "./game-context";', `import { contextSelection, normalizeGameContext } from "${contextStub}";`)
  .replace('import { isTeamPlaying, possessionSide } from "./gameday-status";', `import { isTeamPlaying, possessionSide } from "${statusStub}";`);
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
const { normalizeCfbScoreboard } = await import(moduleUrl(js));

function event(id, date, week = 2) {
  return {
    id: String(id), date, season: { year: 2026, type: 2 }, week: { number: week },
    competitions: [{
      status: { type: { state: "post", name: "STATUS_FINAL", completed: true } },
      competitors: [
        { homeAway: "home", team: { id: "194", displayName: "Ohio State", logo: "home.png" }, score: "35", records: [{ summary: "10-2" }] },
        { homeAway: "away", team: { id: "130", displayName: "Michigan", logo: "away.png" }, score: "21", records: [{ summary: "8-4" }] }
      ]
    }]
  };
}

test("client scoreboard normalization preserves the existing CFB game contract", () => {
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

test("Week 0 and Week 1 remain separated by the 2026 kickoff cutoff", () => {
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
