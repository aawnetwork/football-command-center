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
    const indexCfbHistory = () => new Map();
    const loadCfbPreviousHighs = async () => [];
    const seasonHighEligible = () => false;
  `)
  .replace('import { NextResponse } from "next/server";', 'const NextResponse = { json: (body, init) => new Response(JSON.stringify(body), init) };')
  .replace('import { createCfbPlayerStatsFlights } from "../../lib/cfb-player-stats-flight";', 'const createCfbPlayerStatsFlights = () => (_request, load) => load();')
  .replace('import { isTeamPlaying } from "../../lib/gameday-status";', 'const isTeamPlaying = () => false;');

const { GET } = await import(compile(executable));

const event = (id, date, week) => ({
  id,
  date,
  season: { year: 2026, type: 2 },
  week: { number: week },
  competitions: [{
    competitors: [
      { homeAway: 'home', team: { id: '1', displayName: 'Home' } },
      { homeAway: 'away', team: { id: '2', displayName: 'Away' } }
    ]
  }]
});
const events = [
  event('100', '2026-08-29T18:00:00Z', 1),
  event('101', '2026-09-05T18:00:00Z', 1),
  event('102', '2026-09-12T18:00:00Z', 2),
  event('114', '2026-11-28T18:00:00Z', 14)
];

function summary(id) {
  return {
    header: {
      id,
      competitions: [{
        competitors: [
          { homeAway: 'home', team: { displayName: 'Home' } },
          { homeAway: 'away', team: { displayName: 'Away' } }
        ]
      }]
    },
    boxscore: {
      players: [{
        team: { id: '1', displayName: 'Home' },
        statistics: [{
          name: 'passing',
          labels: ['YDS'],
          athletes: [{ athlete: { id: '10', displayName: 'Test Player' }, stats: ['123'] }]
        }]
      }]
    }
  };
}

test('legacy weekly player-stat fan-out is rejected before contacting ESPN', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('unexpected upstream request'); };
  try {
    for (const week of ['0', '1', '2', '14']) {
      const response = await GET(new Request(`https://hub.test/api/player-stats?week=${week}`));
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /one-game request/);
    }
    assert.equal(calls, 0);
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
