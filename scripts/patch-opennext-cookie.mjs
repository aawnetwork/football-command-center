#!/usr/bin/env node
// Guarded compatibility patch for a known OpenNext cookie-converter bundle
// shape. It changes only the exact affected expression and fails closed if
// a related but unexpected converter expression appears.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const filename = resolve(process.cwd(), ".open-next/worker.js");
const source = readFileSync(filename, "utf8");
const broken = "cookieHeader ? import_cookie.default.parse(cookieHeader) : {}";
const fixed = "cookieHeader ? import_cookie.parse(cookieHeader) : {}";
const occurrences = source.split(broken).length - 1;

if (occurrences === 0 && source.includes(fixed)) {
  console.log("OpenNext cookie converter already corrected");
  process.exit(0);
}
if (occurrences === 0 && !source.includes("import_cookie.default.parse")) {
  console.log("No affected OpenNext cookie converter is present");
  process.exit(0);
}
if (occurrences !== 1) {
  throw new Error(
    `Unexpected OpenNext cookie converter: found ${occurrences} broken instances; refusing to preview`,
  );
}
writeFileSync(filename, source.replace(broken, fixed), "utf8");
const verified = readFileSync(filename, "utf8");
if (!verified.includes(fixed) || verified.includes(broken)) {
  throw new Error("OpenNext cookie converter correction failed verification");
}
console.log("Verified Cloudflare OpenNext cookie converter correction");
