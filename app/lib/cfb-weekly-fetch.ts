import type { PlayerStat } from "./cfb-helpers";
import type { PreviousHigh } from "./cfb-history";
import { normalizeCfbScoreboard } from "./cfb-scoreboard-client";
import { projectCfbWeeklyTeams } from "./cfb-weekly-team-stats";
import type { WeeklyTeams } from "./cfb-weekly-team-stats";

export type CfbGameReference = {
  id: number;
  startDate: string;
  homeTeamId?: string | number | null;
  awayTeamId?: string | number | null;
  completed?: boolean;
  live?: boolean;
};
type Fetcher = typeof fetch;
type Summary = {
  header?: {
    id?: string;
    season?: { year?: number; type?: number };
    week?: number;
    competitions?: any[];
  };
  boxscore?: {
    teams?: {
      team?: { id?: string };
      statistics?: { name?: string; displayValue?: string }[];
    }[];
    players?: {
      team?: { id?: string; displayName?: string; shortDisplayName?: string };
      statistics?: {
        name?: string;
        labels?: string[];
        totals?: unknown[];
        athletes?: { athlete?: { id?: string; displayName?: string }; stats?: unknown[] }[];
      }[];
    }[];
  };
};

const CFB_2026_WEEK_ZERO_CUTOFF = "2026-09-01T00:00:00.000Z";
const PLAYER_SUPPORTED_LABELS: Record<string, Set<string>> = {
  passing: new Set(["YDS", "TD", "INT"]),
  rushing: new Set(["YDS", "TD", "INT"]),
  receiving: new Set(["YDS", "TD", "INT"]),
  defensive: new Set(["TOT", "SACKS", "TFL", "PD", "TD", "INT", "FF", "FR"]),
  interceptions: new Set(["INT", "TD"]),
  fumbles: new Set(["REC"]),
};

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  operation: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const output = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      output[index] = await operation(items[index], index);
    }
  }));
  return output;
}

const RETRYABLE_UPSTREAM_STATUSES = new Set([403, 408, 425, 429, 500, 502, 503, 504]);

async function json<T>(request: Fetcher, url: string, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await request(url, { cache: "no-store", signal });
    if (response.ok) return response.json() as Promise<T>;
    if (!RETRYABLE_UPSTREAM_STATUSES.has(response.status) || attempt === 2) {
      throw new Error(`CFB weekly request failed (${response.status}).`);
    }
    await new Promise(resolve => setTimeout(resolve, 500 * (2 ** attempt)));
  }
  throw new Error("CFB weekly request failed after retries.");
}

export async function fetchCfbWeeklyScoreboard(
  week: number | null,
  request: Fetcher = fetch,
  signal?: AbortSignal
) {
  if (week !== null && (!Number.isSafeInteger(week) || week < 0 || week > 14)) {
    throw new Error("Invalid 2026 CFB scoreboard week.");
  }
  const url = week === null ? "/api/cfb/weekly-scoreboard" : `/api/cfb/weekly-scoreboard?week=${week}`;
  const raw = await json<any>(request, url, signal);
  return normalizeCfbScoreboard(raw, week);
}

