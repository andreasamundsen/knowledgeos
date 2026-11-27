import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertToolCapable,
  isLoopbackUrl,
  normalizeBaseUrl,
  readLlmStatus,
  setRuntimeLlmConfig,
  streamCompletion,
  streamCompletionWithTools,
  testCompletion,
  testToolCall,
  type LlmConfig,
} from "./model";

const servers: http.Server[] = [];

afterEach(async () => {
  setRuntimeLlmConfig(null);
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

const config = (baseUrl: string): LlmConfig => ({
  baseUrl,
  apiKey: "test-key",
  model: "test-model",
});

describe("streamCompletion", () => {
  it("parses OpenAI-compatible SSE deltas", async () => {
    const baseUrl = await startStub((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        expect(body).toContain('"stream":true');
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write(
          'data: {"choices":[{"delta":{"content":"The library "}}]}\n\n',
        );
        response.write(
          'data: {"choices":[{"delta":{"content":"answers from passages."}}]}\n\n',
        );
        response.write("data: [DONE]\n\n");
        response.end();
      });
    });

    const chunks: string[] = [];
    for await (const delta of streamCompletion(config(baseUrl), [
      { role: "user", content: "Hello" },
    ])) {
      chunks.push(delta);
    }

    expect(chunks.join("")).toBe("The library answers from passages.");
  });

  it("surfaces an HTTP failure with status and detail", async () => {
    const baseUrl = await startStub((_request, response) => {
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end('{"error":"invalid key"}');
    });

    await expect(async () => {
      for await (const _delta of streamCompletion(config(baseUrl), [
        { role: "user", content: "Hello" },
      ])) {
        /* consume */
      }
    }).rejects.toThrow(/401/);
  });
});

describe("model configuration", () => {
  it("normalizes base URLs and accepts a full chat-completions URL", () => {
    expect(normalizeBaseUrl(" http://127.0.0.1:4321/v1/ ")).toBe(
      "http://127.0.0.1:4321/v1",
    );
    expect(
      normalizeBaseUrl("https://api.openai.com/v1/chat/completions"),
    ).toBe("https://api.openai.com/v1");
    expect(() => normalizeBaseUrl("ftp://example.com")).toThrow(/http/);
    expect(() => normalizeBaseUrl("not a url")).toThrow(/valid/);
    expect(isLoopbackUrl("http://127.0.0.1:4321/v1")).toBe(true);
    expect(isLoopbackUrl("http://localhost:4321/v1")).toBe(true);
    expect(isLoopbackUrl("https://api.example.com/v1")).toBe(false);
  });

  it("keeps the session API key in memory and exposes no key in status", () => {
    setRuntimeLlmConfig({
      baseUrl: "http://127.0.0.1:4321/v1",
      apiKey: "session-secret",
      model: "local-model",
    });

    expect(readLlmStatus()).toEqual({
      connected: true,
      baseUrl: "http://127.0.0.1:4321/v1",
      model: "local-model",
      source: "session",
    });
    expect(JSON.stringify(readLlmStatus())).not.toContain("session-secret");
  });
});

describe("testCompletion", () => {
  it("sends an OpenAI-compatible non-streaming request with the key", async () => {
    const baseUrl = await startStub((request, response) => {
      expect(request.headers.authorization).toBe("Bearer test-key");
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        expect(body).toContain('"stream":false');
        expect(body).toContain('"model":"test-model"');
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end('{"choices":[{"message":{"content":"OK"}}]}');
      });
    });

    await expect(testCompletion(config(baseUrl))).resolves.toBeUndefined();
  });

  it("rejects an empty test response", async () => {
    const baseUrl = await startStub((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end('{"choices":[{"message":{"content":""}}]}');
    });

    await expect(testCompletion(config(baseUrl))).rejects.toThrow(/empty/);
  });

  it("omits the authorization header for a local endpoint with no key", async () => {
    const baseUrl = await startStub((request, response) => {
      expect(request.headers.authorization).toBeUndefined();
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end('{"choices":[{"message":{"content":"OK"}}]}');
    });

    await expect(
      testCompletion({ ...config(baseUrl), apiKey: "" }),
    ).resolves.toBeUndefined();
  });
});

