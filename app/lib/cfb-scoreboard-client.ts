import type { Game } from "./cfb-helpers";
import teamDisplay from "./cfb-team-display-2026.json";
import { contextSelection, normalizeGameContext } from "./game-context";
import { isTeamPlaying, possessionSide } from "./gameday-status";

const WEEK_ZERO_2026_CUTOFF = "2026-09-01T00:00:00.000Z";

export type CfbScoreboardSnapshot = {
  games: Game[];
  seasonType: number | null;
  contextCoverage: {
    sourceCheckedAt: string;
    complete: false;
    limitations: string[];
  };
  week: number | null;
  season: number | null;
};

function normalizeCfbdScoreboard(
  data: any[],
  requestedWeek: number,
  selection: ReturnType<typeof contextSelection>,
  sourceCheckedAt: string
): CfbScoreboardSnapshot {
  const displayTeams = (teamDisplay as any).teams ?? {};
  const now = Date.now();
  const games: Game[] = data
    .filter((game: any) => {
      const kickoffMs = typeof game?.startDate === "string" ? Date.parse(game.startDate) : NaN;
      const weekMatches = requestedWeek === 0
        ? (game?.week === 0 || game?.week === 1) && kickoffMs < Date.parse(WEEK_ZERO_2026_CUTOFF)
        : requestedWeek === 1
          ? game?.week === 1 && kickoffMs >= Date.parse(WEEK_ZERO_2026_CUTOFF)
          : game?.week === requestedWeek;
      return (
        game?.season === 2026 &&
        game?.seasonType === "regular" &&
        weekMatches &&
        Number.isSafeInteger(Number(game?.id)) &&
        Number(game.id) > 0 &&
        Number.isSafeInteger(Number(game?.homeId)) &&
        Number(game.homeId) > 0 &&
        Number.isSafeInteger(Number(game?.awayId)) &&
        Number(game.awayId) > 0 &&
        String(game.homeId) !== String(game.awayId) &&
        Number.isFinite(kickoffMs) &&
        typeof game?.homeTeam === "string" &&
        typeof game?.awayTeam === "string"
      );
    })
    .map((game: any) => {
      const id = Number(game.id);
      const homeTeamId = String(game.homeId);
      const awayTeamId = String(game.awayId);
      const homeDisplay = displayTeams[homeTeamId];
      const awayDisplay = displayTeams[awayTeamId];
      const homeTeam = homeDisplay?.name ?? game.homeTeam;
      const awayTeam = awayDisplay?.name ?? game.awayTeam;
      const homeLogo = homeDisplay?.logo ?? null;
      const awayLogo = awayDisplay?.logo ?? null;
      const completed = game.completed === true;
      const live = !completed && Date.parse(game.startDate) <= now;
      const state = completed ? "post" : live ? "in" : "pre";
      const statusType = {
        name: completed ? "STATUS_FINAL" : live ? "STATUS_IN_PROGRESS" : "STATUS_SCHEDULED",
        state,
        completed,
        shortDetail: completed ? "Final" : live ? "In Progress" : "Scheduled",
      };
      const competitors = [
        {
          homeAway: "home",
          team: { id: homeTeamId, displayName: homeTeam, logo: homeLogo },
          score: game.homePoints == null ? undefined : String(game.homePoints),
          records: [],
        },
        {
          homeAway: "away",
          team: { id: awayTeamId, displayName: awayTeam, logo: awayLogo },
          score: game.awayPoints == null ? undefined : String(game.awayPoints),
          records: [],
        },
      ];
      const competition = {
        id: String(id),
        date: game.startDate,
        neutralSite: game.neutralSite === true,
        competitors,
        status: { type: statusType },
      };
      const event = {
        id: String(id),
        date: game.startDate,
        season: { year: 2026, type: 2 },
        week: { number: requestedWeek },
        competitions: [competition],
      };
      const feed = {
        season: { year: 2026, type: 2 },
        week: { number: requestedWeek },
      };

      return {
        id,
        context: normalizeGameContext("CFB", event, feed, selection, sourceCheckedAt),
        possession: null,
        playingTeamIds: [],
        startDate: game.startDate,
        homeTeamId,
        awayTeamId,
        homeLogo,
        awayLogo,
        statusDetail: statusType.shortDetail,
        homeTeam,
        awayTeam,
        homeRecord: null,
        awayRecord: null,
        homeConferenceRecord: null,
        awayConferenceRecord: null,
        homePoints: game.homePoints == null ? null : Number(game.homePoints),
        awayPoints: game.awayPoints == null ? null : Number(game.awayPoints),
        homeRank: null,
        awayRank: null,
        completed,
        live,
      } as Game;
    });

  return {
    games,
    seasonType: 2,
    contextCoverage: {
      sourceCheckedAt,
      complete: false,
      limitations: [
        "Regular-season schedules and results are supplied by CFBD.",
        "CFBD schedule records do not include ESPN rankings, team records, or live possession metadata.",
      ],
    },
    week: requestedWeek,
    season: 2026,
  };
}

