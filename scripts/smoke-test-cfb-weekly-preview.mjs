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
  const teamIds = [game.homeTeamId, game.awayTeamId].map(value => String(value ?? ""));
  if (!Number.isSafeInteger(Number(game.id)) || !game.startDate || teamIds.some(id => !/^[1-9]\\d*$/.test(id)) || teamIds[0] === teamIds[1]) {
    throw new Error(`Week ${week} returned an invalid first game/team identity.`);
  }

  const historyGameIds = games.map(item => String(item.id)).join(",");
  const playerParts = await Promise.all(teamIds.map(async teamId => {
    const playerParams = new URLSearchParams({
      gameId: String(game.id),
      teamId,
      week: String(week),
      date: game.startDate,
      historyGameIds,
    });
    const rows = await getJson(`/api/player-stats?${playerParams.toString()}`);
    if (!Array.isArray(rows)) throw new Error(`Week ${week} player route did not return an array for team ${teamId}.`);
    return rows;
  }));
  const playerRows = playerParts.flat();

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
