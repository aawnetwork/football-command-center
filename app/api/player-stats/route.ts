import {indexCfbHistory,loadCfbPreviousHighs,seasonHighEligible} from '../../lib/cfb-history';
import { NextResponse } from "next/server";
import { createCfbPlayerStatsFlights } from "../../lib/cfb-player-stats-flight";
import { isTeamPlaying } from "../../lib/gameday-status";

export const revalidate = 30;

const CFB_2026_WEEK_ZERO_CUTOFF = "2026-09-01T00:00:00.000Z";

const ESPN_SCOREBOARD_URL =
  "https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard";

const ESPN_SUMMARY_URL =
  "https://site.api.espn.com/apis/site/v2/sports/football/college-football/summary";

const PLAYER_SUPPORTED_LABELS: Record<string, Set<string>> = {
  passing: new Set(["YDS", "TD", "INT"]),
  rushing: new Set(["YDS", "TD", "INT"]),
  receiving: new Set(["YDS", "TD", "INT"]),
  defensive: new Set(["TOT", "SACKS", "TFL", "PD", "TD", "INT", "FF", "FR"]),
  interceptions: new Set(["INT", "TD"]),
  fumbles: new Set(["REC"]),
};

const sharePlayerStats = createCfbPlayerStatsFlights();

// Cache only the current game's read-only history rows; loading an entire week's records exceeded the Worker CPU budget.
const cfbWeeklyHistoryCache = new Map<string, { expiresAt: number; promise: Promise<ReturnType<typeof indexCfbHistory>> }>();
function loadCfbWeeklyHistory(gameId: string, historyGameIds: string[]) {
  const normalized = [...new Set(historyGameIds)].sort();
  if (!/^[1-9]\d*$/.test(gameId) || normalized.length === 0 || normalized.length > 200 || normalized.some(id => !/^[1-9]\d*$/.test(id)) || !normalized.includes(gameId)) return Promise.resolve(indexCfbHistory([]));
  const key = `${gameId}:${normalized.join(",")}`;
  const now = Date.now();
  const cached = cfbWeeklyHistoryCache.get(key);
  if (cached && cached.expiresAt > now) return cached.promise;
  const promise = loadCfbPreviousHighs([gameId]).then(indexCfbHistory);
  const entry = { expiresAt: now + 300_000, promise };
  cfbWeeklyHistoryCache.set(key, entry);
  void promise.then(records => {
    if (cfbWeeklyHistoryCache.get(key)?.promise === promise) entry.expiresAt = Date.now() + (records.size ? 300_000 : 30_000);
  }).catch(() => {
    if (cfbWeeklyHistoryCache.get(key)?.promise === promise) cfbWeeklyHistoryCache.delete(key);
  });
  if (cfbWeeklyHistoryCache.size > 64) {
    const oldest = cfbWeeklyHistoryCache.keys().next().value;
    if (oldest) cfbWeeklyHistoryCache.delete(oldest);
  }
  return promise;
}

export async function GET(request: Request) {
  return sharePlayerStats(request, () => loadPlayerStats(request));
}

