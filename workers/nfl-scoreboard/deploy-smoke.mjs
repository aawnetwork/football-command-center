// Cloudflare Build smoke test for the isolated NFL scoreboard Worker.
#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

function deploy() {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler@4.176.0", "deploy", "--config", "wrangler.jsonc"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      const value = chunk.toString();
      output += value;
      process.stdout.write(value);
    });
    child.stderr.on("data", (chunk) => {
      const value = chunk.toString();
      output += value;
      process.stderr.write(value);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Wrangler deploy exited with code ${code}`));
        return;
      }
      resolve(output);
    });
  });
}

async function requestWithRetry(url) {
  let lastError;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      return await fetch(url, { cache: "no-store" });
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw lastError ?? new Error("NFL scoreboard preview did not become reachable");
}

const output = await deploy();
const workerUrls = [...output.matchAll(
  /https:\/\/nfl-scoreboard-cpu-fix-preview[^\s]+\.workers\.dev/g,
)].map((match) => match[0].replace(/[),]+$/, ""));
const workerUrl = workerUrls.at(-1);
if (!workerUrl) throw new Error("Wrangler did not report the standalone Worker URL");

const endpoint = new URL("/api/nfl/scoreboard", workerUrl);
endpoint.searchParams.set("week", "15");
endpoint.searchParams.set("_edge_cache_probe", randomUUID());

const first = await requestWithRetry(endpoint);
if (!first.ok) throw new Error(`First scoreboard request returned HTTP ${first.status}`);
if (first.headers.get("X-AAW-Scoreboard-Cache") !== "MISS") {
  throw new Error("First scoreboard request was not a cache MISS");
}
if (first.headers.get("Cache-Control") !== "public, max-age=30") {
  throw new Error("Scoreboard response did not advertise the 30-second edge TTL");
}
const firstBody = await first.json();
if (!Array.isArray(firstBody.games)) throw new Error("Scoreboard response shape is invalid");

const second = await requestWithRetry(endpoint);
if (!second.ok) throw new Error(`Second scoreboard request returned HTTP ${second.status}`);
if (second.headers.get("X-AAW-Scoreboard-Cache") !== "HIT") {
  throw new Error("Second scoreboard request did not hit the Cloudflare edge cache");
}
const secondBody = await second.json();
if (JSON.stringify(secondBody) !== JSON.stringify(firstBody)) {
  throw new Error("Cached scoreboard response differs from the original response");
}

console.log("PASS: standalone NFL scoreboard Worker served JSON; first request MISS, second request HIT; 30-second TTL verified.");
