const baseUrl = (process.env.AAW_CFB_PREVIEW_URL ?? "https://fix-cfb-weekly-cpu-safe-recheck-2026122-football-command-center.aawnetworkhq.workers.dev").replace(/\/$/, "");
const timeoutMs = 30_000;
const retryableStatuses = new Set([408, 425, 429, 500, 502, 503, 504]);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function getResponse(path) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(baseUrl + path, { signal: AbortSignal.timeout(timeoutMs) });
    if (response.ok) return response;
    const detail = (await response.text()).slice(0, 200);
    if (!retryableStatuses.has(response.status) || attempt === 3) {
      throw new Error(path + " returned HTTP " + response.status + ": " + detail);
    }
    await sleep(750 * (2 ** attempt));
  }
  throw new Error(path + " failed after retries.");
}

async function getJson(path) {
  return (await getResponse(path)).json();
}

function countPlayerRows(game) {
  return (game.teams ?? []).reduce((total, team) => total + (team.categories ?? []).reduce(
    (teamTotal, category) => teamTotal + (category.types ?? []).reduce(
      (categoryTotal, type) => categoryTotal + (type.athletes ?? []).length,
      0
    ),
    0
  ), 0);
}

const results = [];
for (let week = 0; week <= 14; week += 1) {
  const scoreboard = await getJson("/api/cfb/weekly-scoreboard?week=" + week);
  if (
    !Array.isArray(scoreboard) ||
    scoreboard.length === 0 ||
    scoreboard.some(game =>
      Number(game.season) !== 2026 ||
      game.seasonType !== "regular" ||
      Number(game.week) !== week ||
      !/^[1-9]\d*$/.test(String(game.id ?? "")) ||
      !/^[1-9]\d*$/.test(String(game.homeId ?? "")) ||
      !/^[1-9]\d*$/.test(String(game.awayId ?? "")) ||
      !game.startDate
    )
  ) {
    throw new Error("Week " + week + " returned an invalid or empty CFBD schedule.");
  }

  await sleep(200);
  const playerGames = await getJson("/api/cfb/weekly-players?week=" + week);
  if (!Array.isArray(playerGames)) {
    throw new Error("Week " + week + " returned an invalid CFBD player-stat payload.");
  }

  const scheduleIds = new Set(scoreboard.map(game => String(game.id)));
  const playerIds = new Set();
  let playerRows = 0;
  for (const game of playerGames) {
    const id = String(game.id ?? "");
    if (!scheduleIds.has(id) || playerIds.has(id) || !Array.isArray(game.teams) || game.teams.length !== 2) {
      throw new Error("Week " + week + " player data contains an unknown, duplicate, or malformed game.");
    }
    playerIds.add(id);
    playerRows += countPlayerRows(game);
  }

  const completedGames = scoreboard.filter(game => game.completed === true);
  const missingCompleted = completedGames.filter(game => !playerIds.has(String(game.id)));
  if (missingCompleted.length > 0 || playerRows === 0) {
    throw new Error("Week " + week + " is missing player statistics for " + missingCompleted.length + " completed games.");
  }

  const gameIds = scoreboard.map(game => String(game.id)).join(",");
  const historyResponse = await fetch(
    baseUrl + "/api/cfb/weekly-history?gameIds=" + encodeURIComponent(gameIds),
    { signal: AbortSignal.timeout(timeoutMs) }
  );
  let historyRows = null;
  if (historyResponse.ok) {
    const history = await historyResponse.json();
    if (!Array.isArray(history)) throw new Error("Week " + week + " history endpoint returned an invalid payload.");
    historyRows = history.length;
  }

  results.push({
    week,
    scheduledGames: scoreboard.length,
    completedGames: completedGames.length,
    gamesWithPlayerData: playerIds.size,
    playerRows,
    historyStatus: historyResponse.status,
    historyRows,
  });
  await sleep(500);
}

const week7Snapshot = await getJson("/cfb-team-week7-2026.json");
if (
  week7Snapshot.season !== 2026 ||
  week7Snapshot.week !== 7 ||
  !Array.isArray(week7Snapshot.rows) ||
  week7Snapshot.rows.length === 0
) {
  throw new Error("The retained Week 7 team snapshot is missing or invalid.");
}

console.log("CFB CFBD weekly preview smoke test passed: " + JSON.stringify({
  weeks: results,
  week7SnapshotRows: week7Snapshot.rows.length,
}));
