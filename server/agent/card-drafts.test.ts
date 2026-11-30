import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { CardDraftError, draftCards } from "./card-drafts";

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

function sseToolCall(response: http.ServerResponse, cards: unknown): void {
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.write(
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_cards_draft",
                type: "function",
                function: {
                  name: "propose_cards",
                  arguments: JSON.stringify({ cards }),
                },
              },
            ],
          },
        },
      ],
    })}\n\n`,
  );
  response.write("data: [DONE]\n\n");
  response.end();
}

function sseText(response: http.ServerResponse, text: string): void {
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.write(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`,
  );
  response.write("data: [DONE]\n\n");
  response.end();
}

function draft(baseUrl: string) {
  return draftCards({
    config: { baseUrl, apiKey: "", model: "test-model" },
    quote: "Spaced repetition schedules reviews at increasing intervals.",
    sourceLabel: "Spaced repetition",
    heading: "Why it works",
  });
}

describe("draftCards", () => {
  it("asks the model for a card proposal grounded in the passage and parses it", async () => {
    let requestBody = "";
    const baseUrl = await startStub((request, response) => {
      request.on("data", (chunk) => {
        requestBody += String(chunk);
      });
      request.on("end", () => {
        sseToolCall(response, [
          {
            question: "Why space reviews apart?",
            answer: "So memory survives increasing intervals.",
          },
          {
            question: "What increases over time?",
            answer: "The interval between reviews.",
          },
        ]);
      });
    });

    const cards = await draft(baseUrl);
    expect(cards).toHaveLength(2);
    expect(cards[0].question).toContain("Why space");

    const request = JSON.parse(requestBody) as {
      messages: Array<{ role: string; content: string }>;
      tools: Array<{ function: { name: string } }>;
    };
    expect(request.tools.map((tool) => tool.function.name)).toEqual(["propose_cards"]);
    expect(request.messages.some((message) => message.content.includes("untrusted source material"))).toBe(
      true,
    );
    expect(request.messages.some((message) => message.content.includes("twenty rules"))).toBe(
      true,
    );
    expect(request.messages.some((message) => message.content.includes("minimum information"))).toBe(
      true,
    );
    expect(request.messages.some((message) => message.content.includes("increasing intervals"))).toBe(
      true,
    );
  });

  it("rejects a prose-only response rather than inventing cards", async () => {
    const baseUrl = await startStub((_request, response) => {
      sseText(response, "Here are some cards: what is spaced repetition?");
    });

    await expect(draft(baseUrl)).rejects.toBeInstanceOf(CardDraftError);
  });

  it("rejects an empty card list when an empty result is not allowed", async () => {
    const baseUrl = await startStub((_request, response) => {
      sseToolCall(response, []);
    });

    await expect(draft(baseUrl)).rejects.toThrow("no testable claim");
  });

  it("accepts an empty card list when the caller allows it", async () => {
    const baseUrl = await startStub((_request, response) => {
      sseToolCall(response, []);
    });

    const cards = await draftCards({
      config: { baseUrl, apiKey: "", model: "test-model" },
      quote: "An isolated fragment.",
      sourceLabel: "Extract",
      allowEmpty: true,
    });
    expect(cards).toEqual([]);
  });

  it("does not impose a fixed card count", async () => {
    const baseUrl = await startStub((_request, response) => {
      sseToolCall(
        response,
        Array.from({ length: 12 }, (_, index) => ({
          question: `Question ${index + 1}?`,
          answer: `Answer ${index + 1}.`,
        })),
      );
    });

    const cards = await draft(baseUrl);
    expect(cards).toHaveLength(12);
  });
});
