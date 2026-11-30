import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { StoredDoc } from "../store";
import { LibraryIndex } from "../librarian/retrieval";
import {
  AGENT_READ_TOOLS,
  AGENT_TOOLS,
  AGENT_WRITE_TOOLS,
  CitationRegistry,
  executeAgentTool,
} from "./tools";
import { buildAgentMessages, runDocumentAgent } from "./run";

const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

async function startStub(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No stub address");
  return `http://127.0.0.1:${address.port}/v1`;
}

function doc(overrides: Partial<StoredDoc> = {}): StoredDoc {
  return {
    id: "doc_spaced_repetition",
    title: "Spaced repetition",
    kind: "Note",
    content:
      "Spaced repetition schedules reviews at increasing intervals so memory survives.",
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-02T10:00:00.000Z",
    revision: "rev-1",
    fileName: "spaced-repetition.md",
    frontmatter: {},
    ...overrides,
  };
}

function context(docs = [doc()]) {
  return {
    docs,
    index: new LibraryIndex(docs),
    citations: new CitationRegistry(),
  };
}

describe("document tools", () => {
  it("exposes read and targeted write tools, with no delete tool", () => {
    expect(AGENT_READ_TOOLS.map((tool) => tool.function.name)).toEqual([
      "list_documents",
      "get_document_tree",
      "search_library",
      "read_document",
      "get_review_queue",
      "read_skill",
    ]);
    expect(AGENT_WRITE_TOOLS.map((tool) => tool.function.name)).toEqual([
      "create_document",
      "append_to_document",
      "replace_in_document",
      "extract_topic",
      "create_cards",
    ]);
    expect(AGENT_TOOLS).toHaveLength(11);
    const read = AGENT_READ_TOOLS.find((tool) => tool.function.name === "read_document");
    expect(read?.function.parameters).toHaveProperty("properties.id");
    const skill = AGENT_READ_TOOLS.find((tool) => tool.function.name === "read_skill");
    expect(skill?.function.parameters).toHaveProperty("properties.id");
    const cardTool = AGENT_WRITE_TOOLS.find((tool) => tool.function.name === "create_cards");
    const cardParameters = cardTool?.function.parameters as
      | { properties?: { cards?: { maxItems?: number } } }
      | undefined;
    expect(cardParameters?.properties?.cards?.maxItems).toBeUndefined();
    expect(cardTool?.function.description).toContain("no fixed target");
    expect(JSON.stringify(AGENT_TOOLS)).not.toMatch(/delete_document|file_path|write_file/);
  });

  it("searches documents and assigns citation numbers", async () => {
    const ctx = context();
    const result = await executeAgentTool(
      "search_library",
      { query: "spaced repetition" },
      ctx,
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain("citationIndex");
    expect(ctx.citations.list()[0]).toMatchObject({
      index: 1,
      docId: "doc_spaced_repetition",
      title: "Spaced repetition",
    });
  });

  it("reads a document by stable ID and rejects paths", async () => {
    const ctx = context();
    const found = await executeAgentTool(
      "read_document",
      { id: "doc_spaced_repetition" },
      ctx,
    );
    expect(found.ok).toBe(true);
    expect(found.content).toContain("Spaced repetition schedules reviews");

    const rejected = await executeAgentTool(
      "read_document",
      { id: "../../outside.md" },
      ctx,
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.content).toContain("not_found");
    expect(rejected.content).not.toContain("outside.md contents");
  });

  it("lists navigation parents instead of the legacy source link", async () => {
    const parent = doc({ id: "doc_parent", title: "Parent article", kind: "Note" });
    const extract = doc({
      id: "doc_extract",
      title: "Extract",
      kind: "Topic",
      parentId: parent.id,
    });
    const result = await executeAgentTool("list_documents", {}, context([parent, extract]));
    expect(result.ok).toBe(true);
    const payload = JSON.parse(result.content) as {
      documents: Array<Record<string, unknown>>;
    };
    const listed = payload.documents.find((item) => item.id === "doc_extract");
    expect(listed).toMatchObject({
      parentId: "doc_parent",
      parentLabel: "Parent article",
    });
    expect(listed).not.toHaveProperty("sourceId");
  });

  it("reads the due-topic queue without advancing it", async () => {
    const topic = doc();
    const reviewQueue = {
      today: "2026-11-27",
      items: [{ document: topic, due: "2026-11-27", stage: 0, lastReviewedAt: null }],
      dueCount: 1,
      nextDue: null,
      intervals: [1, 3, 7],
      scheduleVersion: "topic-v1",
    };
    const ctx = { ...context(), reviewQueue };

    const result = await executeAgentTool("get_review_queue", {}, ctx);
    expect(result.ok).toBe(true);
    expect(result.summary).toBe("1 due topic");
    expect(result.content).toContain("read-only");
    expect(reviewQueue.items[0].stage).toBe(0);
  });

  it("loads project skills by ID and marks them as non-evidence", async () => {
    const skill = {
      id: "card-writing",
      name: "Card writing",
      description: "Make atomic cards.",
      content: "One idea per card. Quote the source exactly.",
      revision: "skill-rev-1",
      updatedAt: "2026-11-27T10:00:00.000Z",
    };
    const ctx = {
      ...context(),
      projectSkills: [skill],
      readSkill: async (id: string) => (id === skill.id ? skill : null),
    };

    const result = await executeAgentTool("read_skill", { id: "card-writing" }, ctx);
    expect(result.ok).toBe(true);
    expect(result.content).toContain("One idea per card");
    expect(result.content).toContain("not library evidence");

    const missing = await executeAgentTool("read_skill", { id: "missing" }, ctx);
    expect(missing.ok).toBe(false);
    expect(missing.content).toContain("card-writing: Card writing");
  });
});

describe("agent prompt", () => {
  it("describes document writes and the active document", () => {
    const messages = buildAgentMessages(
      "Summarize this document",
      [{ role: "user", text: "Earlier question" }],
      doc(),
    );

    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("document agent");
    expect(messages[0].content).toContain("create_document");
    expect(messages[0].content).toContain("replace_in_document");
    expect(messages[0].content).toContain("extract_topic");
    expect(messages[0].content).toContain("create_cards");
    expect(messages[0].content).toContain("read_skill");
    expect(messages[0].content).toContain("doc_spaced_repetition");
    expect(messages[0].content).toContain("read its parent before making context-dependent claims or cards");
    expect(messages.some((message) => message.role === "user")).toBe(true);
  });

  it("injects memory and the skill index without dumping skill bodies", () => {
    const messages = buildAgentMessages("Use the card procedure", [], undefined, {
      memory: "Prefer British spelling.",
      skills: [
        {
          id: "card-writing",
          name: "Card writing",
          description: "Make atomic cards.",
          revision: "skill-rev-1",
          updatedAt: "2026-11-27T10:00:00.000Z",
        },
      ],
      readSkill: async () => null,
    });

    expect(messages[0].content).toContain("Prefer British spelling.");
    expect(messages[0].content).toContain("card-writing: Card writing");
    expect(messages[0].content).toContain("not library documents");
    expect(messages[0].content).not.toContain("One idea per card.");
  });
});

describe("runDocumentAgent", () => {
  it("executes a tool call and finishes with a final answer", async () => {
    const requests: string[] = [];
    const baseUrl = await startStub((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        requests.push(body);
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        if (requests.length === 1) {
          response.write(
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_list","type":"function","function":{"name":"list_documents","arguments":"{}"}}]}}]}\n\n',
          );
        } else {
          response.write(
            'data: {"choices":[{"delta":{"content":"There is one document about spaced repetition."}}]}\n\n',
          );
        }
        response.write("data: [DONE]\n\n");
        response.end();
      });
    });

    const starts: string[] = [];
    const results: string[] = [];
    const deltas: string[] = [];
    const result = await runDocumentAgent({
      config: { baseUrl, apiKey: "", model: "test-model" },
      question: "What is in my library?",
      history: [],
      docs: [doc()],
      index: new LibraryIndex([doc()]),
      onDelta: (text) => deltas.push(text),
      onToolStart: (event) => starts.push(event.label),
      onToolResult: (event) => results.push(event.summary),
    });

    expect(result.toolCalls).toBe(1);
    expect(result.answer).toContain("one document");
    expect(starts).toEqual(["Listing documents"]);
    expect(results).toEqual(["1 document"]);
    expect(deltas.join("")).toBe("There is one document about spaced repetition.");
    expect(requests).toHaveLength(2);
    expect(requests[0]).toContain('"tools"');
    expect(requests[1]).toContain('"role":"tool"');
  });

  it("finishes after six tool steps without hitting the step limit", async () => {
    let step = 0;
    const baseUrl = await startStub((_request, response) => {
      step += 1;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      if (step <= 6) {
        response.write(
          `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_${step}","type":"function","function":{"name":"list_documents","arguments":"{}"}}]}}]}\n\n`,
        );
      } else {
        response.write(
          'data: {"choices":[{"delta":{"content":"Finished after the tool steps."}}]}\n\n',
        );
      }
      response.write("data: [DONE]\n\n");
      response.end();
    });

    const result = await runDocumentAgent({
      config: { baseUrl, apiKey: "", model: "test-model" },
      question: "Keep checking until the task is done.",
      history: [],
      docs: [doc()],
      index: new LibraryIndex([doc()]),
      onDelta: () => {},
      onToolStart: () => {},
      onToolResult: () => {},
    });

    expect(result.toolCalls).toBe(6);
    expect(result.answer).toContain("Finished after the tool steps");
    expect(step).toBe(7);
  });
});
