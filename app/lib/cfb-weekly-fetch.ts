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
  homeTeam?: string;
  awayTeam?: string;
  homePoints?: number | null;
  awayPoints?: number | null;
  completed?: boolean;
  live?: boolean;
};
type Fetcher = typeof fetch;
type CfbdAthlete = { id?: string | number; name?: string; stat?: unknown };
type CfbdType = { name?: string; athletes?: CfbdAthlete[] };
type CfbdCategory = { name?: string; types?: CfbdType[] };
type CfbdTeam = {
  team?: string;
  homeAway?: "home" | "away";
  points?: number | null;
  categories?: CfbdCategory[];
};
type CfbdPlayerGame = { id?: string | number; teams?: CfbdTeam[] };
type CfbdTeamStat = { category?: string; stat?: string | number | null };
type CfbdTeamGameTeam = {
  teamId?: string | number;
  team?: string;
  homeAway?: "home" | "away";
  points?: number | null;
  stats?: CfbdTeamStat[];
};
type CfbdTeamGame = { id?: string | number; teams?: CfbdTeamGameTeam[] };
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
      statistics?: { name?: string; displayValue?: string | null }[];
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

const RETRYABLE_UPSTREAM_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

async function json<T>(request: Fetcher, url: string, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await request(url, { cache: "no-store", signal });
    if (response.ok) return response.json() as Promise<T>;
    if (!RETRYABLE_UPSTREAM_STATUSES.has(response.status) || attempt === 2) {
      throw new Error("CFB weekly request failed (" + response.status + ").");
    }
    await new Promise(resolve => setTimeout(resolve, 500 * (2 ** attempt)));
  }
  throw new Error("CFB weekly request failed after retries.");
}

function numericValue(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const direct = typeof value === "number" ? value : Number(value);
  const parsed = Number.isFinite(direct)
    ? direct
    : Number(String(value).replace(/,/g, "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function cfbdGameToSummary(
  rawGame: CfbdPlayerGame | null,
  rawTeamGame: CfbdTeamGame | null,
  game: CfbGameReference,
  week: number
): Summary {
  const homeId = game.homeTeamId == null ? "" : String(game.homeTeamId);
  const awayId = game.awayTeamId == null ? "" : String(game.awayTeamId);
  if (
    !Number.isSafeInteger(game.id) || game.id <= 0 ||
    !/^[1-9]\d*$/.test(homeId) || !/^[1-9]\d*$/.test(awayId) || homeId === awayId
  ) {
    throw new Error("CFBD scoreboard team identity is invalid.");
  }

  const rawPlayerTeams = rawGame?.teams ?? [];
  const rawHome = rawPlayerTeams.find(team => team.homeAway === "home");
  const rawAway = rawPlayerTeams.find(team => team.homeAway === "away");
  if (rawGame && (rawPlayerTeams.length !== 2 || !rawHome || !rawAway)) {
    throw new Error("CFBD player-stat participants could not be verified.");
  }

  const homeTeam = game.homeTeam ?? rawHome?.team ?? "Unknown";
  const awayTeam = game.awayTeam ?? rawAway?.team ?? "Unknown";
  const homePoints = game.homePoints ?? rawHome?.points ?? null;
  const awayPoints = game.awayPoints ?? rawAway?.points ?? null;
  const completed = game.completed === true;
  const live = game.live === true;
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
      team: { id: homeId, displayName: homeTeam },
      score: homePoints == null ? undefined : String(homePoints),
      records: [],
    },
    {
      homeAway: "away",
      team: { id: awayId, displayName: awayTeam },
      score: awayPoints == null ? undefined : String(awayPoints),
      records: [],
    },
  ];
  const competition = {
    id: String(game.id),
    date: game.startDate,
    competitors,
    status: { type: statusType },
  };

  const teamForSide = (side: "home" | "away") => side === "home" ? rawHome : rawAway;
  const teamIdForSide = (side: "home" | "away") => side === "home" ? homeId : awayId;
  const displayNameForSide = (side: "home" | "away") => side === "home" ? homeTeam : awayTeam;

  const playerBoxes = (["home", "away"] as const).map(side => {
    const team = teamForSide(side);
    const statistics = (team?.categories ?? []).map(category => {
      const types = category.types ?? [];
      const labels = types.map(type => String(type.name ?? ""));
      const athleteMap = new Map<string, {
        athlete: { id: string; displayName: string };
        stats: unknown[];
      }>();

      types.forEach((type, typeIndex) => {
        for (const athlete of type.athletes ?? []) {
          const id = String(athlete.id ?? "");
          const name = String(athlete.name ?? "");
          if (!/^[1-9]\d*$/.test(id) || !name) continue;
          let entry = athleteMap.get(id);
          if (!entry) {
            entry = {
              athlete: { id, displayName: name },
              stats: Array(labels.length).fill(undefined),
            };
            athleteMap.set(id, entry);
          }
          entry.stats[typeIndex] = athlete.stat;
        }
      });

      const athletes = [...athleteMap.values()];
      const totals = labels.map((_label, index) => {
        const values = athletes.map(athlete => numericValue(athlete.stats[index]));
        if (values.some(value => value !== null)) {
          return values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
        }
        return athletes.length === 0 ? 0 : null;
      });

      return { name: category.name, labels, athletes, totals };
    });

    return {
      team: { id: teamIdForSide(side), displayName: displayNameForSide(side) },
      statistics,
    };
  });

  const rawTeamBoxes = rawTeamGame?.teams ?? [];
  const rawTeamHome = rawTeamBoxes.find(team => team.homeAway === "home");
  const rawTeamAway = rawTeamBoxes.find(team => team.homeAway === "away");
  if (rawTeamGame && (rawTeamBoxes.length !== 2 || !rawTeamHome || !rawTeamAway)) {
    throw new Error("CFBD team-stat participants could not be verified.");
  }

  const teamBoxes = (["home", "away"] as const).map(side => {
    const rawTeam = side === "home" ? rawTeamHome : rawTeamAway;
    const expectedId = teamIdForSide(side);
    if (rawTeam && String(rawTeam.teamId) !== expectedId) {
      throw new Error("CFBD team-stat identity does not match the scoreboard.");
    }
    const statistics = (rawTeam?.stats ?? [])
      .filter(stat => typeof stat.category === "string" && stat.category.length > 0)
      .map(stat => ({
        name: String(stat.category),
        displayValue: stat.stat == null ? null : String(stat.stat),
      }));
    return { team: { id: expectedId }, statistics };
  });

  return {
    header: {
      id: String(game.id),
      season: { year: 2026, type: 2 },
      week,
      competitions: [competition],
    },
    boxscore: {
      teams: teamBoxes,
      players: playerBoxes,
    },
  };
}

