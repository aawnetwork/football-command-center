const baseUrl = (process.env.AAW_CFB_PREVIEW_URL ?? "https://fix-cfb-weekly-cpu-safe-recheck-2026122-football-command-center.aawnetworkhq.workers.dev").replace(/\/$/, "");
const timeoutMs = 30_000;

const retryableStatuses = new Set([403, 408, 425, 429, 500, 502, 503, 504]);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function getResponse(path) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (response.ok) return response;
    const detail = (await response.text()).slice(0, 200);
    if (!retryableStatuses.has(response.status) || attempt === 3) {
      throw new Error(`${path} returned HTTP ${response.status}: ${detail}`);
    }
    await sleep(750 * (2 ** attempt));
  }
  throw new Error(`${path} failed after retries.`);
}

async function getJson(path) {
  return (await getResponse(path)).json();
}

const results = [];
for (let week = 2; week <= 14; week += 1) {
  const scoreboardResponse = await getResponse(`/api/cfb/weekly-scoreboard?week=${week}`);
  const scoreboard = await scoreboardResponse.json();
  const scoreboardSource = scoreboardResponse.headers.get("X-AAW-CFB-Source") ?? (Array.isArray(scoreboard) ? "cfbd" : "espn");
  const isCfbd = Array.isArray(scoreboard);
  const events = isCfbd
    ? scoreboard.map(game => ({
        id: String(game.id ?? ""),
        date: game.startDate,
        competitions: [{
          id: String(game.id ?? ""),
          status: { type: { completed: game.completed === true } },
          competitors: [
            { homeAway: "home", team: { id: String(game.homeId ?? "") } },
            { homeAway: "away", team: { id: String(game.awayId ?? "") } },
          ],
        }],
      }))
    : Array.isArray(scoreboard.events) ? scoreboard.events : [];
  const validSchedule = isCfbd
    ? scoreboard.length > 0 && scoreboard.every(game =>
        Number(game.season) === 2026 &&
        game.seasonType === "regular" &&
        Number(game.week) === week
      )
    : scoreboard.season?.year === 2026 && scoreboard.season?.type === 2;
  if (!validSchedule || events.length === 0) {
    throw new Error(`Week ${week} returned no verified 2026 regular-season scoreboard events from ${scoreboardSource}.`);
  }

  let selected = null;
  let lastSummaryError = "";
  for (const event of events.slice(0, 5)) {
    const gameId = String(event.id ?? "");
    const date = event.date;
    const competition = event.competitions?.[0];
    const competitors = competition?.competitors ?? [];
    if (!/^[1-9]\d*$/.test(gameId) || !date || !Number.isFinite(Date.parse(date)) || competitors.length !== 2) continue;

    try {
      const params = new URLSearchParams({
        gameId,
        week: String(week),
        date,
        completed: String(competition.status?.type?.completed === true),
      });
      const summary = await getJson(`/api/cfb/weekly-summary?${params.toString()}`);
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
      const expectedTeamIds = competitors.map(team => String(team.team?.id ?? "")).sort();
      const actualTeamIds = (summary.header?.competitions?.[0]?.competitors ?? [])
        .map(team => String(team.team?.id ?? "")).sort();
      if (
        String(summary.header?.id) !== gameId ||
        summary.header?.season?.year !== 2026 ||
        summary.header?.season?.type !== 2 ||
        Number(summary.header?.week) !== week ||
        String(summary.header?.competitions?.[0]?.id) !== gameId ||
        summary.header?.competitions?.[0]?.competitors?.length !== 2 ||
        actualTeamIds.join(",") !== expectedTeamIds.join(",") ||
        !Array.isArray(summary.boxscore?.players) ||
        playerRows === 0 ||
        teamRows === 0
      ) {
        lastSummaryError = `game ${gameId} returned incomplete raw summary data`;
        continue;
      }
      selected = { gameId, playerRows, teamRows };
      break;
    } catch (error) {
      lastSummaryError = String(error);
    }
  }

  if (!selected) throw new Error(`Week ${week} had no usable player summary in the first five events. ${lastSummaryError}`);

  const cfbdPlayersResponse = await fetch(`${baseUrl}/api/cfb/weekly-players?week=${week}`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  let cfbdPlayerGameRows = null;
  if (cfbdPlayersResponse.ok) {
    const cfbdPlayers = await cfbdPlayersResponse.json();
    if (!Array.isArray(cfbdPlayers)) throw new Error(`Week ${week} CFBD player endpoint returned an invalid payload.`);
    const sample = cfbdPlayers.find(game => String(game.id) === selected.gameId);
    if (!sample || !Array.isArray(sample.teams) || sample.teams.length !== 2) {
      throw new Error(`Week ${week} CFBD player endpoint did not contain the selected game and both teams.`);
    }
    cfbdPlayerGameRows = cfbdPlayers.length;
  } else if (![401, 403, 429, 503].includes(cfbdPlayersResponse.status)) {
    throw new Error(`Week ${week} CFBD player endpoint returned unexpected HTTP ${cfbdPlayersResponse.status}.`);
  }

  const historyResponse = await fetch(`${baseUrl}/api/cfb/weekly-history?gameIds=${encodeURIComponent(selected.gameId)}`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  let historyRows = null;
  if (historyResponse.ok) {
    const history = await historyResponse.json();
    if (!Array.isArray(history)) throw new Error(`Week ${week} history endpoint returned an invalid payload.`);
    historyRows = history.length;
  }

  results.push({
    week,
    scoreboardSource,
    scheduledGames: events.length,
    sampleGameId: selected.gameId,
    playerRows: selected.playerRows,
    teamRows: selected.teamRows,
    cfbdPlayersStatus: cfbdPlayersResponse.status,
    cfbdPlayerGameRows,
    historyStatus: historyResponse.status,
    historyRows,
  });
  if (week < 14) await sleep(1_000);
}

console.log(`CFB streamed weekly preview smoke test passed: ${JSON.stringify(results)}`);
