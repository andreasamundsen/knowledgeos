import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  apiTokenPath,
  issueApiToken,
  readApiToken,
} from "../server/api-token";

const roots: string[] = [];

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-os-token-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("API token", () => {
  it("writes a readable per-run token outside the documents directory", () => {
    const root = makeRoot();
    const token = issueApiToken(root);

    expect(readApiToken(root)).toBe(token);
    expect(token.length).toBeGreaterThan(30);
    expect(apiTokenPath(root)).toBe(path.join(root, ".runtime", "api-token"));
    expect(fs.existsSync(path.join(root, "documents"))).toBe(false);
  });

  it("rotates the token when the API starts again", () => {
    const root = makeRoot();
    const first = issueApiToken(root);
    const second = issueApiToken(root);

    expect(second).not.toBe(first);
    expect(readApiToken(root)).toBe(second);
  });

  it("returns null before an API has issued a token", () => {
    const root = makeRoot();
    expect(readApiToken(root)).toBeNull();
  });
});