function boardForGame(game: CfbGameReference, week: number, summary: Summary) {
  const competition = summary.header?.competitions?.[0];
  return {
    season: { year: 2026, type: 2 },
    week: { number: week },
    events: [{
      id: String(game.id),
      date: game.startDate,
      season: { year: 2026, type: 2 },
      week: { number: week },
      competitions: [competition],
    }],
  };
}

async function loadCfbdWeeklyPlayers(
  week: number,
  request: Fetcher,
  signal?: AbortSignal
): Promise<CfbdPlayerGame[]> {
  const data = await json<unknown>(request, "/api/cfb/weekly-players?week=" + week, signal);
  if (!Array.isArray(data)) throw new Error("CFBD weekly player statistics are not a game array.");
  return data as CfbdPlayerGame[];
}

async function loadCfbdWeeklyTeams(
  week: number,
  request: Fetcher,
  signal?: AbortSignal
): Promise<CfbdTeamGame[]> {
  const data = await json<unknown>(request, "/api/cfb/weekly-teams?week=" + week, signal);
  if (!Array.isArray(data)) throw new Error("CFBD weekly team statistics are not a game array.");
  return data as CfbdTeamGame[];
}

export async function fetchCfbWeeklyScoreboard(
  week: number | null,
  request: Fetcher = fetch,
  signal?: AbortSignal
) {
  if (week !== null && (!Number.isSafeInteger(week) || week < 0 || week > 16)) {
    throw new Error("Invalid 2026 CFB scoreboard week.");
  }
  const url = week === null ? "/api/cfb/weekly-scoreboard" : "/api/cfb/weekly-scoreboard?week=" + week;
  const raw = await json<unknown>(request, url, signal);
  return normalizeCfbScoreboard(raw, week);
}

