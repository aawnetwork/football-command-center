#!/usr/bin/env node
import { spawn } from "node:child_process";

const child = spawn("npx", ["wrangler@4.176.0", "preview"], {
  stdio: "inherit",
});
const code = await new Promise((resolve, reject) => {
  child.on("error", reject);
  child.on("close", resolve);
});
if (code !== 0) {
  throw new Error(`Next.js Cloudflare preview exited with code ${code}`);
}
