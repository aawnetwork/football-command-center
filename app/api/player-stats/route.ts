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

const sharePlayerStats = createCfbPlayerStatsFlights();

export async function GET(request: Request) {
  return sharePlayerStats(request, () => loadPlayerStats(request));
}

async function loadPlayerStats(request: Request) {
  const { searchParams } = new URL(request.url);
  const week = searchParams.get("week");
  const teamView = searchParams.get("view") === "teams";
  const requestedWeek = week === null ? null : Number(week);
  if (week !== null && (!/^\d+$/.test(week) || requestedWeek! > 16)) return NextResponse.json({error:"Invalid CFB week"},{status:400});
  if (teamView && requestedWeek === 0) return NextResponse.json({error:"Week 0 team statistics are not available"},{status:400});
  if(teamView && week==='7') {
    const {default:snapshot}=await import('../../lib/cfb-team-week7-2026.json');
    return NextResponse.json(snapshot);
  }
  try {
    // Get this week's FBS games from ESPN.
    const scoreboardUrl = new URL(ESPN_SCOREBOARD_URL);
    scoreboardUrl.searchParams.set("seasontype", "2");
    scoreboardUrl.searchParams.set("groups", "80");
    scoreboardUrl.searchParams.set("year", "2026");
    if (teamView) scoreboardUrl.searchParams.set("limit", "100");

    if (requestedWeek !== null) {
      // ESPN combines 2026 Week 0 and Week 1 under its Week 1 response.
      scoreboardUrl.searchParams.set("week", requestedWeek === 0 ? "1" : String(requestedWeek));
    }

    const scoreboardResponse = await fetch(
      scoreboardUrl.toString(),
      {
        cache: "no-store",
      }
    );

    if (!scoreboardResponse.ok) {
      return NextResponse.json(
        {
          error: "ESPN scoreboard request failed.",
          status: scoreboardResponse.status,
        },
        { status: scoreboardResponse.status }
      );
    }

    const scoreboard = await scoreboardResponse.json();

    const events = (scoreboard.events ?? []).filter((event: any) => {
      if (requestedWeek === null || scoreboard.season?.year !== 2026) return true;
      if (requestedWeek === 0) return typeof event.date === "string" && event.date < CFB_2026_WEEK_ZERO_CUTOFF;
      if (requestedWeek === 1) return typeof event.date === "string" && event.date >= CFB_2026_WEEK_ZERO_CUTOFF;
      return true;
    });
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
    const historyPromise=teamView ? Promise.resolve([]) : loadCfbPreviousHighs(events.map((event: any)=>String(event.id)));
    const completion=new Map<number,boolean>();
    const playerTeams=new Map<string,string>();
    const teamStats: any[] = [];

    // Fetch all game's full box scores in parallel.
    const summaries = await Promise.all(
      events.map(async (event: any) => {
        const gameId = Number(event.id);

        if (!gameId) {
          return null;
        }

        try {
          const summaryResponse = await fetch(
            `${ESPN_SUMMARY_URL}?event=${gameId}`,
            {
              cache: "no-store",
            }
          );

          if (!summaryResponse.ok) {
            console.error(
              `ESPN summary failed for game ${gameId}:`,
              summaryResponse.status
            );

            return null;
          }

          return {
            gameId,
            summary: await summaryResponse.json(),
          };
        } catch (error) {
          console.error(
            `ESPN summary request failed for game ${gameId}:`,
            error
          );

          return null;
        }
      })
    );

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

          for (const athlete of athletes) {
            const player =
              athlete.athlete;

            if (!player?.displayName) {
              continue;
            }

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

              const supportedLabels =
                categoryName === "defensive"
                  ? ["TOT", "SACKS", "TFL", "PD", "TD", "INT", "FF", "FR"]
                  : categoryName === "interceptions"
                    ? ["INT", "TD"]
                    : categoryName === "fumbles"
                      ? ["REC"]
                  : ["YDS", "TD", "INT"];

              if (!supportedLabels.includes(label)) {
                continue;
              }

              const numericValue =
                Number(
                  String(statValue)
                    .replace(/,/g, "")
                    .replace(/[^0-9.-]/g, "")
                );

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

              playerTeams.set(`${player.id}:${gameId}`,String(teamBox.team?.id??''));
              playerStats.push({
                playerId: Number(
                  player.id
                ),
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

    const history=indexCfbHistory(await historyPromise);
    for(const stat of playerStats)if(seasonHighEligible(stat,history,completion.get(stat.gameId)===true,playerTeams.get(`${stat.playerId}:${stat.gameId}`)??''))stat.seasonHigh=true;
    return NextResponse.json([
  ...playerStats,
  ...teamStats,
]);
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
