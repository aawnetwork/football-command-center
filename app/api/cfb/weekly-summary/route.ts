export const revalidate = 0;

const ESPN_SUMMARY_URL =
  "https://site.api.espn.com/apis/site/v2/sports/football/college-football/summary";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const gameId = params.get("gameId");
  const week = params.get("week");
  const date = params.get("date");
  const completed = params.get("completed") === "true";

  if (
    !gameId || !/^[1-9]\\d*$/.test(gameId) ||
    !week || !/^\\d+$/.test(week) || Number(week) > 14 ||
    !date || !Number.isFinite(Date.parse(date))
  ) {
    return Response.json({ error: "A valid 2026 CFB game, week and kickoff date are required." }, { status: 400 });
  }

  try {
    const upstream = await fetch(ESPN_SUMMARY_URL + "?event=" + gameId, {
      cache: "no-store",
      redirect: "error",
    });
    if (!upstream.ok) {
      return Response.json(
        { error: "ESPN game summary request failed.", status: upstream.status },
        { status: upstream.status }
      );
    }
    if (!upstream.body) {
      return Response.json({ error: "ESPN returned an empty game summary." }, { status: 502 });
    }

    return new Response(upstream.body, {
      headers: {
        "Content-Type": upstream.headers.get("content-type") ?? "application/json",
        "Cache-Control": completed ? "public, max-age=60, s-maxage=300" : "no-store",
      },
    });
  } catch {
    return Response.json({ error: "Unable to retrieve the ESPN game summary." }, { status: 502 });
  }
}
