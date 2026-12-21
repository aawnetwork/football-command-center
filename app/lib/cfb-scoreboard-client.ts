import type { Game } from "./cfb-helpers";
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

export function normalizeCfbScoreboard(
  data: any,
  requestedWeek: number | null
): CfbScoreboardSnapshot {
  const selectionParams = new URLSearchParams("season=2026&seasontype=2");
  if (requestedWeek !== null) selectionParams.set("week", String(requestedWeek));
  const selection = contextSelection(selectionParams, "CFB");
  const sourceCheckedAt = new Date().toISOString();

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
