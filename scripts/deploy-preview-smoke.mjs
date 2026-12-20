#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

function runPreview() {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler@4.176.0", "preview"], {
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
        reject(new Error(`Wrangler preview exited with code ${code}`));
        return;
      }
      const matches = [...output.matchAll(/Preview URL:\s*(https:\/\/[^\s]+)/g)];
      const previewUrl = matches.at(-1)?.[1];
      if (!previewUrl) {
        reject(new Error("Wrangler did not report a Preview URL"));
        return;
      }
      resolve(previewUrl.replace(/[),]+$/, ""));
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

const previewUrl = await runPreview();
const endpoint = new URL("/api/nfl/scoreboard", previewUrl);
endpoint.searchParams.set("week", "15");
// A unique key prevents a prior deployment's preview cache from satisfying
// this smoke test before the current build has populated its own cache.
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

console.log("PASS: isolated Cloudflare Preview served NFL scoreboard JSON; first request MISS, second request HIT; 30-second cache TTL verified.");