export function normalizeCfbScoreboard(
  data: any,
  requestedWeek: number | null
): CfbScoreboardSnapshot {
  const selectionParams = new URLSearchParams("season=2026&seasontype=2");
  if (requestedWeek !== null) selectionParams.set("week", String(requestedWeek));
  const selection = contextSelection(selectionParams, "CFB");
  const sourceCheckedAt = new Date().toISOString();

  if (Array.isArray(data)) {
    if (requestedWeek === null || requestedWeek < 0 || requestedWeek > 14) {
      throw new Error("CFBD regular-season scoreboard requires a week from 0 to 14.");
    }
    return normalizeCfbdScoreboard(data, requestedWeek, selection, sourceCheckedAt);
  }

  const games: Game[] = (Array.isArray(data?.events) ? data.events : []).map((event: any) => {
    const competition = event.competitions?.[0];
    const home = competition?.competitors?.find((team: any) => team.homeAway === "home");
    const away = competition?.competitors?.find((team: any) => team.homeAway === "away");

    return {
      id: Number(event.id),
      context: normalizeGameContext("CFB", event, data, selection, sourceCheckedAt),
      possession: possessionSide(competition),
      playingTeamIds: [home?.team?.id, away?.team?.id].filter(
        (id: unknown): id is string => isTeamPlaying(competition, id)
      ),
      startDate: event.date,
      homeTeamId: home?.team?.id ?? null,
      awayTeamId: away?.team?.id ?? null,
      homeLogo: home?.team?.logo ?? null,
      awayLogo: away?.team?.logo ?? null,
      statusDetail: competition?.status?.type?.state === "in"
        ? competition?.status?.type?.shortDetail ?? null
        : null,
      homeTeam: home?.team?.displayName ?? "Unknown",
      awayTeam: away?.team?.displayName ?? "Unknown",
      homeRecord: home?.records?.[0]?.summary ?? null,
      awayRecord: away?.records?.[0]?.summary ?? null,
      homeConferenceRecord: home?.records?.find(
        (record: any) => record.type === "vsconf"
      )?.summary ?? null,
      awayConferenceRecord: away?.records?.find(
        (record: any) => record.type === "vsconf"
      )?.summary ?? null,
      homePoints: home?.score !== undefined ? Number(home.score) : null,
      awayPoints: away?.score !== undefined ? Number(away.score) : null,
      homeRank: home?.curatedRank?.current && home.curatedRank.current < 99
        ? home.curatedRank.current
        : null,
      awayRank: away?.curatedRank?.current && away.curatedRank.current < 99
        ? away.curatedRank.current
        : null,
      completed: competition?.status?.type?.completed ?? false,
      live: competition?.status?.type?.state === "in",
    } as Game;
  });

  const filteredGames = requestedWeek === 0 && data?.season?.year === 2026
    ? games.filter((game: Game) => game.startDate < WEEK_ZERO_2026_CUTOFF)
    : requestedWeek === 1 && data?.season?.year === 2026
      ? games.filter((game: Game) => game.startDate >= WEEK_ZERO_2026_CUTOFF)
      : games;

  return {
    games: filteredGames,
    seasonType: data?.season?.type ?? null,
    contextCoverage: {
      sourceCheckedAt,
      complete: false,
      limitations: ["Upstream publication time is unavailable."],
    },
    week: requestedWeek ?? data?.week?.number ?? null,
    season: data?.season?.year ?? null,
  };
}
