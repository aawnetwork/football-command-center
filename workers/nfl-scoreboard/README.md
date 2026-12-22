# NFL scoreboard Worker

The preview and production configurations are deliberately separate.

- `wrangler.jsonc` deploys only the isolated `nfl-scoreboard-cpu-fix-preview` Worker on its `workers.dev` hostname. It has no production routes.
- `wrangler.production.jsonc` defines the eventual path-specific routes for the Hub and Desk hostnames. It is not used by the preview build and has not been deployed.

Cloudflare route precedence allows these exact path routes to take precedence over the existing hostname-level Worker custom domains. The production route configuration must only be deployed after the owner approves the production cutover.

The endpoint caches the completed scoreboard JSON response for 30 seconds. The cache key includes the full request URL, including the requested week/season. A cache miss fetches and normalizes the ESPN feed; a cache hit returns the stored JSON without repeating that work.
