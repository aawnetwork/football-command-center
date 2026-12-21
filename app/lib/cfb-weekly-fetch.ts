import type { PlayerStat } from "./cfb-helpers";
import type { WeeklyTeams } from "./cfb-weekly-team-stats";

export type CfbGameReference = { id: number; startDate: string; homeTeamId?: string | number | null; awayTeamId?: string | number | null; completed?: boolean; live?: boolean };
type Fetcher = typeof fetch;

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

async function json<T>(request: Fetcher, url: string, signal?: AbortSignal): Promise<T> {
  const response = await request(url, { cache: "no-store", signal });
  if (!response.ok) throw new Error(`CFB weekly request failed (${response.status}).`);
  return response.json() as Promise<T>;
}

/** Fetch one ESPN game summary per Worker request, keeping each execution below the Free CPU ceiling. */
export async function fetchCfbWeeklyPlayerStats(
  games: CfbGameReference[],
  week: number,
  request: Fetcher = fetch,
  signal?: AbortSignal
): Promise<PlayerStat[]> {
  if (!Number.isSafeInteger(week) || week < 0 || week > 14) throw new Error("Invalid 2026 CFB regular-season week.");
  if (!games.length) return [];
  const historyGameIds = games.map(game => String(game.id)).join(",");
  const shards = games.flatMap(game => {
    if (!Number.isSafeInteger(game.id) || game.id <= 0 || !Number.isFinite(Date.parse(game.startDate))) {
      throw new Error("CFB scoreboard game identity is invalid.");
    }
    const teamIds = [game.homeTeamId, game.awayTeamId]
      .map(value => value === null || value === undefined ? "" : String(value))
      .filter(value => /^[1-9]\\d*$/.test(value));
    if (teamIds.length !== 2 || teamIds[0] === teamIds[1]) {
      throw new Error("CFB scoreboard game is missing two verified team IDs.");
    }
    return teamIds.map(teamId => ({ game, teamId }));
  });
  const parts = await mapWithConcurrency(shards, 4, async ({ game, teamId }) => {
    const params = new URLSearchParams({
      gameId: String(game.id),
      teamId,
      week: String(week),
      date: game.startDate,
      historyGameIds,
    });
    const rows = await json<PlayerStat[]>(request, `/api/player-stats?${params.toString()}`, signal);
    if (!Array.isArray(rows)) throw new Error("CFB game/team statistics response is invalid.");
    return rows;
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

/** Team weekly view uses the same one-game Worker requests as player Stats. */
export async function fetchCfbWeeklyTeamStats(
  week: number | null,
  request: Fetcher = fetch,
  signal?: AbortSignal
): Promise<WeeklyTeams> {
  if (week === 0 || week !== null && (!Number.isSafeInteger(week) || week < 1 || week > 14)) {
    throw new Error("Invalid 2026 CFB team week.");
  }
  const scheduleUrl = week === null ? "/api/scoreboard" : `/api/scoreboard?week=${week}`;
  const schedule = await json<{ week?: number | null; games?: CfbGameReference[] }>(request, scheduleUrl, signal);
  const selectedWeek = week ?? schedule.week ?? null;
  if (!Number.isSafeInteger(selectedWeek) || selectedWeek === null || selectedWeek < 1 || selectedWeek > 14) {
    throw new Error("ESPN did not identify a valid CFB regular-season week.");
  }

  // Week 7 has an existing retained team snapshot; keep using it unchanged.
  if (selectedWeek === 7) {
    return { ...(await json<WeeklyTeams>(request, "/api/player-stats?view=teams&week=7", signal)), refreshable: false };
  }

  const games = Array.isArray(schedule.games) ? schedule.games : [];
  if (!games.length) {
    return {
      season: 2026, week: selectedWeek, games: 0, observedAt: new Date().toISOString(),
      rows: [], excludedNonFbs: 0, unverifiedTeams: 0, excludedTeamIds: [], unverifiedTeamIds: [],
      complete: false, pendingTeams: [], completedTeams: [], refreshable: false,
    };
  }

  const parts = await mapWithConcurrency(games, 4, async game => {
    if (!Number.isSafeInteger(game.id) || game.id <= 0 || !Number.isFinite(Date.parse(game.startDate))) {
      throw new Error("CFB scoreboard game identity is invalid.");
    }
    const params = new URLSearchParams({
      view: "teams",
      gameId: String(game.id),
      week: String(selectedWeek),
      date: game.startDate,
    });
    return json<WeeklyTeams>(request, `/api/player-stats?${params.toString()}`, signal);
  });
  return { ...mergeCfbWeeklyTeams(selectedWeek, parts), refreshable: games.some(game => game.completed !== true) };
}