async function loadPlayerStats(request: Request) {
  const { searchParams } = new URL(request.url);
  const week = searchParams.get("week");
  const teamView = searchParams.get("view") === "teams";
  const requestedWeek = week === null ? null : Number(week);
  const gameId = searchParams.get("gameId");
  const teamId = searchParams.get("teamId");
  const eventDate = searchParams.get("date");
  const historyGameIdsParam = searchParams.get("historyGameIds");
  const historyGameIds = historyGameIdsParam === null ? (gameId === null ? [] : [gameId]) : historyGameIdsParam.split(",").filter(Boolean);
  if (week !== null && (!/^\d+$/.test(week) || requestedWeek! > 16)) return NextResponse.json({error:"Invalid CFB week"},{status:400});
  if (gameId !== null && (!/^[1-9]\d*$/.test(gameId) || requestedWeek === null || requestedWeek > 14)) return NextResponse.json({error:"A valid gameId and 2026 regular-season week are required"},{status:400});
  if (gameId !== null && !teamView && (teamId === null || !/^[1-9]\d*$/.test(teamId))) return NextResponse.json({error:"A valid teamId is required for one-team weekly player statistics"},{status:400});
  if (gameId !== null && (historyGameIds.length === 0 || historyGameIds.length > 200 || !historyGameIds.includes(gameId) || historyGameIds.some(id => !/^\d+$/.test(id)))) return NextResponse.json({error:"The weekly history game set is invalid"},{status:400});
  if (gameId !== null && (!eventDate || !Number.isFinite(Date.parse(eventDate)))) return NextResponse.json({error:"A valid scoreboard date is required"},{status:400});
  if (teamView && requestedWeek === 0) return NextResponse.json({error:"Week 0 team statistics are not available"},{status:400});
  if (week !== null && gameId === null && !(teamView && week === "7")) return NextResponse.json({error:"Weekly CFB statistics require a one-game request."},{status:400});
  if(teamView && gameId === null && week==='7') {
    const {default:snapshot}=await import('../../lib/cfb-team-week7-2026.json');
    return NextResponse.json(snapshot);
  }
  try {
    let scoreboard: any;
    let events: any[];
    let summaries: { gameId: number; summary: any }[];

    if (gameId !== null) {
      const summaryResponse = await fetch(ESPN_SUMMARY_URL + "?event=" + gameId, { cache: "no-store" });
      if (!summaryResponse.ok) {
        return NextResponse.json({ error: "ESPN game summary request failed.", status: summaryResponse.status }, { status: summaryResponse.status });
      }
      const summary = await summaryResponse.json();
      const expectedEspnWeek = requestedWeek === 0 ? 1 : requestedWeek;
      const summaryWeek = Number(summary.header?.week);
      if (
        String(summary.header?.id) !== gameId ||
        summary.header?.season?.year !== 2026 ||
        summary.header?.season?.type !== 2 ||
        summaryWeek !== expectedEspnWeek
      ) {
        return NextResponse.json({ error: "ESPN game does not match the requested 2026 week." }, { status: 404 });
      }
      const eventDateMs = Date.parse(eventDate!);
      const weekZeroCutoff = Date.parse(CFB_2026_WEEK_ZERO_CUTOFF);
      if ((requestedWeek === 0 && eventDateMs >= weekZeroCutoff) || (requestedWeek === 1 && eventDateMs < weekZeroCutoff)) {
        return NextResponse.json({ error: "ESPN game date does not match the requested week." }, { status: 400 });
      }
      const competition = summary.header?.competitions?.[0];
      if (!competition || String(competition.id) !== gameId || !Array.isArray(competition.competitors) || competition.competitors.length !== 2) {
        return NextResponse.json({ error: "ESPN game participants could not be verified." }, { status: 502 });
      }
      if (teamId !== null && !competition.competitors.some((participant: any) => String(participant.team?.id) === teamId)) {
        return NextResponse.json({ error: "The requested team does not belong to the selected ESPN game." }, { status: 400 });
      }
      const event = { id: gameId, date: eventDate, season: { year: 2026, type: 2 }, week: { number: summaryWeek }, competitions: [competition] };
      scoreboard = { season: { year: 2026, type: 2 }, week: { number: summaryWeek }, events: [event] };
      events = [event];
      summaries = [{ gameId: Number(gameId), summary }];
    } else {
      // Legacy current-season and whole-week route. The Hub's weekly archive
      // now uses one game per request so a large slate cannot exceed 10 ms CPU.
      const scoreboardUrl = new URL(ESPN_SCOREBOARD_URL);
      scoreboardUrl.searchParams.set("seasontype", "2");
      scoreboardUrl.searchParams.set("groups", "80");
      scoreboardUrl.searchParams.set("year", "2026");
      if (teamView) scoreboardUrl.searchParams.set("limit", "100");
      if (requestedWeek !== null) scoreboardUrl.searchParams.set("week", requestedWeek === 0 ? "1" : String(requestedWeek));
      const scoreboardResponse = await fetch(scoreboardUrl.toString(), { cache: "no-store" });
      if (!scoreboardResponse.ok) {
        return NextResponse.json({ error: "ESPN scoreboard request failed.", status: scoreboardResponse.status }, { status: scoreboardResponse.status });
      }
      scoreboard = await scoreboardResponse.json();
      events = (scoreboard.events ?? []).filter((event: any) => {
        if (requestedWeek === null || scoreboard.season?.year !== 2026) return true;
        if (requestedWeek === 0) return typeof event.date === "string" && event.date < CFB_2026_WEEK_ZERO_CUTOFF;
        if (requestedWeek === 1) return typeof event.date === "string" && event.date >= CFB_2026_WEEK_ZERO_CUTOFF;
        return true;
      });
      if (events.length > 1 && (requestedWeek !== null || teamView)) {
        return NextResponse.json(
          { error: "Weekly CFB statistics are processed one game per request. Supply gameId and date." },
          { status: 400 }
        );
      }
      const summaryResults = await Promise.all(events.map(async (event: any) => {
        const eventGameId = Number(event.id);
        if (!eventGameId) return null;
        try {
          const response = await fetch(ESPN_SUMMARY_URL + "?event=" + eventGameId, { cache: "no-store" });
          if (!response.ok) return null;
          return { gameId: eventGameId, summary: await response.json() };
        } catch { return null; }
      })) as ({ gameId: number; summary: any } | null)[];
      summaries = summaryResults.filter((result): result is { gameId: number; summary: any } => result !== null);
    }

    const selectedScoreboard = { ...scoreboard, events };
    const competitionsByGame = new Map<number, Parameters<typeof isTeamPlaying>[0]>();
    for (const event of events) {
      const gameId = Number(event.id);
      // Match the original events.find: the first numeric ID wins.
      if (!competitionsByGame.has(gameId)) {
        competitionsByGame.set(gameId, event.competitions?.[0]);
      }
    }

    const playerStats: any[] = [];
    const historyPromise=teamView ? Promise.resolve(indexCfbHistory([])) : gameId !== null ? loadCfbWeeklyHistory(gameId, historyGameIds) : loadCfbPreviousHighs(events.map((event: any)=>String(event.id))).then(indexCfbHistory);
    const completion=new Map<number,boolean>();
    const playerTeams=new Map<string,string>();
    const teamStats: any[] = [];

    if (teamView) {
      const { projectCfbWeeklyTeams } = await import("../../lib/cfb-weekly-team-stats");
      return NextResponse.json(projectCfbWeeklyTeams(selectedScoreboard, summaries.map(result => result?.summary ?? null), week === null ? null : Number(week)), {headers:{"Cache-Control":"no-store"}});
    }

    for (const result of summaries) {
      if (!result) {
        continue;
      }

      const { gameId, summary } = result;

      const competition =
        summary.header?.competitions?.[0];

      if (!competition) {
        continue;
      }

      const competitors =
        competition.competitors ?? [];

      const homeTeam =
        competitors.find(
          (team: any) =>
            team.homeAway === "home"
        );

      const awayTeam =
        competitors.find(
          (team: any) =>
            team.homeAway === "away"
        );

      const homeTeamName =
        homeTeam?.team?.displayName ??
        homeTeam?.team?.shortDisplayName ??
        "";

      const awayTeamName =
        awayTeam?.team?.displayName ??
        awayTeam?.team?.shortDisplayName ??
        "";

      completion.set(gameId,competition.status?.type?.completed===true);
      const boxscorePlayers =
        summary.boxscore?.players ?? [];

      for (const teamBox of boxscorePlayers) {
        if (teamId !== null && String(teamBox.team?.id) !== teamId) continue;
        const playingNow = isTeamPlaying(competitionsByGame.get(gameId), teamBox.team?.id);
        const teamName =
          teamBox.team?.displayName ??
          teamBox.team?.shortDisplayName ??
          "";

        const opponent =
          teamName === homeTeamName
            ? awayTeamName
            : homeTeamName;

        const teamBoxes = summary.boxscore?.teams ?? [];
        const ownBox = teamBoxes.find((box: any) => String(box.team?.id) === String(teamBox.team?.id));
        const otherBox = teamBoxes.find((box: any) => String(box.team?.id) !== String(teamBox.team?.id));
        const turnovers = (box: any) => {
          const value = box?.statistics?.find((stat: any) => stat.name === "turnovers")?.displayValue;
          return value == null || value === "" ? NaN : Number(value);
        };
        if (Number.isFinite(turnovers(ownBox)) && Number.isFinite(turnovers(otherBox))) {
          teamStats.push({ team: teamName, category: "defensive", stat: "MARGIN", value: turnovers(otherBox) - turnovers(ownBox), gameId, opponent });
        }

        const statistics =
  teamBox.statistics ?? [];
  const defensiveStats = statistics.find(
  (category: any) =>
    category.name?.toLowerCase() === "defensive"
);

if (defensiveStats?.totals) {
  const labels = defensiveStats.labels ?? [];
  const totals = defensiveStats.totals;

  for (
    let index = 0;
    index < totals.length;
    index++
  ) {
    const label = labels[index];

    if (
      ![
        "TOT",
        "SACKS",
        "TFL",
        "PD",
        "TD",
      ].includes(label)
    ) {
      continue;
    }

    const numericValue = Number(
      String(totals[index])
        .replace(/,/g, "")
        .replace(/[^0-9.-]/g, "")
    );

    if (!Number.isFinite(numericValue)) {
      continue;
    }

    teamStats.push({
      team: teamName,
      category: "defensive",
      stat: label,
      value: numericValue,
      gameId,
      opponent,
    });
  }
}

        for (const category of statistics) {
          const categoryName =
            category.name?.toLowerCase();

          if (
            ![
              "passing",
              "rushing",
              "receiving",
              "defensive",
              "interceptions",
              "fumbles",
            ].includes(categoryName)
          ) {
            continue;
          }

          const athletes =
            category.athletes ?? [];

          const supportedLabels = PLAYER_SUPPORTED_LABELS[categoryName] ?? new Set<string>();
          if (supportedLabels.size === 0) continue;
          for (const athlete of athletes) {
            const player =
              athlete.athlete;

            if (!player?.displayName) {
              continue;
            }

            const playerId = Number(player.id);
            playerTeams.set(`${playerId}:${gameId}`,String(teamBox.team?.id??''));
            const stats =
              athlete.stats ?? [];

            const labels =
              category.labels ?? [];

            for (
              let index = 0;
              index < stats.length;
              index++
            ) {
              const statValue = stats[index];

              const label =
                labels[index];

              if (!supportedLabels.has(label)) {
                continue;
              }

              const directValue = typeof statValue === "number" ? statValue : Number(statValue);
              const numericValue = Number.isFinite(directValue) ? directValue : Number(String(statValue).replace(/,/g, "").replace(/[^0-9.-]/g, ""));

              if (
                !Number.isFinite(
                  numericValue
                )
              ) {
                continue;
              }

              const defensiveStat =
                categoryName === "interceptions"
                  ? label === "TD"
                    ? "TD"
                    : "INT"
                  : categoryName === "fumbles"
                    ? "FR"
                    : label;

              playerStats.push({
                playerId,
                player:
                  player.displayName,
                team: teamName,
                playingNow,
                category:
                  categoryName === "defensive" ||
                  categoryName === "interceptions" ||
                  categoryName === "fumbles"
                    ? "defensive"
                    : categoryName,
                stat: defensiveStat,
                value: numericValue,
                gameId,
                opponent,
              });
            }
          }
        }
      }
    }

    const history=await historyPromise;
    for(const stat of playerStats)if(seasonHighEligible(stat,history,completion.get(stat.gameId)===true,playerTeams.get(`${stat.playerId}:${stat.gameId}`)??''))stat.seasonHigh=true;
    const cacheHeaders = gameId !== null && completion.get(Number(gameId)) === true
      ? { "Cache-Control": "public, max-age=60, s-maxage=300" }
      : { "Cache-Control": "no-store" };
    return NextResponse.json([
  ...playerStats,
  ...teamStats,
], { headers: cacheHeaders });
  } catch (error) {
    console.error(
      "ESPN player stats error:",
      error
    );

    return NextResponse.json(
      {
        error:
          "Unable to load ESPN player stats.",
      },
      { status: 500 }
    );
  }
}
