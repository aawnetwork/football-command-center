#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

function runWrangler(args, label) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler@4.176.0", ...args], {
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
        reject(new Error(`${label} exited with code ${code}`));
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
  throw lastError ?? new Error("Preview did not become reachable");
}

// Keep the full Next.js/Cloudflare adapter preview build exercised.
await runWrangler(["preview"], "Next.js Worker preview");

// Deploy a separate, minimal Worker with no production route or custom domain.
// This tests the endpoint under the account's normal Workers Free CPU budget,
// without loading the full Next.js runtime for each request.
const standaloneOutput = await runWrangler(
  ["deploy", "--config", "workers/nfl-scoreboard/wrangler.jsonc"],
  "Standalone NFL scoreboard preview deployment",
);
const workerUrls = [...standaloneOutput.matchAll(
  /https:\/\/nfl-scoreboard-cpu-fix-preview[^\s]+\.workers\.dev/g,
)].map((match) => match[0].replace(/[),]+$/, ""));
const workerUrl = workerUrls.at(-1);
if (!workerUrl) {
  throw new Error("Wrangler did not report the standalone NFL scoreboard workers.dev URL");
}

const endpoint = new URL("/api/nfl/scoreboard", workerUrl);
endpoint.searchParams.set("week", "15");
endpoint.searchParams.set("_edge_cache_probe", randomUUID());

const first = await requestWithRetry(endpoint);
if (!first.ok) {
  throw new Error(`NFL scoreboard preview returned HTTP ${first.status}`);
}
if (first.headers.get("X-AAW-Scoreboard-Cache") !== "MISS") {
  throw new Error("First NFL scoreboard request was not a cache MISS");
}
if (first.headers.get("Cache-Control") !== "public, max-age=30") {
  throw new Error("NFL scoreboard response did not advertise the 30-second edge TTL");
}
const firstBody = await first.json();
if (!Array.isArray(firstBody.games)) {
  throw new Error("NFL scoreboard preview returned an invalid JSON shape");
}

const second = await requestWithRetry(endpoint);
if (!second.ok) {
  throw new Error(`Second NFL scoreboard preview request returned HTTP ${second.status}`);
}
if (second.headers.get("X-AAW-Scoreboard-Cache") !== "HIT") {
  throw new Error("Second NFL scoreboard request did not hit the Cloudflare edge cache");
}
const secondBody = await second.json();
if (JSON.stringify(secondBody) !== JSON.stringify(firstBody)) {
  throw new Error("Cached NFL scoreboard response differs from the first response");
}

console.log("PASS: standalone NFL scoreboard Worker served valid JSON; first request MISS, second request HIT; 30-second cache TTL verified.");
