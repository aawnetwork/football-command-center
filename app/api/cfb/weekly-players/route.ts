export const revalidate = 0;

const CFBD_PLAYERS_URL = "https://api.collegefootballdata.com/games/players";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const weeks = params.getAll("week");
  if (weeks.length !== 1 || !/^\d+$/.test(weeks[0]) || Number(weeks[0]) > 14) {
    return Response.json({ error: "A valid 2026 CFB regular-season week is required." }, { status: 400 });
  }

  const apiKey = process.env.CFBD_API_KEY;
  if (!apiKey) {
    return Response.json({ error: "CFBD_API_KEY is not configured for this environment." }, { status: 503 });
  }

  const url = new URL(CFBD_PLAYERS_URL);
  url.searchParams.set("year", "2026");
  url.searchParams.set("week", Number(weeks[0]) <= 1 ? "1" : weeks[0]);
  url.searchParams.set("seasonType", "regular");
  url.searchParams.set("classification", "fbs");

  try {
    const upstream = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      cache: "no-store",
    });
    if (!upstream.ok) {
      return Response.json(
        { error: "CFBD weekly player-stat request failed.", status: upstream.status },
        { status: upstream.status }
      );
    }
    if (!upstream.body) {
      return Response.json({ error: "CFBD returned an empty weekly player-stat response." }, { status: 502 });
    }
    return new Response(upstream.body, {
      headers: {
        "Content-Type": upstream.headers.get("content-type") ?? "application/json",
        "Cache-Control": "public, max-age=60, s-maxage=300",
      },
    });
  } catch {
    return Response.json({ error: "Unable to retrieve CFBD weekly player statistics." }, { status: 502 });
  }
}
