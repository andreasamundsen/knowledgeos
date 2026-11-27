import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { resolveBundleRoot } from "../server/paths";
import { KnowledgeApiClient } from "./knowledge-client";
import {
  summarizeDocument,
  summarizeDocumentTree,
  summarizeDocuments,
  summarizeReviewQueue,
} from "./tools";

const APP_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const client = new KnowledgeApiClient({
  bundleRoot: resolveBundleRoot(APP_ROOT),
});

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

function result(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2),
      },
    ],
  };
}

function failure(error: unknown) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: error instanceof Error ? error.message : String(error),
      },
    ],
  };
}

async function guarded<T>(operation: () => Promise<T>) {
  try {
    return result(await operation());
  } catch (error) {
    return failure(error);
  }
}

const server = new McpServer({
  name: "knowledge-os",
  version: "0.1.0",
});

server.registerTool(
  "list_documents",
  {
    title: "List Knowledge OS documents",
    description:
      "List every Markdown document and extract in the library as a summary. Use this to discover stable document IDs; it never returns file-system paths or document bodies. Read-only.",
    annotations: READ_ONLY,
  },
  async () =>
    guarded(async () => {
      const documents = await client.listDocuments();
      return {
        count: documents.length,
        documents: summarizeDocuments(documents),
      };
    }),
);

server.registerTool(
  "get_document",
  {
    title: "Read a Knowledge OS document",
    description:
      "Read one document or extract by its stable ID, including its Markdown body and source metadata. IDs come from list_documents, search_library, or get_document_tree. Never pass a file path. Read-only.",
    inputSchema: {
      id: z
        .string()
        .min(1)
        .max(200)
        .describe("Stable document ID, such as doc_...; never a file path."),
    },
    annotations: READ_ONLY,
  },
  async ({ id }) =>
    guarded(async () => {
      const document = await client.getDocument(id);
      return { document };
    }),
);

server.registerTool(
  "search_library",
  {
    title: "Search the Knowledge OS library",
    description:
      "Lexically search titles, headings, and body text across the library. Returns short passages with stable document IDs, headings, and revisions, suitable for citations. Read-only.",
    inputSchema: {
      query: z
        .string()
        .min(1)
        .max(500)
        .describe("Words or a phrase to find in the library."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(20)
        .default(6)
        .describe("Maximum number of passages to return."),
    },
    annotations: READ_ONLY,
  },
  async ({ query, limit }) =>
    guarded(async () => {
      const hits = await client.searchLibrary(query, limit);
      return { query, count: hits.length, hits };
    }),
);

server.registerTool(
  "get_document_tree",
  {
    title: "Read the Knowledge OS document tree",
    description:
      "Return the source/extract hierarchy as a depth-first list. depth 0 is a top-level document; larger depths are extracts. Read-only.",
    annotations: READ_ONLY,
  },
  async () =>
    guarded(async () => {
      const documents = await client.listDocuments();
      return {
        documents: summarizeDocumentTree(documents),
      };
    }),
);

server.registerTool(
  "get_review_queue",
  {
    title: "Read today's Knowledge OS review queue",
    description:
      "Return the topics due today and their fixed schedule stages. This is read-only and does not open or advance any topic; opening a topic in the app is what advances its schedule.",
    annotations: READ_ONLY,
  },
  async () =>
    guarded(async () => {
      const queue = await client.getReviewQueue();
      return summarizeReviewQueue(queue);
    }),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void server.close().finally(() => process.exit(0));
  });
}

await server.connect(new StdioServerTransport());
console.error("Knowledge OS MCP server ready (read-only, stdio).");
