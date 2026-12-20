import { NextResponse } from "next/server";
import { possessionSide } from "../../../lib/gameday-status";
import { contextSelection, normalizeGameContext } from "../../../lib/game-context";

export const revalidate = 30;

const ESPN_SCOREBOARD_URL =
  "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard";

type EdgeCache = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
};

function getEdgeCache(): EdgeCache | undefined {
  return (globalThis as typeof globalThis & {
    caches?: { default?: EdgeCache };
  }).caches?.default;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const week = searchParams.get("week");
  let selection;
  try {
    selection = contextSelection(searchParams, "NFL");
  } catch {
    return NextResponse.json({ error: "Invalid season/week/season type." }, { status: 400 });
  }

  // Cache the completed scoreboard response at the Cloudflare edge. This
  // avoids repeating both the ESPN download/JSON parse and the per-game
  // normalization work on every request. The request URL includes the
  // season/week query, so each selection has its own 30-second cache entry.
  const edgeCache = getEdgeCache();
  const cacheKey = new Request(request.url, { method: "GET" });
  if (edgeCache) {
    try {
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const headers = new Headers(cached.headers);
        headers.set("X-AAW-Scoreboard-Cache", "HIT");
        return new Response(cached.body, {
          status: cached.status,
          statusText: cached.statusText,
          headers,
        });
      }
    } catch (cacheError) {
      console.warn("NFL scoreboard edge-cache read failed:", cacheError);
    }
  }

  try {
    const scoreboardUrl = new URL(ESPN_SCOREBOARD_URL);
    scoreboardUrl.searchParams.set("seasontype", String(selection.seasonType));
    if (selection.season !== undefined) scoreboardUrl.searchParams.set("year", String(selection.season));

    if (week) {
      scoreboardUrl.searchParams.set("week", week);
    }

    // The full route response is cached with Cloudflare Cache API below.
    // Do not also populate Next's data cache for the ESPN response.
    const response = await fetch(scoreboardUrl, { cache: "no-store" });

    if (!response.ok) {
      return NextResponse.json(
        {
          error: "ESPN NFL scoreboard request failed.",
          status: response.status,
        },
        { status: response.status }
      );
    }

    const data = await response.json();
    const sourceCheckedAt = new Date().toISOString();

    const games = (data.events ?? []).map((event: any) => {
      const competition = event.competitions?.[0];

      const home = competition?.competitors?.find(
        (team: any) => team.homeAway === "home"
      );

      const away = competition?.competitors?.find(
        (team: any) => team.homeAway === "away"
      );

      return {
        id: Number(event.id),
        context: normalizeGameContext("NFL", event, data, selection, sourceCheckedAt),
        possession: possessionSide(competition),
        startDate: event.date,
        homeLogo: home?.team?.logo ?? null,
        awayLogo: away?.team?.logo ?? null,
        statusDetail: competition?.status?.type?.state === "in"
          ? competition?.status?.type?.shortDetail ?? null : null,
        homeTeam: home?.team?.displayName ?? "",
        awayTeam: away?.team?.displayName ?? "",
        homePoints: home?.score
          ? Number(home.score)
          : null,
        awayPoints: away?.score
          ? Number(away.score)
          : null,
        homeRecord:
          home?.records?.[0]?.summary ?? null,
        awayRecord:
          away?.records?.[0]?.summary ?? null,
        broadcasts:
          competition?.broadcasts?.flatMap(
            (broadcast: any) => broadcast.names ?? []
          ) ?? [],
        venue: competition?.venue?.fullName ?? null,
        venueCity: competition?.venue?.address?.city ?? null,
        venueCountry: competition?.venue?.address?.country ?? null,
        completed:
          competition?.status?.type?.completed ?? false,
        live:
          competition?.status?.type?.state === "in",
        status:
          competition?.status?.type?.description ?? "",
      };
    });

    const result = NextResponse.json({
      games: selection.seasonType === 3 ? games.filter((game: any) => game.context.verified && game.context.seasonType === "postseason") : games,
      season: data.season?.year ?? null,
      seasonType: data.season?.type ?? null,
      contextCoverage: { sourceCheckedAt, complete: false, limitations: ["Upstream publication time is unavailable.", ...(selection.seasonType === 3 && !games.some((game: any) => game.context.verified && game.context.seasonType === "postseason") ? ["No verified NFL postseason coverage returned by this feed selection."] : [])] },
      week: selection.seasonType === 3 ? null : data.week?.number ?? (week ? Number(week) : null),
    }, {
      headers: {
        "Cache-Control": "public, max-age=30",
        "X-AAW-Scoreboard-Cache": "MISS",
      },
    });

    if (edgeCache) {
      try {
        await edgeCache.put(cacheKey, result.clone());
      } catch (cacheError) {
        console.warn("NFL scoreboard edge-cache write failed:", cacheError);
      }
    }

    return result;
  } catch (error) {
    console.error("ESPN NFL scoreboard error:", error);

    return NextResponse.json(
      {
        error: "Unable to load NFL scoreboard.",
      },
      { status: 500 }
    );
  }
}
