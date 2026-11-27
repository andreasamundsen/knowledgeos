const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const BUNDLE_ROOT = process.env.KNOWLEDGE_BUNDLE
  ? path.resolve(process.env.KNOWLEDGE_BUNDLE)
  : path.join(ROOT, "knowledge");
const TOKEN_PATH = path.join(BUNDLE_ROOT, ".runtime", "api-token");
const ELECTRON = require("electron");
const START_DEADLINE = Date.now() + 90_000;

function readToken() {
  try {
    return fs.readFileSync(TOKEN_PATH, "utf8").trim();
  } catch {
    return "";
  }
}

async function waitFor(url, headers) {
  while (Date.now() < START_DEADLINE) {
    try {
      const response = await fetch(url, {
        headers: typeof headers === "function" ? headers() : headers,
        signal: AbortSignal.timeout(1_500),
      });
      if (response.ok) return;
    } catch {
      // The dev server may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  await Promise.all([
    waitFor("http://127.0.0.1:5173/"),
    waitFor("http://127.0.0.1:4317/api/health", () => {
      const token = readToken();
      return token ? { authorization: `Bearer ${token}` } : {};
    }),
  ]);

  console.log("Web and API are ready; opening the Electron shell.");
  const child = spawn(ELECTRON, ["."], {
    cwd: ROOT,
    env: process.env,
    stdio: "inherit",
  });

  child.on("error", (error) => {
    console.error(`Could not start Electron: ${error.message}`);
    process.exit(1);
  });
  child.on("exit", (code) => process.exit(code ?? 0));

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => child.kill(signal));
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
