import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const route = await readFile(new URL('../app/api/player-stats/route.ts', import.meta.url), 'utf8');
const compile = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText).toString('base64');

const executable = route
  .replace("import {indexCfbHistory,loadCfbPreviousHighs,seasonHighEligible} from '../../lib/cfb-history';", `
    const indexCfbHistory = () => ({});
    const loadCfbPreviousHighs = async () => [];
    const seasonHighEligible = () => false;
  `)
  .replace('import { NextResponse } from "next/server";', 'const NextResponse = { json: Response.json };')
  .replace('import { createCfbPlayerStatsFlights } from "../../lib/cfb-player-stats-flight";', 'const createCfbPlayerStatsFlights = () => (_request, load) => load();')
  .replace('import { isTeamPlaying } from "../../lib/gameday-status";', 'const isTeamPlaying = () => false;');

const { GET } = await import(compile(executable));

const events = [
  { id: '100', date: '2026-08-29T18:00:00Z', season: { year: 2026, type: 2 }, week: { number: 1 }, competitions: [{ competitors: [{ homeAway: 'home', team: { id: '1', displayName: 'Home' } }, { homeAway: 'away', team: { id: '2', displayName: 'Away' }] }] },
  { id: '101', date: '2026-09-05T18:00:00Z', season: { year: 2026, type: 2 }, week: { number: 1 }, competitions: [{ competitors: [{ homeAway: 'home', team: { id: '1', displayName: 'Home' } }, { homeAway: 'away', team: { id: '2', displayName: 'Away' }] }] },
  { id: '102', date: '2026-09-12T18:00:00Z', season: { year: 2026, type: 2 }, week: { number: 2 }, competitions: [{ competitors: [{ homeAway: 'home', team: { id: '1', displayName: 'Home' } }, { homeAway: 'away', team: { id: '2', displayName: 'Away' }] }] },
  { id: '114', date: '2026-11-28T18:00:00Z', season: { year: 2026, type: 2 }, week: { number: 14 }, competitions: [{ competitors: [{ homeAway: 'home', team: { id: '1', displayName: 'Home' } }, { homeAway: 'away', team: { id: '2', displayName: 'Away' }] }] }
];

function summary(id) {
  return {
    header: {
      id,
      competitions: [{ competitors: [{ homeAway: 'home', team: { displayName: 'Home' } }, { homeAway: 'away', team: { displayName: 'Away' } }] }]
    },
    boxscore: {
      players: [{
        team: { id: '1', displayName: 'Home' },
        statistics: [{ name: 'passing', labels: ['YDS'], athletes: [{ athlete: { id: '10', displayName: 'Test Player' }, stats: ['123'] }] }]
      }]
    }
  };
}

test('weekly player Stats requests the explicit 2026 week and returns only that week', async () => {
  const originalFetch = globalThis.fetch;
  const scoreboardRequests = [];
  const summaryRequests = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/scoreboard')) {
      scoreboardRequests.push(url);
      return Response.json({ season: { year: 2026, type: 2 }, events: events.filter(event => {
        const requested = Number(url.searchParams.get('week'));
        return requested === 1 ? true : event.week.number === requested;
      }) });
    }
    const id = url.searchParams.get('event');
    summaryRequests.push(id);
    return Response.json(summary(id));
  };

  try {
    for (const [selectedWeek, expectedIds, expectedEspnWeek] of [
      [0, ['100'], '1'],
      [1, ['101'], '1'],
      [2, ['102'], '2'],
      [14, ['114'], '14']
    ]) {
      scoreboardRequests.length = 0;
      summaryRequests.length = 0;
      const response = await GET(new Request(`https://hub.test/api/player-stats?week=${selectedWeek}`));
      assert.equal(response.status, 200);
      const rows = await response.json();
      assert.deepEqual([...new Set(rows.map(row => String(row.gameId)))], expectedIds);
      assert.deepEqual(summaryRequests, expectedIds);
      assert.equal(scoreboardRequests.length, 1);
      assert.equal(scoreboardRequests[0].searchParams.get('year'), '2026');
      assert.equal(scoreboardRequests[0].searchParams.get('seasontype'), '2');
      assert.equal(scoreboardRequests[0].searchParams.get('week'), expectedEspnWeek);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('weekly player Stats rejects invalid week values without contacting ESPN', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('unexpected upstream request'); };
  try {
    for (const week of ['-1', '17', 'abc']) {
      const response = await GET(new Request(`https://hub.test/api/player-stats?week=${week}`));
      assert.equal(response.status, 400);
    }
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