describe("streamCompletionWithTools", () => {
  it("streams text and accumulates fragmented tool calls", async () => {
    const baseUrl = await startStub((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        expect(body).toContain('"stream":true');
        expect(body).toContain('"tools"');
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write(
          'data: {"choices":[{"delta":{"content":"Let me search. "}}]}\n\n',
        );
        response.write(
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"search_library","arguments":"{\\"query\\":\\"spac"}}]}}]}\n\n',
        );
        response.write(
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"ed repetition\\"}"}}]}}]}\n\n',
        );
        response.write("data: [DONE]\n\n");
        response.end();
      });
    });

    const events = [];
    for await (const event of streamCompletionWithTools(
      config(baseUrl),
      [{ role: "user", content: "Find notes" }],
      [
        {
          type: "function",
          function: {
            name: "search_library",
            description: "Search",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
    )) {
      events.push(event);
    }

    expect(events).toEqual([
      { type: "delta", text: "Let me search. " },
      {
        type: "tool_calls",
        calls: [
          {
            id: "call_1",
            type: "function",
            function: {
              name: "search_library",
              arguments: '{"query":"spaced repetition"}',
            },
          },
        ],
      },
    ]);
  });

  it("sends reasoning_effort none for tool calls when the model requires it", async () => {
    let sawReasoningEffort = false;
    const baseUrl = await startStub((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        sawReasoningEffort = body.includes('"reasoning_effort":"none"');
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write("data: [DONE]\n\n");
        response.end();
      });
    });

    const events = [];
    for await (const event of streamCompletionWithTools(
      { ...config(baseUrl), reasoningEffort: "none" },
      [{ role: "user", content: "Find notes" }],
      [
        {
          type: "function",
          function: {
            name: "search_library",
            description: "Search",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
    )) {
      events.push(event);
    }

    expect(events).toEqual([]);
    expect(sawReasoningEffort).toBe(true);
  });
});

describe("testToolCall", () => {
  it("requires a structured tool call from a tool-capable model", async () => {
    const baseUrl = await startStub((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        expect(body).toContain('"tools"');
        expect(body).toContain('"tool_choice"');
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          '{"choices":[{"message":{"tool_calls":[{"id":"call_probe","type":"function","function":{"name":"knowledge_os_tool_probe","arguments":"{}"}}]}}]}',
        );
      });
    });

    await expect(testToolCall(config(baseUrl))).resolves.toBeUndefined();
  });

  it("retries without a forced choice when thinking mode rejects tool_choice", async () => {
    let calls = 0;
    const baseUrl = await startStub((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        calls += 1;
        if (calls === 1) {
          expect(body).toContain('"tool_choice"');
          response.writeHead(400, { "Content-Type": "application/json" });
          response.end(
            '{"error":{"message":"Thinking mode does not support this tool_choice","type":"invalid_request_error"}}',
          );
          return;
        }
        expect(body).not.toContain('"tool_choice"');
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          '{"choices":[{"message":{"tool_calls":[{"id":"call_probe","type":"function","function":{"name":"knowledge_os_tool_probe","arguments":"{}"}}]}}]}',
        );
      });
    });

    await expect(testToolCall(config(baseUrl))).resolves.toBeUndefined();
    expect(calls).toBe(2);
  });

  it("rejects the automatic retry when it still returns prose", async () => {
    let calls = 0;
    const baseUrl = await startStub((_request, response) => {
      calls += 1;
      if (calls === 1) {
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(
          '{"error":{"message":"Thinking mode does not support this tool_choice","type":"invalid_request_error"}}',
        );
        return;
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end('{"choices":[{"message":{"content":"OK"}}]}');
    });

    await expect(testToolCall(config(baseUrl))).rejects.toThrow(/tool call/);
    expect(calls).toBe(2);
  });

  it("does not retry unrelated 400 responses", async () => {
    let calls = 0;
    const baseUrl = await startStub((_request, response) => {
      calls += 1;
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end('{"error":{"message":"The model name is invalid"}}');
    });

    await expect(testToolCall(config(baseUrl))).rejects.toThrow(/tool-call test/);
    expect(calls).toBe(1);
  });

  it("disables reasoning when function tools require reasoning_effort none", async () => {
    let calls = 0;
    const baseUrl = await startStub((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        calls += 1;
        if (calls === 1) {
          expect(body).toContain('"tool_choice"');
          expect(body).not.toContain('"reasoning_effort"');
          response.writeHead(400, { "Content-Type": "application/json" });
          response.end(
            '{"error":{"message":"Thinking mode does not support this tool_choice","type":"invalid_request_error"}}',
          );
          return;
        }
        if (calls === 2) {
          expect(body).not.toContain('"tool_choice"');
          expect(body).not.toContain('"reasoning_effort"');
          response.writeHead(400, { "Content-Type": "application/json" });
          response.end(
            '{"error":{"message":"Function tools with reasoning_effort are not supported; set reasoning_effort to none.","type":"invalid_request_error"}}',
          );
          return;
        }
        expect(body).not.toContain('"tool_choice"');
        expect(body).toContain('"reasoning_effort":"none"');
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          '{"choices":[{"message":{"tool_calls":[{"id":"call_probe","type":"function","function":{"name":"knowledge_os_tool_probe","arguments":"{}"}}]}}]}',
        );
      });
    });

    const configValue = config(baseUrl);
    await expect(testToolCall(configValue)).resolves.toBeUndefined();
    expect(calls).toBe(3);
    expect(configValue.reasoningEffort).toBe("none");
  });

  it("does not repeat a failed reasoning_effort none probe", async () => {
    let calls = 0;
    const baseUrl = await startStub((_request, response) => {
      calls += 1;
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(
        '{"error":{"message":"Function tools with reasoning_effort are not supported.","type":"invalid_request_error"}}',
      );
    });

    const configValue = { ...config(baseUrl), reasoningEffort: "none" as const };
    await expect(testToolCall(configValue)).rejects.toThrow(/tool-call test/);
    expect(calls).toBe(1);
  });

  it("rejects a model that answers with prose instead of a tool call", async () => {
    const baseUrl = await startStub((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end('{"choices":[{"message":{"content":"OK"}}]}');
    });

    await expect(testToolCall(config(baseUrl))).rejects.toThrow(/tool call/);
  });
});

describe("assertToolCapable", () => {
  it("probes once per endpoint and reuses the result", async () => {
    let calls = 0;
    const baseUrl = await startStub((_request, response) => {
      calls += 1;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        '{"choices":[{"message":{"tool_calls":[{"id":"call_probe","type":"function","function":{"name":"knowledge_os_tool_probe","arguments":"{}"}}]}}]}',
      );
    });

    const configValue = config(baseUrl);
    await assertToolCapable(configValue);
    await assertToolCapable(configValue);

    expect(calls).toBe(1);
  });

  it("rejects an endpoint that cannot tool-call", async () => {
    const baseUrl = await startStub((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end('{"choices":[{"message":{"content":"OK"}}]}');
    });

    await expect(assertToolCapable(config(baseUrl))).rejects.toThrow(/tool call/);
  });
});
