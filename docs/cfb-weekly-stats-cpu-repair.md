# CFB weekly statistics CPU repair

## Why the weekly route is sharded

Cloudflare Workers Free has a 10 ms CPU budget per request. The former weekly player-stat route fetched and parsed every ESPN game summary in one invocation; a production request exceeded the budget and the Hub returned incomplete weekly data.

The weekly client now makes one request per ESPN game. Each Worker invocation validates the selected 2026 regular-season week, game ID and event date, fetches one ESPN summary, and returns that game's player rows. The browser aggregates those responses in batches of four concurrent requests.

Legacy multi-game weekly requests are rejected before summary fan-out so an old caller cannot recreate the CPU spike.

## History and team data

All game shards for a selected week carry the same `historyGameIds` set. A warm Worker isolate coalesces the corresponding read-only Supabase history lookup and briefly caches the result, rather than issuing one history RPC for every game. The cache is keyed by the sorted, unique game-ID set.

Team statistics use the same one-game request pattern. The browser merges per-game observations by game/team identity, retaining FBS membership exclusions and unverified-team information. The existing Week 7 team snapshot remains available.

## Refresh behaviour

- Historical weeks are loaded on selection and are not polled.
- Current Week refreshes only while scheduled or live games remain.
- Once all current-week games are complete, the scoreboard and team-stat refresh loops stop.
- Week 0 and Week 1 retain their date-based ESPN week mapping and separation.

## Release boundary

This repair is reviewed through a draft pull request and an isolated Cloudflare preview. It does not change production routes, traffic, secrets or deployment approval barriers. Production release remains owner-controlled.
