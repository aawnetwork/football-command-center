import test from 'node:test';
import assert from 'node:assert/strict';

const scoreboardUrl = week => {
  const url = new URL('https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard');
  url.searchParams.set('year', '2026');
  url.searchParams.set('seasontype', '2');
  url.searchParams.set('groups', '80');
  url.searchParams.set('week', String(week === 0 ? 1 : week));
  return url;
};

async function readJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(25_000), headers: { accept: 'application/json' } });
  assert.equal(response.ok, true, `ESPN returned HTTP ${response.status} for ${url}`);
  return response.json();
}

test('ESPN publishes 2026 FBS weekly game and player-boxscore data for every regular-season week', async () => {
  const observations = await Promise.all(Array.from({ length: 15 }, async (_, week) => {
    const board = await readJson(scoreboardUrl(week));
    assert.equal(board.season?.year, 2026, `Week ${week}: ESPN season envelope`);
    assert.equal(board.season?.type, 2, `Week ${week}: ESPN regular-season envelope`);
    let events = board.events ?? [];
    if (week === 0) events = events.filter(event => typeof event.date === 'string' && event.date < '2026-09-01T00:00:00.000Z');
    if (week === 1) events = events.filter(event => typeof event.date === 'string' && event.date >= '2026-09-01T00:00:00.000Z');
    assert.ok(events.length > 0, `Week ${week}: ESPN returned no FBS games`);
    for (const event of events) {
      assert.equal(event.season?.year ?? board.season.year, 2026, `Week ${week}: event season mismatch`);
      assert.equal(event.season?.type ?? board.season.type, 2, `Week ${week}: event season type mismatch`);
      if (week >= 2) assert.equal(event.week?.number ?? board.week?.number, week, `Week ${week}: event week mismatch`);
    }
    const sample = events[0];
    const summary = await readJson(new URL(`https://site.api.espn.com/apis/site/v2/sports/football/college-football/summary?event=${encodeURIComponent(sample.id)}`));
    assert.ok(Array.isArray(summary.boxscore?.players) && summary.boxscore.players.length > 0, `Week ${week}: sampled game has no player boxscore`);
    assert.ok(summary.boxscore.players.some(team => (team.statistics ?? []).some(category => (category.athletes ?? []).length > 0)), `Week ${week}: sampled player boxscore has no athlete stats`);
    return { week, games: events.length, sampleGame: String(sample.id) };
  }));
  assert.deepEqual(observations.map(row => row.week), Array.from({ length: 15 }, (_, week) => week));
});
