const baseUrl = (process.env.AAW_CFB_PREVIEW_URL ?? "https://fix-cfb-weekly-cpu-safe-recheck-2026122-football-command-center.aawnetworkhq.workers.dev").replace(/\/$/, "");
const timeoutMs = 30_000;

async function getJson(path) {
  const response = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  return response.json();
}

const results = [];
for (let week = 2; week <= 14; week += 1) {
  const schedule = await getJson(`/api/scoreboard?week=${week}`);
  const games = Array.isArray(schedule.games) ? schedule.games : [];
  if (games.length === 0) throw new Error(`Week ${week} returned no scoreboard games.`);

  const game = games[0];
  if (!Number.isSafeInteger(Number(game.id)) || !game.startDate) {
    throw new Error(`Week ${week} returned an invalid first game identity.`);
  }

  const playerParams = new URLSearchParams({
    gameId: String(game.id),
    week: String(week),
    date: game.startDate,
    historyGameIds: games.map(item => String(item.id)).join(","),
  });
  const playerRows = await getJson(`/api/player-stats?${playerParams.toString()}`);
  if (!Array.isArray(playerRows)) throw new Error(`Week ${week} player route did not return an array.`);

  const teamParams = new URLSearchParams({
    view: "teams",
    gameId: String(game.id),
    week: String(week),
    date: game.startDate,
  });
  const teamData = await getJson(`/api/player-stats?${teamParams.toString()}`);
  if (!Array.isArray(teamData.rows)) throw new Error(`Week ${week} team route did not return rows.`);

  results.push({
    week,
    scheduledGames: games.length,
    sampleGameId: String(game.id),
    playerRows: playerRows.length,
    teamRows: teamData.rows.length,
  });
}

console.log(`CFB weekly preview smoke test passed: ${JSON.stringify(results)}`);
