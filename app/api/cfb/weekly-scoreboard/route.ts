export const revalidate = 0;

const ESPN_SCOREBOARD_URL =
  "https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const weeks = params.getAll("week");
  if (weeks.length > 1) {
    return Response.json({ error: "Duplicate CFB week selection." }, { status: 400 });
  }

  const week = weeks[0] ?? null;
  if (week !== null && (!/^\\d+$/.test(week) || Number(week) > 16)) {
    return Response.json({ error: "Invalid 2026 CFB regular-season week." }, { status: 400 });
  }

  const url = new URL(ESPN_SCOREBOARD_URL);
  url.searchParams.set("seasontype", "2");
  url.searchParams.set("groups", "80");
  url.searchParams.set("year", "2026");
  if (week !== null) url.searchParams.set("week", week === "0" ? "1" : week);

  try {
    const upstream = await fetch(url.toString(), { cache: "no-store", redirect: "error" });
    if (!upstream.ok) {
      return Response.json(
        { error: "ESPN scoreboard request failed.", status: upstream.status },
        { status: upstream.status }
      );
    }
    if (!upstream.body) {
      return Response.json({ error: "ESPN returned an empty scoreboard response." }, { status: 502 });
    }

    const cacheControl = week !== null && Number(week) <= 14
      ? "public, max-age=60, s-maxage=300"
      : "no-store";

    return new Response(upstream.body, {
      headers: {
        "Content-Type": upstream.headers.get("content-type") ?? "application/json",
        "Cache-Control": cacheControl,
      },
    });
  } catch {
    return Response.json({ error: "Unable to retrieve the ESPN scoreboard." }, { status: 502 });
  }
}