function indexHistory(facts: PreviousHigh[]) {
  const index = new Map<string, PreviousHigh | null>();
  for (const fact of facts) {
    const key = String(fact.game_id) + ":" + String(fact.player_id) + ":" + fact.category;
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
        const numeric = numericValue(totals[index]);
        if (numeric === null) continue;
        teamStats.push({
          team: teamName,
          category: "defensive",
          stat: label,
          value: numeric,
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
        if (!Number.isSafeInteger(playerId) || playerId <= 0) continue;
        const stats = athlete.stats ?? [];
        for (let index = 0; index < stats.length; index++) {
          const label = labels[index];
          if (!supportedLabels.has(label)) continue;

          const numeric = numericValue(stats[index]);
          if (numeric === null) continue;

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
            value: numeric,
            gameId: game.id,
            opponent,
          } as PlayerStat;

          const fact = history.get(String(game.id) + ":" + playerId + ":" + stat.category);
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

/** Fetch one CFBD weekly player-stat response; parsing and projection happen in the browser. */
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

  const gameIds = games.map(game => String(game.id));
  if (gameIds.some(id => !/^[1-9]\d*$/.test(id)) || new Set(gameIds).size !== gameIds.length) {
    throw new Error("CFB scoreboard game IDs are invalid or duplicated.");
  }

  const [rawGames, rawTeamGames, facts] = await Promise.all([
    loadCfbdWeeklyPlayers(week, request, signal),
    loadCfbdWeeklyTeams(week, request, signal),
    json<PreviousHigh[]>(
      request,
      "/api/cfb/weekly-history?gameIds=" + encodeURIComponent(gameIds.join(",")),
      signal
    ).catch(() => []),
  ]);
  const rawById = new Map<number, CfbdPlayerGame>();
  for (const raw of rawGames) {
    const id = Number(raw.id);
    if (!Number.isSafeInteger(id) || id <= 0 || rawById.has(id)) {
      throw new Error("CFBD weekly player data contains an invalid or duplicate game ID.");
    }
    rawById.set(id, raw);
  }
  const teamById = new Map<number, CfbdTeamGame>();
  for (const raw of rawTeamGames) {
    const id = Number(raw.id);
    if (!Number.isSafeInteger(id) || id <= 0 || teamById.has(id)) {
      throw new Error("CFBD weekly team data contains an invalid or duplicate game ID.");
    }
    teamById.set(id, raw);
  }

  const parts = games.map(game => {
    const raw = rawById.get(game.id) ?? null;
    const rawTeam = teamById.get(game.id) ?? null;
    if (game.completed === true && (!raw || !rawTeam)) {
      throw new Error("CFBD weekly boxscore data is missing completed game " + game.id + ".");
    }
    return playerStatsFromSummary(
      game,
      cfbdGameToSummary(raw, rawTeam, game, week),
      Array.isArray(facts) ? facts : []
    );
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
      const key = row.gameId + ":" + row.teamId;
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

/** Team weekly view combines CFBD player and exact team boxscores; aggregation stays in the browser. */
export async function fetchCfbWeeklyTeamStats(
  week: number | null,
  request: Fetcher = fetch,
  signal?: AbortSignal
): Promise<WeeklyTeams> {
  if (week !== null && (!Number.isSafeInteger(week) || week < 0 || week > 16)) {
    throw new Error("Invalid 2026 CFB team week.");
  }

  // Week 7 has an existing retained team snapshot; serve it as a static asset.
  if (week === 7) {
    return {
      ...(await json<WeeklyTeams>(request, "/cfb-team-week7-2026.json", signal)),
      refreshable: false,
    };
  }

  // Postseason Weeks 15–16 remain on the established ESPN team-view route.
  if (week !== null && week >= 15) {
    return json<WeeklyTeams>(request, "/api/player-stats?view=teams&week=" + week, signal);
  }

  const schedule = await fetchCfbWeeklyScoreboard(week, request, signal);
  const selectedWeek = week ?? schedule.week ?? null;
  if (!Number.isSafeInteger(selectedWeek) || selectedWeek === null || selectedWeek < 0 || selectedWeek > 16) {
    throw new Error("Scoreboard did not identify a valid CFB week.");
  }
  if (selectedWeek === 7) {
    return {
      ...(await json<WeeklyTeams>(request, "/cfb-team-week7-2026.json", signal)),
      refreshable: false,
    };
  }
  if (selectedWeek >= 15) {
    const postseason = await json<WeeklyTeams>(request, "/api/player-stats?view=teams&week=" + selectedWeek, signal);
    return {
      ...postseason,
      refreshable: schedule.games.some(game => game.completed !== true),
    };
  }

  const [rawGames, rawTeamGames] = await Promise.all([
    loadCfbdWeeklyPlayers(selectedWeek, request, signal),
    loadCfbdWeeklyTeams(selectedWeek, request, signal),
  ]);
  const rawById = new Map<number, CfbdPlayerGame>();
  for (const raw of rawGames) {
    const id = Number(raw.id);
    if (!Number.isSafeInteger(id) || id <= 0 || rawById.has(id)) {
      throw new Error("CFBD weekly player data contains an invalid or duplicate game ID.");
    }
    rawById.set(id, raw);
  }
  const teamById = new Map<number, CfbdTeamGame>();
  for (const raw of rawTeamGames) {
    const id = Number(raw.id);
    if (!Number.isSafeInteger(id) || id <= 0 || teamById.has(id)) {
      throw new Error("CFBD weekly team data contains an invalid or duplicate game ID.");
    }
    teamById.set(id, raw);
  }

  const parts = await mapWithConcurrency(schedule.games, 4, async game => {
    const raw = rawById.get(game.id) ?? null;
    const rawTeam = teamById.get(game.id) ?? null;
    if (game.completed === true && (!raw || !rawTeam)) {
      throw new Error("CFBD weekly boxscore data is missing completed game " + game.id + ".");
    }
    const summary = cfbdGameToSummary(raw, rawTeam, game, selectedWeek);
    return projectCfbWeeklyTeams(boardForGame(game, selectedWeek, summary), [summary], selectedWeek);
  });

  return {
    ...mergeCfbWeeklyTeams(selectedWeek, parts),
    refreshable: schedule.games.some(game => game.completed !== true),
  };
}
