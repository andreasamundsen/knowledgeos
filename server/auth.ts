import crypto from "node:crypto";
import type { RequestHandler } from "express";

/** Browser dev origins. Native processes (MCP) send no Origin header. */
export const DEFAULT_ALLOWED_ORIGINS = [
  "http://127.0.0.1:5173",
  "http://localhost:5173",
] as const;

export interface AuthorizationInput {
  token: string;
  authorization?: string | null;
  headerToken?: string | null;
  origin?: string | null;
  allowedOrigins?: readonly string[];
}

export type AuthorizationResult =
  | { ok: true }
  | {
      ok: false;
      status: 401 | 403;
      error: "unauthorized" | "forbidden_origin";
      message: string;
    };

function bearerToken(authorization: string | null | undefined): string {
  if (!authorization) return "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  return match ? match[1].trim() : "";
}

function tokenMatches(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const expectedBytes = Buffer.from(expected, "utf8");
  const providedBytes = Buffer.from(provided, "utf8");
  return (
    expectedBytes.length === providedBytes.length &&
    crypto.timingSafeEqual(expectedBytes, providedBytes)
  );
}

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

/**
 * A request is authorized when it carries the per-run token and, if it is a
 * browser request, its Origin is explicitly allowed. Requests without Origin
 * are local native clients such as the MCP adapter.
 */
export function authorizeRequest(input: AuthorizationInput): AuthorizationResult {
  const allowed = new Set(
    (input.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS).map(normalizeOrigin),
  );
  const origin = input.origin?.trim();

  if (origin && !allowed.has(normalizeOrigin(origin))) {
    return {
      ok: false,
      status: 403,
      error: "forbidden_origin",
      message: "This origin is not allowed to access the local API.",
    };
  }

  const provided =
    bearerToken(input.authorization) || (input.headerToken ?? "").trim();
  if (!tokenMatches(input.token, provided)) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "A valid Knowledge OS API token is required.",
    };
  }

  return { ok: true };
}

export function requireApiToken(
  token: string,
  allowedOrigins: readonly string[] = DEFAULT_ALLOWED_ORIGINS,
): RequestHandler {
  return (request, response, next) => {
    const result = authorizeRequest({
      token,
      authorization: request.get("authorization"),
      headerToken: request.get("x-knowledge-token"),
      origin: request.get("origin"),
      allowedOrigins,
    });

    if (result.ok) {
      next();
      return;
    }

    response.status(result.status).json({
      error: result.error,
      message: result.message,
    });
  };
}
