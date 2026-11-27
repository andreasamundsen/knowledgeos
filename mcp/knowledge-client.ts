import type { Doc } from "../src/data";
import type { ReviewQueue } from "../src/review";
import { readApiToken } from "../server/api-token";

export interface SearchHit {
  docId: string;
  title: string;
  fileName: string;
  heading: string;
  text: string;
  revision: string;
  score: number;
}

export interface KnowledgeApiClientOptions {
  baseUrl?: string;
  bundleRoot?: string;
  token?: string;
  fetchImpl?: typeof fetch;
}

export class KnowledgeApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "KnowledgeApiError";
    this.status = status;
  }
}

function trimBaseUrl(baseUrl: string): string {
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("KNOWLEDGE_API_URL must use http:// or https://.");
  }
  return parsed.toString().replace(/\/+$/, "");
}

/**
 * Read-only adapter over the local Knowledge OS API. Keeping this as an HTTP
 * client means the MCP process never opens the Markdown bundle as a second
 * writer and always sees the same revision/index state as the app.
 */
export class KnowledgeApiClient {
  private readonly baseUrl: string;
  private readonly bundleRoot: string | undefined;
  private readonly explicitToken: string | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: KnowledgeApiClientOptions = {}) {
    this.baseUrl = trimBaseUrl(
      options.baseUrl ?? process.env.KNOWLEDGE_API_URL ?? "http://127.0.0.1:4317",
    );
    this.bundleRoot = options.bundleRoot;
    this.explicitToken = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private token(): string {
    const fromEnvironment = process.env.KNOWLEDGE_API_TOKEN?.trim();
    return (
      this.explicitToken?.trim() ||
      fromEnvironment ||
      (this.bundleRoot ? readApiToken(this.bundleRoot) : null) ||
      ""
    );
  }

  private async get<T>(
    pathname: string,
    query?: Record<string, string | number | undefined>,
  ): Promise<T> {
    const token = this.token();
    if (!token) {
      throw new Error(
        "No Knowledge OS API token found. Start the API first, or set KNOWLEDGE_API_TOKEN.",
      );
    }

    const url = new URL(`${this.baseUrl}${pathname}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new Error(
        `Could not reach the Knowledge OS API at ${this.baseUrl}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    const text = await response.text();
    let payload: unknown = {};
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      payload = {};
    }

    if (!response.ok) {
      const message =
        payload &&
        typeof payload === "object" &&
        "message" in payload &&
        typeof payload.message === "string"
          ? payload.message
          : `Knowledge OS API returned ${response.status}.`;
      throw new KnowledgeApiError(response.status, message);
    }

    return payload as T;
  }

  async listDocuments(): Promise<Doc[]> {
    const payload = await this.get<{ documents: Doc[] }>("/api/documents");
    return payload.documents;
  }

  async getDocument(id: string): Promise<Doc> {
    const payload = await this.get<{ document: Doc }>(
      `/api/documents/${encodeURIComponent(id)}`,
    );
    return payload.document;
  }

  async searchLibrary(query: string, limit = 6): Promise<SearchHit[]> {
    const payload = await this.get<{ query: string; hits: SearchHit[] }>(
      "/api/search",
      { q: query, limit },
    );
    return payload.hits;
  }

  async getReviewQueue(): Promise<ReviewQueue> {
    return this.get<ReviewQueue>("/api/review/queue");
  }
}
