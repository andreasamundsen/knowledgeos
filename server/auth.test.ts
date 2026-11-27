import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALLOWED_ORIGINS,
  authorizeRequest,
} from "../server/auth";

const token = crypto.randomBytes(24).toString("base64url");

describe("authorizeRequest", () => {
  it("accepts a bearer token from an allowed browser origin", () => {
    expect(
      authorizeRequest({
        token,
        authorization: `Bearer ${token}`,
        origin: "http://127.0.0.1:5173",
      }),
    ).toEqual({ ok: true });
  });

  it("accepts localhost as a dev origin", () => {
    expect(
      authorizeRequest({
        token,
        authorization: `Bearer ${token}`,
        origin: "http://localhost:5173",
      }),
    ).toEqual({ ok: true });
  });

  it("accepts a native client with no Origin header", () => {
    expect(
      authorizeRequest({
        token,
        authorization: `Bearer ${token}`,
        origin: null,
      }),
    ).toEqual({ ok: true });
  });

  it("accepts the fallback header used by local adapters", () => {
    expect(
      authorizeRequest({
        token,
        headerToken: token,
        origin: null,
      }),
    ).toEqual({ ok: true });
  });

  it("rejects a missing or incorrect token", () => {
    const missing = authorizeRequest({ token, origin: null });
    const wrong = authorizeRequest({
      token,
      authorization: "Bearer not-the-token",
      origin: null,
    });

    expect(missing.ok).toBe(false);
    expect(missing.ok ? null : missing.status).toBe(401);
    expect(wrong.ok).toBe(false);
    expect(wrong.ok ? null : wrong.status).toBe(401);
  });

  it("rejects a valid token from an unknown browser origin", () => {
    const decision = authorizeRequest({
      token,
      authorization: `Bearer ${token}`,
      origin: "https://example.com",
    });

    expect(decision.ok).toBe(false);
    expect(decision.ok ? null : decision.status).toBe(403);
    expect(decision.ok ? null : decision.error).toBe("forbidden_origin");
  });

  it("does not accept a different origin even with the fallback header", () => {
    const decision = authorizeRequest({
      token,
      headerToken: token,
      origin: "http://127.0.0.1:9999",
    });

    expect(decision.ok).toBe(false);
    expect(decision.ok ? null : decision.status).toBe(403);
  });

  it("keeps the documented dev origins minimal", () => {
    expect(DEFAULT_ALLOWED_ORIGINS).toContain("http://127.0.0.1:5173");
    expect(DEFAULT_ALLOWED_ORIGINS).toContain("http://localhost:5173");
    expect(DEFAULT_ALLOWED_ORIGINS).not.toContain("https://example.com");
  });
});
