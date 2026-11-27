import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  forgetLlmConfig,
  listModels,
  readLlmConfig,
  readLlmStatus,
  saveLlmConfig,
  setRuntimeLlmConfig,
} from "./model";
import { modelSettingsPath } from "./settings";

const servers: http.Server[] = [];
let configDir = "";
let previousConfigDir: string | undefined;
let previousKey: string | undefined;

async function startStub(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No stub address");
  return `http://127.0.0.1:${address.port}/v1`;
}

beforeEach(() => {
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-model-settings-"));
  previousConfigDir = process.env.KNOWLEDGE_CONFIG_DIR;
  previousKey = process.env.KNOWLEDGE_LLM_API_KEY;
  process.env.KNOWLEDGE_CONFIG_DIR = configDir;
  delete process.env.KNOWLEDGE_LLM_API_KEY;
});

afterEach(async () => {
  setRuntimeLlmConfig(null);
  forgetLlmConfig();
  fs.rmSync(configDir, { recursive: true, force: true });
  if (previousConfigDir === undefined) delete process.env.KNOWLEDGE_CONFIG_DIR;
  else process.env.KNOWLEDGE_CONFIG_DIR = previousConfigDir;
  if (previousKey === undefined) delete process.env.KNOWLEDGE_LLM_API_KEY;
  else process.env.KNOWLEDGE_LLM_API_KEY = previousKey;
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

describe("saved model settings", () => {
  it("persists a connection, reports it as saved, and never exposes the key", () => {
    saveLlmConfig({
      baseUrl: "https://api.example.com/v1/",
      model: "test-model",
      apiKey: "test-key",
    });

    expect(fs.existsSync(modelSettingsPath())).toBe(true);
    expect(readLlmConfig()).toEqual({
      baseUrl: "https://api.example.com/v1",
      model: "test-model",
      apiKey: "test-key",
    });
    expect(readLlmStatus()).toEqual({
      connected: true,
      baseUrl: "https://api.example.com/v1",
      model: "test-model",
      source: "saved",
    });
    expect(JSON.stringify(readLlmStatus())).not.toContain("test-key");
  });

  it("prefers the saved connection to the environment and can forget it", () => {
    process.env.KNOWLEDGE_LLM_API_KEY = "environment-key";
    saveLlmConfig({
      baseUrl: "https://api.example.com/v1",
      model: "saved-model",
      apiKey: "saved-key",
    });

    expect(readLlmConfig()?.model).toBe("saved-model");
    forgetLlmConfig();
    expect(readLlmStatus().source).toBe("environment");
  });
});

describe("listModels", () => {
  it("reads OpenAI-compatible model IDs and sends the saved key", async () => {
    const baseUrl = await startStub((request, response) => {
      expect(request.url).toBe("/v1/models");
      expect(request.headers.authorization).toBe("Bearer list-key");
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          data: [
            { id: "model-b" },
            { id: "model-a" },
            { id: "model-a" },
            { id: 42 },
          ],
        }),
      );
    });

    const result = await listModels({
      baseUrl,
      model: "test-model",
      apiKey: "list-key",
    });
    expect(result).toEqual({ ok: true, models: ["model-a", "model-b"] });
    expect(JSON.stringify(result)).not.toContain("list-key");
  });

  it("returns a manual-entry message when the provider rejects the list", async () => {
    const baseUrl = await startStub((_request, response) => {
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end('{"error":"invalid key"}');
    });

    const result = await listModels({
      baseUrl,
      model: "test-model",
      apiKey: "bad-key",
    });
    expect(result.ok).toBe(false);
    expect(result.models).toEqual([]);
    expect(result.message).toMatch(/401/);
  });
});
