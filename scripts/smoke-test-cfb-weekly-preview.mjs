const baseUrl = (process.env.AAW_CFB_PREVIEW_URL ?? "https://fix-cfb-weekly-cpu-safe-recheck-2026122-football-command-center.aawnetworkhq.workers.dev").replace(/\\/$/, "");
const timeoutMs = 30_000;

async function getJson(path) {
  const response = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  return response.json();
}

const results = [];
for (let week = 2; week <= 14; week += 1) {
  const schedule = await getJson(`/api/cfb/weekly-scoreboard?week=${week}`);
  const games = Array.isArray(schedule.events) ? schedule.events : [];
  if (games.length === 0) throw new Error(`Week ${week} returned no scoreboard games.`);

  const game = games[0];
  const competition = game.competitions?.[0];
  const participants = competition?.competitors ?? [];
  const home = participants.find(team => team.homeAway === "home");
  const away = participants.find(team => team.homeAway === "away");
  const teamIds = [home?.team?.id, away?.team?.id].map(value => String(value ?? ""));
  if (
    !Number.isSafeInteger(Number(game.id)) ||
    !game.date ||
    teamIds.some(id => !/^[1-9]\\d*$/.test(id)) ||
    teamIds[0] === teamIds[1]
  ) {
    throw new Error(`Week ${week} returned an invalid first game/team identity.`);
  }

  const params = new URLSearchParams({
    gameId: String(game.id),
    week: String(week),
    date: game.date,
    completed: String(competition?.status?.type?.completed === true)
  });
  const summary = await getJson(`/api/cfb/weekly-summary?${params.toString()}`);
  if (
    String(summary.header?.id) !== String(game.id) ||
    summary.header?.season?.year !== 2026 ||
    summary.header?.season?.type !== 2 ||
    Number(summary.header?.week) !== week ||
    !Array.isArray(summary.header?.competitions?.[0]?.competitors) ||
    summary.header.competitions[0].competitors.length !== 2
  ) {
    throw new Error(`Week ${week} returned a mismatched ESPN game summary.`);
  }

  const history = await getJson(`/api/cfb/weekly-history?gameId=${encodeURIComponent(String(game.id))}`);
  if (!Array.isArray(history)) throw new Error(`Week ${week} history response was not an array.`);

  const playerRows = (summary.boxscore?.players ?? []).reduce(
    (total, team) => total + (team.statistics ?? []).reduce(
      (teamTotal, category) => teamTotal + (category.athletes ?? []).reduce(
        (categoryTotal, athlete) => categoryTotal + (athlete.stats ?? []).length,
        0
      ),
      0
    ),
    0
  );
  const teamRows = (summary.boxscore?.teams ?? []).length;
  if (playerRows === 0 || teamRows === 0) {
    throw new Error(`Week ${week} summary did not contain usable player and team box-score data.`);
  }

  results.push({
    week,
    scheduledGames: games.length,
    sampleGameId: String(game.id),
    playerRows,
    teamRows,
    historyRows: history.length
  });
}

console.log(`CFB weekly streaming preview smoke test passed: ${JSON.stringify(results)}`);
