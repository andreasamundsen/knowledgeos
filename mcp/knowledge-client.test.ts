import { afterEach, describe, expect, it, vi } from "vitest";
import type { Doc } from "../src/data";
import {
  KnowledgeApiClient,
  KnowledgeApiError,
} from "./knowledge-client";

const originalToken = process.env.KNOWLEDGE_API_TOKEN;

afterEach(() => {
  if (originalToken === undefined) delete process.env.KNOWLEDGE_API_TOKEN;
  else process.env.KNOWLEDGE_API_TOKEN = originalToken;
});

function testDoc(): Doc {
  return {
    id: "doc_test",
    title: "A test document",
    kind: "Note",
    content: "A body.",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-02T00:00:00.000Z",
    revision: "revision-1",
    fileName: "a-test-document.md",
  };
}

describe("KnowledgeApiClient", () => {
  it("lists documents with the bearer token and no write method", async () => {
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ input, init });
      return new Response(JSON.stringify({ documents: [testDoc()] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const client = new KnowledgeApiClient({
      token: "test-token",
      fetchImpl,
    });
    const documents = await client.listDocuments();

    expect(documents).toHaveLength(1);
    expect(calls[0]?.input.toString()).toBe("http://127.0.0.1:4317/api/documents");
    expect(calls[0]?.init?.method).toBe("GET");
    expect(calls[0]?.init?.headers).toMatchObject({
      authorization: "Bearer test-token",
    });

    const methods = Object.getOwnPropertyNames(KnowledgeApiClient.prototype);
    expect(methods.some((name) => /create|update|delete|write|remove|open|extract/i.test(name))).toBe(
      false,
    );
  });

  it("reads one document by encoded ID", async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      expect(input.toString()).toBe(
        "http://127.0.0.1:4317/api/documents/doc_test%2Fwith-slash",
      );
      return new Response(JSON.stringify({ document: testDoc() }), {
        status: 200,
      });
    }) as typeof fetch;

    const client = new KnowledgeApiClient({
      token: "test-token",
      fetchImpl,
    });
    const document = await client.getDocument("doc_test/with-slash");
    expect(document.id).toBe("doc_test");
  });

  it("searches through the read-only search route", async () => {
    let seen = "";
    const fetchImpl = (async (input: RequestInfo | URL) => {
      seen = input.toString();
      return new Response(JSON.stringify({ query: "induction", hits: [] }), {
        status: 200,
      });
    }) as typeof fetch;

    const client = new KnowledgeApiClient({
      token: "test-token",
      fetchImpl,
    });
    await client.searchLibrary("induction & the problem", 8);

    const url = new URL(seen);
    expect(url.pathname).toBe("/api/search");
    expect(url.searchParams.get("q")).toBe("induction & the problem");
    expect(url.searchParams.get("limit")).toBe("8");
  });

  it("surfaces API errors without inventing a result", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({ error: "unauthorized", message: "Token required." }),
        { status: 401 },
      )) as typeof fetch;

    const client = new KnowledgeApiClient({
      token: "bad-token",
      fetchImpl,
    });

    await expect(client.listDocuments()).rejects.toMatchObject({
      name: "KnowledgeApiError",
      status: 401,
      message: "Token required.",
    } satisfies Partial<KnowledgeApiError>);
  });

  it("refuses to call the API without a token", async () => {
    delete process.env.KNOWLEDGE_API_TOKEN;
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const client = new KnowledgeApiClient({ token: "", fetchImpl });

    await expect(client.listDocuments()).rejects.toThrow(/No Knowledge OS API token/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
