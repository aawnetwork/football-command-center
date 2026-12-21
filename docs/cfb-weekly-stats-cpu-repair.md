# CFB weekly statistics CPU repair

## Why the weekly route is sharded

Cloudflare Workers Free has a 10 ms CPU budget per request. The former weekly player-stat route fetched and parsed every ESPN game summary in one invocation; a production request exceeded the budget and the Hub returned incomplete weekly data.

The weekly client now makes one request per ESPN game/team pair. Each Worker invocation validates the selected 2026 regular-season week, game ID, team ID and event date, fetches one ESPN summary, and processes only that team's player rows. The browser aggregates those responses in batches of four concurrent team/game shards.

Legacy multi-game weekly requests are rejected before summary fan-out so an old caller cannot recreate the CPU spike.

## History and team data

The two team shards for a game share only that game's read-only Supabase history rows. A warm Worker isolate caches the indexed result by game ID, so the second team shard and retries do not repeat the RPC or rebuild the index. This avoids loading and indexing every game's history rows in a week inside a single 10 ms Worker invocation.

Team statistics use the same one-game request pattern. The browser merges per-game observations by game/team identity, retaining FBS membership exclusions and unverified-team information. The existing Week 7 team snapshot remains available.

## Refresh behaviour

- Historical weeks are loaded on selection and are not polled.
- Current Week refreshes only while scheduled or live games remain.
- Once all current-week games are complete, the scoreboard and team-stat refresh loops stop.
- Week 0 and Week 1 retain their date-based ESPN week mapping and separation.

## Release boundary

This repair is reviewed through a draft pull request and an isolated Cloudflare preview. It does not change production routes, traffic, secrets or deployment approval barriers. Production release remains owner-controlled.
