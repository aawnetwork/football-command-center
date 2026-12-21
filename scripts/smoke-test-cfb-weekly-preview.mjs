const baseUrl = (process.env.AAW_CFB_PREVIEW_URL ?? "https://fix-cfb-weekly-cpu-safe-recheck-2026122-football-command-center.aawnetworkhq.workers.dev").replace(/\/$/, "");
const timeoutMs = 30_000;
const retryableStatuses = new Set([408, 425, 429, 500, 502, 503, 504]);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function getResponse(path) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(baseUrl + path, { signal: AbortSignal.timeout(timeoutMs) });
    if (response.ok) return response;
    const detail = (await response.text()).slice(0, 200);
    if (response.status === 503 && detail.includes("CFBD_API_KEY is not configured for this environment.")) {
      const error = new Error("CFBD_API_KEY is not configured for this preview environment.");
      error.code = "CFBD_API_KEY_MISSING";
      throw error;
    }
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

function belongsToRequestedWeek(game, week) {
  const kickoff = Date.parse(game.startDate);
  if (week === 0) {
    return (Number(game.week) === 0 || Number(game.week) === 1) && kickoff < Date.parse("2026-09-01T00:00:00.000Z");
  }
  if (week === 1) {
    return Number(game.week) === 1 && kickoff >= Date.parse("2026-09-01T00:00:00.000Z");
  }
  return Number(game.week) === week;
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
let totalHistoryRows = 0;
for (let week = 0; week <= 14; week += 1) {
  let rawScoreboard;
  try {
    rawScoreboard = await getJson("/api/cfb/weekly-scoreboard?week=" + week);
  } catch (error) {
    if (error?.code === "CFBD_API_KEY_MISSING") {
      console.log("CFB CFBD weekly preview smoke test skipped: CFBD_API_KEY is not configured in this isolated preview. The preview deployment is available, but live data checks were not run.");
      process.exit(0);
    }
    throw error;
  }
  if (!Array.isArray(rawScoreboard)) {
    throw new Error("Week " + week + " returned a non-array CFBD schedule.");
  }
  const scoreboard = rawScoreboard.filter(game => belongsToRequestedWeek(game, week));
  if (
    scoreboard.length === 0 ||
    scoreboard.some(game =>
      Number(game.season) !== 2026 ||
      game.seasonType !== "regular" ||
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
    if (!scheduleIds.has(id)) {
      if (week <= 1) continue;
      throw new Error("Week " + week + " player data contains a game outside the selected schedule.");
    }
    if (playerIds.has(id) || !Array.isArray(game.teams) || game.teams.length !== 2) {
      throw new Error("Week " + week + " player data contains a duplicate or malformed game.");
    }
    playerIds.add(id);
    playerRows += countPlayerRows(game);
  }

  await sleep(200);
  const teamGames = await getJson("/api/cfb/weekly-teams?week=" + week);
  if (!Array.isArray(teamGames)) {
    throw new Error("Week " + week + " returned an invalid CFBD team-stat payload.");
  }
  const teamStatIds = new Set();
  let teamBoxRows = 0;
  const requiredTeamStats = ["totalYards", "netPassingYards", "rushingYards", "turnovers"];
  for (const game of teamGames) {
    const id = String(game.id ?? "");
    if (!scheduleIds.has(id)) {
      if (week <= 1) continue;
      throw new Error("Week " + week + " team data contains a game outside the selected schedule.");
    }
    if (teamStatIds.has(id) || !Array.isArray(game.teams) || game.teams.length !== 2) {
      throw new Error("Week " + week + " team data contains a duplicate or malformed game.");
    }
    teamStatIds.add(id);
    const scheduleGame = scoreboard.find(item => String(item.id) === id);
    for (const team of game.teams) {
      const expectedTeamId = team.homeAway === "home" ? scheduleGame?.homeId : scheduleGame?.awayId;
      if (
        !/^[1-9]\d*$/.test(String(team.teamId ?? "")) ||
        String(team.teamId) !== String(expectedTeamId) ||
        !["home", "away"].includes(team.homeAway) ||
        !Array.isArray(team.stats)
      ) {
        throw new Error("Week " + week + " contains a malformed or mismatched CFBD team boxscore.");
      }
      const categories = new Set(team.stats.map(stat => stat.category));
      const missing = requiredTeamStats.filter(category => !categories.has(category));
      if (missing.length > 0) {
        throw new Error("Week " + week + " team boxscore is missing categories: " + missing.join(", "));
      }
      teamBoxRows += 1;
    }
  }

  const completedGames = scoreboard.filter(game => game.completed === true);
  const missingCompletedPlayers = completedGames.filter(game => !playerIds.has(String(game.id)));
  const missingCompletedTeams = completedGames.filter(game => !teamStatIds.has(String(game.id)));
  if (
    missingCompletedPlayers.length > 0 ||
    missingCompletedTeams.length > 0 ||
    playerRows === 0
  ) {
    throw new Error(
      "Week " + week + " is missing player stats for " + missingCompletedPlayers.length +
      " games and team stats for " + missingCompletedTeams.length + " games."
    );
  }

  const gameIds = scoreboard.map(game => String(game.id)).join(",");
  const historyResponse = await fetch(
    baseUrl + "/api/cfb/weekly-history?gameIds=" + encodeURIComponent(gameIds),
    { signal: AbortSignal.timeout(timeoutMs) }
  );
  if (!historyResponse.ok) {
    throw new Error("Week " + week + " history endpoint returned HTTP " + historyResponse.status + ".");
  }
  const history = await historyResponse.json();
  if (!Array.isArray(history)) throw new Error("Week " + week + " history endpoint returned an invalid payload.");
  const historyRows = history.length;
  totalHistoryRows += historyRows;

  results.push({
    week,
    scheduledGames: scoreboard.length,
    completedGames: completedGames.length,
    gamesWithPlayerData: playerIds.size,
    playerRows,
    gamesWithTeamData: teamStatIds.size,
    teamBoxRows,
    historyStatus: historyResponse.status,
    historyRows,
  });
  await sleep(500);
}

if (totalHistoryRows === 0) {
  throw new Error("CFB weekly history returned zero records across Weeks 0–14; the preview history reader is not verified.");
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
  totalHistoryRows,
}));
