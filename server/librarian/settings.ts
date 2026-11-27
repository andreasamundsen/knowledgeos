import fs from "node:fs";
import path from "node:path";
import { resolveConfigDir } from "../paths";

const FILE_NAME = "model-settings.json";

export interface StoredModelSettings {
  version: 1;
  baseUrl: string;
  model: string;
  apiKey: string;
  updatedAt: string;
}

export function modelSettingsPath(): string {
  return path.join(resolveConfigDir(), FILE_NAME);
}

/**
 * Read the saved model configuration. The caller validates the URL and key;
 * this module only owns the app-private file. A malformed file is ignored so a
 * bad edit cannot prevent the app from starting.
 */
export function readStoredModelSettings(): StoredModelSettings | null {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(modelSettingsPath(), "utf8"),
    ) as Record<string, unknown>;
    const baseUrl = typeof parsed.baseUrl === "string" ? parsed.baseUrl : "";
    const model = typeof parsed.model === "string" ? parsed.model : "";
    const apiKey = typeof parsed.apiKey === "string" ? parsed.apiKey : "";
    if (!baseUrl || !model) return null;
    return {
      version: 1,
      baseUrl,
      model,
      apiKey,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return null;
  }
}

export function writeStoredModelSettings(
  config: Pick<StoredModelSettings, "baseUrl" | "model" | "apiKey">,
): void {
  const file = modelSettingsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload: StoredModelSettings = {
    version: 1,
    baseUrl: config.baseUrl,
    model: config.model,
    apiKey: config.apiKey,
    updatedAt: new Date().toISOString(),
  };
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(payload, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Windows uses the user's profile ACL; chmod is a best-effort POSIX guard.
  }
}

export function clearStoredModelSettings(): void {
  try {
    fs.rmSync(modelSettingsPath(), { force: true });
  } catch {
    // An absent or locked file is not a reason to fail a disconnect.
  }
}
