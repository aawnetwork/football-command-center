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

const previewOutput = await run("npx", ["wrangler", "preview"]);
const uniqueUrl = previewOutput.match(/Unique Deployment URL:\s*(https:\/\/\S+)/)?.[1];
if (!uniqueUrl) {
  throw new Error("Wrangler preview did not report a unique deployment URL; smoke test was not run.");
}

console.log("Running CFB weekly smoke tests against the unique preview deployment: " + uniqueUrl);
await run(process.execPath, ["scripts/smoke-test-cfb-weekly-preview.mjs"], {
  ...process.env,
  AAW_CFB_PREVIEW_URL: uniqueUrl,
});
