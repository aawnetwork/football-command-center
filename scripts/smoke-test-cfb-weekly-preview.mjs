const baseUrl = (process.env.AAW_CFB_PREVIEW_URL ?? "https://fix-cfb-weekly-cpu-safe-recheck-2026122-football-command-center.aawnetworkhq.workers.dev").replace(/\/$/, "");
const timeoutMs = 30_000;

async function getJson(path) {
  const response = await fetch(\`\${baseUrl}\${path}\`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(\`\${path} returned HTTP \${response.status}\`);
  return response.json();
}

const results = [];
for (let week = 2; week <= 14; week += 1) {
  const scoreboard = await getJson(\`/api/cfb/weekly-scoreboard?week=\${week}\`);
  const events = Array.isArray(scoreboard.events) ? scoreboard.events : [];
  if (scoreboard.season?.year !== 2026 || scoreboard.season?.type !== 2 || events.length === 0) {
    throw new Error(\`Week \${week} returned no verified 2026 regular-season scoreboard events.\`);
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
      const summary = await getJson(\`/api/cfb/weekly-summary?\${params.toString()}\`);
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
      if (
        String(summary.header?.id) !== gameId ||
        summary.header?.season?.year !== 2026 ||
        summary.header?.season?.type !== 2 ||
        Number(summary.header?.week) !== week ||
        String(summary.header?.competitions?.[0]?.id) !== gameId ||
        summary.header?.competitions?.[0]?.competitors?.length !== 2 ||
        !Array.isArray(summary.boxscore?.players) ||
        playerRows === 0 ||
        teamRows === 0
      ) {
        lastSummaryError = \`game \${gameId} returned incomplete raw summary data\`;
        continue;
      }
      selected = { gameId, playerRows, teamRows };
      break;
    } catch (error) {
      lastSummaryError = String(error);
    }
  }

  if (!selected) throw new Error(\`Week \${week} had no usable player summary in the first five events. \${lastSummaryError}\`);

  const historyResponse = await fetch(\`\${baseUrl}/api/cfb/weekly-history?gameId=\${encodeURIComponent(selected.gameId)}\`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  let historyRows = null;
  if (historyResponse.ok) {
    const history = await historyResponse.json();
    if (!Array.isArray(history)) throw new Error(\`Week \${week} history endpoint returned an invalid payload.\`);
    historyRows = history.length;
  }

  results.push({
    week,
    scheduledGames: events.length,
    sampleGameId: selected.gameId,
    playerRows: selected.playerRows,
    teamRows: selected.teamRows,
    historyStatus: historyResponse.status,
    historyRows,
  });
}

console.log(\`CFB streamed weekly preview smoke test passed: \${JSON.stringify(results)}\`);
