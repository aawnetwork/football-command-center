# CFB weekly statistics CPU repair

## Root cause

Cloudflare Workers Free has a 10 ms CPU budget per request. The previous CFB weekly implementation parsed ESPN scoreboard and game-summary JSON and transformed large player/team box scores inside the Next.js Worker. Production requests could exceed the budget, leaving the Hub without the selected weekly data.

## Data path

- `/api/cfb/weekly-scoreboard` streams the raw ESPN scoreboard response. The browser parses it and applies the existing CFB game-context validation, week-zero/week-one date split, team identities, logos, records, live status and possession mapping.
- `/api/cfb/weekly-summary` streams one raw ESPN game summary per game. The browser validates the season, week, event identity, kickoff date and both participating teams, then extracts player and team statistics.
- `/api/cfb/weekly-history` returns only the read-only history facts for one game. The server retains the Supabase read key and caches the bounded result; the browser applies the existing season-high eligibility rules.
- Player and team statistics are aggregated in the browser. The Worker no longer parses the large ESPN JSON documents or loops through their player arrays.
- The browser limits weekly work to four concurrent game summaries. Each game is fetched once for both teams, rather than once per team.
- Week 7 continues to use its retained team snapshot unchanged.
- Legacy `/api/player-stats` behavior remains available for existing callers; the CFB weekly archive no longer depends on its CPU-heavy ESPN parsing path.

## Release validation

The Wrangler configuration explicitly sets `limits.cpu_ms: 10` so the isolated preview uses the production CPU ceiling. The preview smoke test checks each regular-season week from 2 through 14, including the streamed scoreboard, one ESPN game summary, and the per-game history response.

Production routes, traffic, secrets, data and owner approval barriers remain unchanged. Production release remains owner-controlled.
