import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const RUNTIME_DIR = ".runtime";
const TOKEN_FILE = "api-token";

/** Runtime secrets belong beside the bundle, never inside documents/. */
export function apiTokenPath(bundleRoot: string): string {
  return path.join(bundleRoot, RUNTIME_DIR, TOKEN_FILE);
}

/**
 * Issue a fresh token for this API process. The file is replaced atomically so
 * a proxy or MCP adapter never reads a half-written credential.
 */
export function issueApiToken(bundleRoot: string): string {
  const token = crypto.randomBytes(32).toString("base64url");
  const target = apiTokenPath(bundleRoot);
  const directory = path.dirname(target);
  fs.mkdirSync(directory, { recursive: true });

  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, token, { encoding: "utf8", mode: 0o600 });
  try {
    fs.renameSync(temporary, target);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }

  // Windows ignores POSIX modes; chmod still narrows the ACL where supported.
  try {
    fs.chmodSync(target, 0o600);
  } catch {
    /* best effort */
  }

  return token;
}

/** Read the current token, or null when the API has not started yet. */
export function readApiToken(bundleRoot: string): string | null {
  try {
    const token = fs.readFileSync(apiTokenPath(bundleRoot), "utf8").trim();
    return token || null;
  } catch {
    return null;
  }
}
