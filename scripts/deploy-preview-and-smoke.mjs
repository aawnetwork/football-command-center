import { spawn } from "node:child_process";

function run(command, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ["inherit", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", chunk => {
      const value = chunk.toString();
      output += value;
      process.stdout.write(value);
    });
    child.stderr.on("data", chunk => {
      const value = chunk.toString();
      output += value;
      process.stderr.write(value);
    });
    child.on("error", reject);
    child.on("close", code => {
      if (code === 0) resolve(output);
      else reject(new Error(command + " exited with status " + code));
    });
  });
}

// Workers Builds already deploys this branch to its isolated preview Worker.
// Test that Worker directly so its preview-only runtime secrets are available.
// Creating a second Wrangler preview here produced a different deployment that
// did not inherit the branch preview's runtime secrets.
const configuredUrl = process.env.AAW_CFB_PREVIEW_URL?.replace(/\/$/, "");
let previewUrl = configuredUrl;

if (!previewUrl) {
  const previewOutput = await run("npx", ["wrangler", "preview"]);
  previewUrl = previewOutput.match(/Unique Deployment URL:\s*(https:\/\/\S+)/)?.[1];
  if (!previewUrl) {
    throw new Error("Wrangler preview did not report a unique deployment URL; smoke test was not run.");
  }
}

console.log("Running CFB weekly smoke tests against the branch preview deployment: " + previewUrl);
await run(process.execPath, ["scripts/smoke-test-cfb-weekly-preview.mjs"], {
  ...process.env,
  AAW_CFB_PREVIEW_URL: previewUrl,
});
