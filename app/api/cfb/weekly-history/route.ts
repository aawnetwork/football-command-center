import { loadCfbPreviousHighs, type PreviousHigh } from "../../../lib/cfb-history";

export const revalidate = 0;

const historyCache = new Map<string, {
  expiresAt: number;
  promise: Promise<PreviousHigh[]>;
}>();

function loadHistory(gameId: string): Promise<PreviousHigh[]> {
  const now = Date.now();
  const cached = historyCache.get(gameId);
  if (cached && cached.expiresAt > now) return cached.promise;

  const promise = loadCfbPreviousHighs([gameId]);
  const entry = { expiresAt: now + 300_000, promise };
  historyCache.set(gameId, entry);

  void promise.then(records => {
    if (historyCache.get(gameId)?.promise === promise) {
      entry.expiresAt = Date.now() + (records.length ? 300_000 : 30_000);
    }
  }).catch(() => {
    if (historyCache.get(gameId)?.promise === promise) historyCache.delete(gameId);
  });

  if (historyCache.size > 64) {
    const oldest = historyCache.keys().next().value;
    if (oldest) historyCache.delete(oldest);
  }

  return promise;
}

export async function GET(request: Request) {
  const gameId = new URL(request.url).searchParams.get("gameId");
  if (!gameId || !/^[1-9]\\d*$/.test(gameId)) {
    return Response.json({ error: "A valid CFB game ID is required." }, { status: 400 });
  }

  const records = await loadHistory(gameId);
  return Response.json(records, {
    headers: {
      "Cache-Control": records.length ? "public, max-age=60, s-maxage=300" : "no-store",
    },
  });
}