/** The Worker streams the ESPN body; parsing and validation happen in the browser. */
async function loadCfbWeeklySummary(
  game: CfbGameReference,
  week: number,
  request: Fetcher,
  signal?: AbortSignal
): Promise<Summary> {
  if (!Number.isSafeInteger(game.id) || game.id <= 0 || !Number.isFinite(Date.parse(game.startDate))) {
    throw new Error("CFB scoreboard game identity is invalid.");
  }

  const params = new URLSearchParams({
    gameId: String(game.id),
    week: String(week),
    date: game.startDate,
    completed: String(game.completed === true),
  });
  const summary = await json<Summary>(request, `/api/cfb/weekly-summary?${params.toString()}`, signal);
  const expectedEspnWeek = week === 0 ? 1 : week;
  const summaryWeek = Number(summary.header?.week);

  if (
    String(summary.header?.id) !== String(game.id) ||
    summary.header?.season?.year !== 2026 ||
    summary.header?.season?.type !== 2 ||
    summaryWeek !== expectedEspnWeek
  ) {
    throw new Error("ESPN game does not match the requested 2026 week.");
  }

  const eventDateMs = Date.parse(game.startDate);
  const weekZeroCutoff = Date.parse(CFB_2026_WEEK_ZERO_CUTOFF);
  if (
    (week === 0 && eventDateMs >= weekZeroCutoff) ||
    (week === 1 && eventDateMs < weekZeroCutoff)
  ) {
    throw new Error("ESPN game date does not match the requested week.");
  }

  const competition = summary.header?.competitions?.[0];
  const competitors = competition?.competitors;
  if (
    !competition ||
    String(competition.id) !== String(game.id) ||
    !Array.isArray(competitors) ||
    competitors.length !== 2
  ) {
    throw new Error("ESPN game participants could not be verified.");
  }

  const ids = competitors.map((participant: any) => String(participant.team?.id ?? ""));
  if (ids.some(id => !/^[1-9]\d*$/.test(id)) || new Set(ids).size !== 2) {
    throw new Error("ESPN game team identities are invalid.");
  }

  const homeId = game.homeTeamId == null ? null : String(game.homeTeamId);
  const awayId = game.awayTeamId == null ? null : String(game.awayTeamId);
  const home = competitors.filter((participant: any) => participant.homeAway === "home");
  const away = competitors.filter((participant: any) => participant.homeAway === "away");
  if (
    home.length !== 1 ||
    away.length !== 1 ||
    (homeId !== null && String(home[0].team?.id) !== homeId) ||
    (awayId !== null && String(away[0].team?.id) !== awayId)
  ) {
    throw new Error("ESPN participants do not match the scoreboard teams.");
  }

  return summary;
}

function indexHistory(facts: PreviousHigh[]) {
  const index = new Map<string, PreviousHigh | null>();
  for (const fact of facts) {
    const key = `${fact.game_id}:${fact.player_id}:${fact.category}`;
    index.set(key, index.has(key) ? null : fact);
  }
  return index;
}

