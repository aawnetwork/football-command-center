import { contextSelection, normalizeGameContext } from "../../app/lib/game-context";
import { possessionSide } from "../../app/lib/gameday-status";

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

function json(body: unknown, status = 200, headers?: HeadersInit) {
  return Response.json(body, { status, headers });
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/api/nfl/scoreboard") return new Response("Not found", { status: 404 });
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });

    let selection;
    try {
      selection = contextSelection(url.searchParams, "NFL");
    } catch {
      return json({ error: "Invalid season/week/season type." }, 400);
    }

    const cache = getEdgeCache();
    const cacheKey = new Request(url.toString(), { method: "GET" });
    if (cache) {
      try {
        const cached = await cache.match(cacheKey);
        if (cached) {
          const headers = new Headers(cached.headers);
          headers.set("X-AAW-Scoreboard-Cache", "HIT");
          return new Response(cached.body, {
            status: cached.status,
            statusText: cached.statusText,
            headers,
          });
        }
      } catch (error) {
        console.warn("NFL scoreboard cache read failed:", error);
      }
    }

    try {
      const scoreboardUrl = new URL(ESPN_SCOREBOARD_URL);
      scoreboardUrl.searchParams.set("seasontype", String(selection.seasonType));
      if (selection.season !== undefined) scoreboardUrl.searchParams.set("year", String(selection.season));
      if (selection.week !== undefined) scoreboardUrl.searchParams.set("week", String(selection.week));

      const upstream = await fetch(scoreboardUrl, { cf: { cacheTtl: 0, cacheEverything: false } });
      if (!upstream.ok) {
        return json({
          error: "ESPN NFL scoreboard request failed.",
          status: upstream.status,
        }, upstream.status);
      }

      const data = await upstream.json();
      const sourceCheckedAt = new Date().toISOString();
      const events = Array.isArray(data.events) ? data.events : [];
      const games = events.map((event: any) => {
        const competition = event.competitions?.[0];
        const competitors = competition?.competitors ?? [];
        const home = competitors.find((team: any) => team.homeAway === "home");
        const away = competitors.find((team: any) => team.homeAway === "away");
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
          homePoints: home?.score ? Number(home.score) : null,
          awayPoints: away?.score ? Number(away.score) : null,
          homeRecord: home?.records?.[0]?.summary ?? null,
          awayRecord: away?.records?.[0]?.summary ?? null,
          broadcasts: competition?.broadcasts?.flatMap(
            (broadcast: any) => broadcast.names ?? []
          ) ?? [],
          venue: competition?.venue?.fullName ?? null,
          venueCity: competition?.venue?.address?.city ?? null,
          venueCountry: competition?.venue?.address?.country ?? null,
          completed: competition?.status?.type?.completed ?? false,
          live: competition?.status?.type?.state === "in",
          status: competition?.status?.type?.description ?? "",
        };
      });

      const result = json({
        games: selection.seasonType === 3
          ? games.filter((game: any) => game.context.verified && game.context.seasonType === "postseason")
          : games,
        season: data.season?.year ?? null,
        seasonType: data.season?.type ?? null,
        contextCoverage: {
          sourceCheckedAt,
          complete: false,
          limitations: [
            "Upstream publication time is unavailable.",
            ...(selection.seasonType === 3 && !games.some((game: any) => game.context.verified && game.context.seasonType === "postseason")
              ? ["No verified NFL postseason coverage returned by this feed selection."]
              : []),
          ],
        },
        week: selection.seasonType === 3 ? null : data.week?.number ?? (selection.week ? selection.week : null),
      }, 200, {
        "Cache-Control": "public, max-age=30",
        "X-AAW-Scoreboard-Cache": "MISS",
      });

      if (cache) {
        try {
          await cache.put(cacheKey, result.clone());
        } catch (error) {
          console.warn("NFL scoreboard cache write failed:", error);
        }
      }
      return result;
    } catch (error) {
      console.error("ESPN NFL scoreboard error:", error);
      return json({ error: "Unable to load NFL scoreboard." }, 500);
    }
  },
};
