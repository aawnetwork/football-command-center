# CFB weekly statistics recovery and CPU-safe data path

## Objective

Restore the complete 2026 FBS regular-season weekly record (Weeks 0–14) without moving large JSON parsing, normalization, or aggregation work into the Cloudflare Worker request path.

The Hub is hosted on Cloudflare Workers Free, whose per-request CPU budget is 10 ms. The earlier per-game ESPN summary approach multiplied upstream requests and encountered intermittent ESPN 403 responses. The repair therefore uses the existing CollegeFootballData (CFBD) API integration for the historical regular-season slate and streams its raw responses through the Worker.

## Regular-season data path: Weeks 0–14

All three endpoints use the existing server-side `CFBD_API_KEY`. The key is never returned to the browser.

| Hub endpoint | CFBD upstream | Purpose |
| --- | --- | --- |
| `/api/cfb/weekly-scoreboard?week=N` | `GET /games?year=2026&week=N&seasonType=regular&classification=fbs` | Schedule, game IDs, team IDs, scores and completion state |
| `/api/cfb/weekly-players?week=N` | `GET /games/players?year=2026&week=N&seasonType=regular&classification=fbs` | Player boxscores and defensive player totals |
| `/api/cfb/weekly-teams?week=N` | `GET /games/teams?year=2026&week=N&seasonType=regular&classification=fbs` | Exact team boxscore totals, including total yards, net passing yards, rushing yards and turnovers |
| `/api/cfb/weekly-history?gameIds=...` | Existing read-only AAW history lookup | One batched lookup for previous-high facts across the selected slate |

The three CFBD data endpoints stream their upstream response bodies. The Worker does not parse the weekly schedule or boxscore JSON. The browser performs normalization and aggregation.

The client maps CFBD team IDs to the existing 2026 AAW team-display metadata and creates the existing game/stat projection shape. This keeps the current Hub components and downstream data contracts in place.

Team offense uses the CFBD team boxscore values directly; it is not inferred by adding player passing and rushing totals. Defensive player and team aggregates continue to be projected from the player boxscore feed. Previous-high facts are loaded once for the weekly game-ID set rather than once per game.

CFBD's opening regular-season feed is requested as Week 1 for both AAW Week 0 and AAW Week 1. The client preserves AAW's existing boundary by splitting that feed at 2026-09-01 UTC using each game's kickoff date; player and team boxscores are then matched to the filtered schedule by game ID.

## Other scoreboard paths

- The default/current scoreboard request remains on the existing ESPN scoreboard path.
- Explicit postseason weeks 15–16 remain on ESPN.
- The retained Week 7 team snapshot remains a static asset and is not regenerated or overwritten by this repair.

## CPU and caching behaviour

- The Worker streams the CFBD JSON response without parsing or normalizing it.
- Weekly responses advertise a short browser cache and a five-minute shared-cache lifetime.
- The client fetches the weekly player and team boxscore feeds in parallel.
- The history endpoint accepts up to 200 numeric game IDs and batches the existing read-only lookup.
- No Worker CPU-limit override, paid plan, new service, or additional credential is introduced.

## Validation

The unit suite covers:

- CFBD schedule normalization and team identity.
- Week 0 / Week 1 separation.
- Player-stat conversion, defensive aggregates, and season-high flags.
- Exact CFBD team boxscore projection.
- Streaming and authentication behaviour for all three CFBD routes.
- Batched history lookup and the retained Week 7 snapshot.

The preview smoke test checks every regular-season week from 0 through 14. For each week it verifies that the schedule, player boxscores, and team boxscores are present; that game IDs match the schedule; that completed games have both player and team data; and that the team boxscores contain the required offensive and turnover categories. It also checks the retained Week 7 snapshot.

## Release boundary

This change is prepared in the draft pull request and preview environment only. It does not merge the pull request, deploy production routes, alter production traffic, or bypass the owner approval barrier. Production remains on its existing version until the owner explicitly approves a release.
