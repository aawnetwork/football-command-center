export const revalidate = 0;

const ESPN_SCOREBOARD_URL =
  "https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard";
const CFBD_GAMES_URL = "https://api.collegefootballdata.com/games";

async function streamUpstream(url: string, headers: HeadersInit, cacheControl: string, source: string) {
  const upstream = await fetch(url, { headers, cache: "no-store" });
  if (!upstream.ok) {
    return Response.json(
      { error: `${source} scoreboard request failed.`, status: upstream.status },
      { status: upstream.status }
    );
  }
  if (!upstream.body) {
    return Response.json({ error: `${source} returned an empty scoreboard response.` }, { status: 502 });
  }
  return new Response(upstream.body, {
    headers: {
      "Content-Type": upstream.headers.get("content-type") ?? "application/json",
      "Cache-Control": cacheControl,
      "X-AAW-CFB-Source": source.toLowerCase(),
    },
  });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const weeks = params.getAll("week");
  if (weeks.length > 1) {
    return Response.json({ error: "Duplicate CFB week selection." }, { status: 400 });
  }

  const week = weeks[0] ?? null;
  if (week !== null && (!/^\d+$/.test(week) || Number(week) > 16)) {
    return Response.json({ error: "Invalid 2026 CFB week." }, { status: 400 });
  }

  try {
    if (week !== null && Number(week) <= 14) {
      const apiKey = process.env.CFBD_API_KEY;
      if (apiKey) {
        const url = new URL(CFBD_GAMES_URL);
        url.searchParams.set("year", "2026");
        url.searchParams.set("week", week);
        url.searchParams.set("seasonType", "regular");
        url.searchParams.set("classification", "fbs");
        try {
          const cfbdResponse = await streamUpstream(
            url.toString(),
            { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
            "public, max-age=60, s-maxage=300",
            "CFBD"
          );
          if (cfbdResponse.ok) return cfbdResponse;
        } catch {
          // Fall through to the public ESPN scoreboard if CFBD is unavailable.
        }
      }
    }

    const url = new URL(ESPN_SCOREBOARD_URL);
    url.searchParams.set("seasontype", week === null ? "2" : "3");
    url.searchParams.set("groups", "80");
    url.searchParams.set("year", "2026");
    if (week !== null) url.searchParams.set("week", week);
    return await streamUpstream(url.toString(), { Accept: "application/json" }, "no-store", "ESPN");
  } catch {
    return Response.json({ error: "Unable to retrieve the CFB scoreboard." }, { status: 502 });
  }
}