function playerStatsFromSummary(
  game: CfbGameReference,
  summary: Summary,
  facts: PreviousHigh[]
): PlayerStat[] {
  const competition = summary.header?.competitions?.[0];
  const competitors = competition?.competitors ?? [];
  const home = competitors.find((team: any) => team.homeAway === "home");
  const away = competitors.find((team: any) => team.homeAway === "away");
  const homeId = String(home?.team?.id ?? "");
  const homeName = home?.team?.displayName ?? home?.team?.shortDisplayName ?? "";
  const awayName = away?.team?.displayName ?? away?.team?.shortDisplayName ?? "";
  const completed = competition?.status?.type?.completed === true;
  const history = indexHistory(facts);
  const output: PlayerStat[] = [];
  const teamStats: PlayerStat[] = [];

  for (const teamBox of summary.boxscore?.players ?? []) {
    const teamId = String(teamBox.team?.id ?? "");
    if (!competitors.some((team: any) => String(team.team?.id) === teamId)) continue;

    const teamName = teamBox.team?.displayName ?? teamBox.team?.shortDisplayName ?? "";
    const opponent = teamId === homeId ? awayName : homeName;
    const playingNow =
      competition?.status?.type?.state === "in" &&
      competition?.status?.type?.completed !== true &&
      competitors.filter((team: any) => String(team.team?.id) === teamId).length === 1;

    const teamBoxes = summary.boxscore?.teams ?? [];
    const ownBox = teamBoxes.find((box: any) => String(box.team?.id) === teamId);
    const otherBox = teamBoxes.find((box: any) => String(box.team?.id) !== teamId);
    const turnovers = (box: any) => {
      const value = box?.statistics?.find((stat: any) => stat.name === "turnovers")?.displayValue;
      return value == null || value === "" ? NaN : Number(value);
    };
    if (Number.isFinite(turnovers(ownBox)) && Number.isFinite(turnovers(otherBox))) {
      teamStats.push({
        team: teamName,
        category: "defensive",
        stat: "MARGIN",
        value: turnovers(otherBox) - turnovers(ownBox),
        gameId: game.id,
        opponent,
      } as PlayerStat);
    }

    const defensiveStats = (teamBox.statistics ?? []).find(
      (category: any) => category.name?.toLowerCase() === "defensive"
    );
    if (defensiveStats?.totals) {
      const labels = defensiveStats.labels ?? [];
      const totals = defensiveStats.totals;
      for (let index = 0; index < totals.length; index++) {
        const label = labels[index] ?? "";
        if (!["TOT", "SACKS", "TFL", "PD", "TD"].includes(label)) continue;
        const numericValue = Number(String(totals[index]).replace(/,/g, "").replace(/[^0-9.-]/g, ""));
        if (!Number.isFinite(numericValue)) continue;
        teamStats.push({
          team: teamName,
          category: "defensive",
          stat: label,
          value: numericValue,
          gameId: game.id,
          opponent,
        } as PlayerStat);
      }
    }

    for (const category of teamBox.statistics ?? []) {
      const categoryName = String(category.name ?? "").toLowerCase();
      const supportedLabels = PLAYER_SUPPORTED_LABELS[categoryName];
      if (!supportedLabels) continue;

      const labels = category.labels ?? [];
      for (const athlete of category.athletes ?? []) {
        const player = athlete.athlete;
        if (!player?.displayName) continue;

        const playerId = Number(player.id);
        const stats = athlete.stats ?? [];
        for (let index = 0; index < stats.length; index++) {
          const label = labels[index];
          if (!supportedLabels.has(label)) continue;

          const statValue = stats[index];
          const directValue = typeof statValue === "number" ? statValue : Number(statValue);
          const numericValue = Number.isFinite(directValue)
            ? directValue
            : Number(String(statValue).replace(/,/g, "").replace(/[^0-9.-]/g, ""));
          if (!Number.isFinite(numericValue)) continue;

          const defensiveStat =
            categoryName === "interceptions"
              ? label === "TD" ? "TD" : "INT"
              : categoryName === "fumbles" ? "FR" : label;
          const stat = {
            playerId,
            player: player.displayName,
            team: teamName,
            playingNow,
            category: categoryName === "defensive" || categoryName === "interceptions" || categoryName === "fumbles"
              ? "defensive"
              : categoryName,
            stat: defensiveStat,
            value: numericValue,
            gameId: game.id,
            opponent,
          } as PlayerStat;

          const fact = history.get(`${game.id}:${playerId}:${stat.category}`);
          if (
            fact &&
            completed &&
            stat.stat === "YDS" &&
            Number.isSafeInteger(stat.value) &&
            fact.season === 2026 &&
            fact.season_type === "regular" &&
            fact.team_id === teamId &&
            fact.complete === true &&
            fact.reason === null &&
            Number.isSafeInteger(fact.previous_high) &&
            Number.isSafeInteger(fact.revision) &&
            fact.revision > 0 &&
            stat.value > fact.previous_high!
          ) {
            stat.seasonHigh = true;
          }

          output.push(stat);
        }
      }
    }
  }

  return [...output, ...teamStats];
}

/** Fetch one ESPN summary per game; browser-side parsing keeps the Worker under its CPU ceiling. */
export async function fetchCfbWeeklyPlayerStats(
  games: CfbGameReference[],
  week: number,
  request: Fetcher = fetch,
  signal?: AbortSignal
): Promise<PlayerStat[]> {
  if (!Number.isSafeInteger(week) || week < 0 || week > 14) {
    throw new Error("Invalid 2026 CFB regular-season week.");
  }
  if (!games.length) return [];

  const parts = await mapWithConcurrency(games, 4, async game => {
    const summaryPromise = loadCfbWeeklySummary(game, week, request, signal);
    const historyPromise = json<PreviousHigh[]>(
      request,
      `/api/cfb/weekly-history?gameId=${encodeURIComponent(String(game.id))}`,
      signal
    ).catch(() => []);
    const [summary, history] = await Promise.all([summaryPromise, historyPromise]);
    return playerStatsFromSummary(game, summary, Array.isArray(history) ? history : []);
  });

  return parts.flat();
}

