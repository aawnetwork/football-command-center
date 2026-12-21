import { getCloudflareContext } from "@opennextjs/cloudflare";
import { loadCfbPreviousHighs, type CfbHistoryRuntimeConfig, type PreviousHigh } from "../../../lib/cfb-history";

export const revalidate = 0;

const historyCache = new Map<string, {
  expiresAt: number;
  promise: Promise<PreviousHigh[]>;
}>();

function loadHistory(gameIds: string[], runtime: CfbHistoryRuntimeConfig): Promise<PreviousHigh[]> {
  const key = [...gameIds].sort().join(",");
  const now = Date.now();
  const cached = historyCache.get(key);
  if (cached && cached.expiresAt > now) return cached.promise;

  const promise = loadCfbPreviousHighs(gameIds, runtime);
  const entry = { expiresAt: now + 300_000, promise };
  historyCache.set(key, entry);

  void promise.then(records => {
    if (historyCache.get(key)?.promise === promise) {
      entry.expiresAt = Date.now() + (records.length ? 300_000 : 30_000);
    }
  }).catch(() => {
    if (historyCache.get(key)?.promise === promise) historyCache.delete(key);
  });

  if (historyCache.size > 16) {
    const oldest = historyCache.keys().next().value;
    if (oldest) historyCache.delete(oldest);
  }

  return promise;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const raw = params.getAll("gameIds");
  if (raw.length !== 1 || !raw[0]) {
    return Response.json({ error: "A comma-separated list of CFB game IDs is required." }, { status: 400 });
  }

  const gameIds = [...new Set(raw[0].split(",").map(value => value.trim()))];
  if (
    gameIds.length < 1 ||
    gameIds.length > 200 ||
    gameIds.some(gameId => !/^[1-9]\d*$/.test(gameId))
  ) {
    return Response.json({ error: "The CFB game ID list is invalid." }, { status: 400 });
  }

  const { env } = getCloudflareContext();
  const workerEnv = env as unknown as Record<string, unknown>;
  const runtime: CfbHistoryRuntimeConfig = {
    supabaseUrl: typeof workerEnv.SUPABASE_URL === "string" ? workerEnv.SUPABASE_URL : undefined,
    supabaseReadKey: typeof workerEnv.SUPABASE_POLL_READ_KEY === "string" ? workerEnv.SUPABASE_POLL_READ_KEY : undefined,
  };
  const records = await loadHistory(gameIds, runtime);
  return Response.json(records, {
    headers: {
      "Cache-Control": records.length ? "public, max-age=60, s-maxage=300" : "no-store",
    },
  });
}