/** Merge one-game team observations without double-counting identities or coverage exclusions. */
export function mergeCfbWeeklyTeams(week: number, parts: WeeklyTeams[]): WeeklyTeams {
  const rows = new Map<string, WeeklyTeams["rows"][number]>();
  const excluded = new Set<string>();
  const unknown = new Set<string>();
  const pending = new Set<string>();
  const completed = new Set<string>();

  for (const part of parts) {
    if (part.season !== 2026 || part.week !== week || part.complete !== false) {
      throw new Error("CFB team observation does not match the selected week.");
    }
    for (const row of part.rows) {
      const key = `${row.gameId}:${row.teamId}`;
      if (rows.has(key)) throw new Error("Duplicate CFB team/game observation.");
      rows.set(key, row);
    }
    for (const id of part.excludedTeamIds ?? []) excluded.add(id);
    for (const id of part.unverifiedTeamIds ?? []) unknown.add(id);
    for (const id of part.pendingTeams ?? []) pending.add(id);
    for (const id of part.completedTeams ?? []) completed.add(id);
  }

  const observedAt = parts.map(part => part.observedAt).filter(Boolean).sort().at(-1) ?? new Date().toISOString();
  return {
    season: 2026,
    week,
    games: parts.reduce((total, part) => total + part.games, 0),
    observedAt,
    rows: [...rows.values()],
    excludedNonFbs: excluded.size,
    unverifiedTeams: unknown.size,
    excludedTeamIds: [...excluded],
    unverifiedTeamIds: [...unknown],
    complete: false,
    pendingTeams: [...pending],
    completedTeams: [...completed],
  };
}

/** Team weekly view uses the same one-game Worker requests; heavy parsing stays in the browser. */
export async function fetchCfbWeeklyTeamStats(
  week: number | null,
  request: Fetcher = fetch,
  signal?: AbortSignal
): Promise<WeeklyTeams> {
  if (week === 0 || (week !== null && (!Number.isSafeInteger(week) || week < 1 || week > 14))) {
    throw new Error("Invalid 2026 CFB team week.");
  }

  const schedule = await fetchCfbWeeklyScoreboard(week, request, signal);
  const selectedWeek = week ?? schedule.week ?? null;
  if (!Number.isSafeInteger(selectedWeek) || selectedWeek === null || selectedWeek < 1 || selectedWeek > 14) {
    throw new Error("ESPN did not identify a valid CFB regular-season week.");
  }

  // Week 7 has an existing retained team snapshot; keep using it unchanged.
  if (selectedWeek === 7) {
    return {
      ...(await json<WeeklyTeams>(request, "/cfb-team-week7-2026.json", signal)),
      refreshable: false,
    };
  }

  const games = schedule.games;
  if (!games.length) {
    return {
      season: 2026, week: selectedWeek, games: 0, observedAt: new Date().toISOString(),
      rows: [], excludedNonFbs: 0, unverifiedTeams: 0, excludedTeamIds: [], unverifiedTeamIds: [],
      complete: false, pendingTeams: [], completedTeams: [], refreshable: false,
    };
  }

  const parts = await mapWithConcurrency(games, 4, async game => {
    const summary = await loadCfbWeeklySummary(game, selectedWeek, request, signal);
    const competition = summary.header?.competitions?.[0];
    const summaryWeek = Number(summary.header?.week);
    const event = {
      id: String(game.id),
      date: game.startDate,
      season: { year: 2026, type: 2 },
      week: { number: summaryWeek },
      competitions: [competition],
    };
    const board = {
      season: { year: 2026, type: 2 },
      week: { number: selectedWeek },
      events: [event],
    };
    return projectCfbWeeklyTeams(board, [summary], selectedWeek);
  });

  return {
    ...mergeCfbWeeklyTeams(selectedWeek, parts),
    refreshable: games.some(game => game.completed !== true),
  };
}
