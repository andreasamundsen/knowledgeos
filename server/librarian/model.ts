import {
  clearStoredModelSettings,
  readStoredModelSettings,
  writeStoredModelSettings,
} from "./settings";

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort?: "none";
}

export interface LlmStatus {
  connected: boolean;
  baseUrl: string | null;
  model: string | null;
  source: "session" | "saved" | "environment" | "none";
}

export interface LlmModelsResult {
  ok: boolean;
  models: string[];
  message?: string;
}

let runtimeConfig: LlmConfig | null = null;

export function normalizeBaseUrl(value: string): string {
  const raw = value.trim();
  if (!raw) throw new Error("A base URL is required.");

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("The base URL must be a valid http(s) URL.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("The base URL must use http or https.");
  }
  if (url.username || url.password) {
    throw new Error("The base URL must not contain credentials.");
  }
  if (url.search || url.hash) {
    throw new Error("The base URL must not contain a query string or fragment.");
  }

  let pathname = url.pathname.replace(/\/+$/, "");
  if (pathname.endsWith("/chat/completions")) {
    pathname = pathname.slice(0, -"/chat/completions".length);
  } else if (pathname.endsWith("/models")) {
    pathname = pathname.slice(0, -"/models".length);
  }
  url.pathname = pathname || "/";
  return url.toString().replace(/\/+$/, "");
}

export function isLoopbackUrl(value: string): boolean {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

export function setRuntimeLlmConfig(config: LlmConfig | null): void {
  runtimeConfig = config;
}

export function readSavedLlmConfig(): LlmConfig | null {
  const saved = readStoredModelSettings();
  if (!saved) return null;
  try {
    const baseUrl = normalizeBaseUrl(saved.baseUrl);
    const apiKey = saved.apiKey.trim();
    if (!apiKey && !isLoopbackUrl(baseUrl)) return null;
    return { baseUrl, apiKey, model: saved.model.trim() };
  } catch {
    return null;
  }
}

export function saveLlmConfig(config: LlmConfig): void {
  writeStoredModelSettings(config);
}

export function forgetLlmConfig(): void {
  clearStoredModelSettings();
}

export function readLlmStatus(): LlmStatus {
  const config = readLlmConfig();
  if (!config) {
    return { connected: false, baseUrl: null, model: null, source: "none" };
  }
  return {
    connected: true,
    baseUrl: config.baseUrl,
    model: config.model,
    source: runtimeConfig
      ? "session"
      : readSavedLlmConfig()
        ? "saved"
        : "environment",
  };
}

export interface LlmToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface LlmTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: LlmToolCall[];
  tool_call_id?: string;
  name?: string;
}

export function readLlmConfig(): LlmConfig | null {
  if (runtimeConfig) return runtimeConfig;

  const saved = readSavedLlmConfig();
  if (saved) return saved;

  const apiKey = process.env.KNOWLEDGE_LLM_API_KEY?.trim() || "";
  const model =
    process.env.KNOWLEDGE_LLM_MODEL?.trim() ||
    "gpt-4o-mini";
  if (!apiKey) return null;

  try {
    return {
      baseUrl: normalizeBaseUrl(
        process.env.KNOWLEDGE_LLM_BASE_URL?.trim() ||
          "https://api.openai.com/v1",
      ),
      apiKey,
      model,
    };
  } catch {
    return null;
  }
}

export async function listModels(
  config: LlmConfig,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<LlmModelsResult> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 15_000,
  );
  const headers: Record<string, string> = { Accept: "application/json" };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  try {
    const response = await (options.fetchImpl ?? fetch)(
      `${config.baseUrl}/models`,
      { headers, signal: controller.signal },
    );
    if (!response.ok) {
      return {
        ok: false,
        models: [],
        message: `The provider rejected the model list request (HTTP ${response.status}). Enter a model ID manually.`,
      };
    }

    const payload = (await response.json()) as Record<string, unknown>;
    const entries = Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.models)
        ? payload.models
        : [];
    const models = Array.from(
      new Set(
        entries
          .map((entry) => {
            if (typeof entry === "string") return entry.trim();
            if (entry && typeof entry === "object") {
              const id = (entry as Record<string, unknown>).id;
              if (typeof id === "string") return id.trim();
            }
            return "";
          })
          .filter(Boolean),
      ),
    ).sort((left, right) => left.localeCompare(right));

    if (!models.length) {
      return {
        ok: false,
        models: [],
        message:
          "The provider returned no models. Enter a model ID manually.",
      };
    }
    return { ok: true, models };
  } catch (error) {
    const message =
      error instanceof Error && error.name === "AbortError"
        ? "The model list request timed out. Enter a model ID manually."
        : "Could not load models from that endpoint. Enter a model ID manually.";
    return { ok: false, models: [], message };
  } finally {
    clearTimeout(timeout);
  }
}

const verifiedToolConfigs = new Set<string>();
const reasoningEffortOverrides = new Map<string, "none">();

function baseToolConfigKey(config: LlmConfig): string {
  return `${config.baseUrl}\n${config.model}`;
}

function toolConfigKey(config: LlmConfig): string {
  return `${baseToolConfigKey(config)}\n${config.reasoningEffort ?? ""}`;
}

export function markToolCapable(config: LlmConfig): void {
  if (config.reasoningEffort) {
    reasoningEffortOverrides.set(baseToolConfigKey(config), config.reasoningEffort);
  }
  verifiedToolConfigs.add(toolConfigKey(config));
}

export async function assertToolCapable(config: LlmConfig): Promise<void> {
  const knownEffort = reasoningEffortOverrides.get(baseToolConfigKey(config));
  if (knownEffort) config.reasoningEffort = knownEffort;

  const key = toolConfigKey(config);
  if (verifiedToolConfigs.has(key)) return;
  await testToolCall(config);
  if (config.reasoningEffort) {
    reasoningEffortOverrides.set(baseToolConfigKey(config), config.reasoningEffort);
  }
  verifiedToolConfigs.add(toolConfigKey(config));
}

export async function testToolCall(
  config: LlmConfig,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<void> {
  const tool = {
    type: "function" as const,
    function: {
      name: "knowledge_os_tool_probe",
      description:
        "Confirm that this model can return a structured function call. Call this tool once with an empty object.",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
  };

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  const sendProbe = async (
    forceChoice: boolean,
    reasoningEffort: "none" | undefined,
  ): Promise<Response> =>
    await (options.fetchImpl ?? fetch)(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: config.model,
        messages: [
          {
            role: "user",
            content:
              "Use the knowledge_os_tool_probe tool now. Do not answer in prose.",
          },
        ],
        tools: [tool],
        ...(forceChoice
          ? { tool_choice: { type: "function", function: { name: tool.function.name } } }
          : {}),
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        stream: false,
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
    });

  let reasoningEffort = config.reasoningEffort;
  let response = await sendProbe(!reasoningEffort, reasoningEffort);
  if (!response.ok) {
    let detail = (await response.text().catch(() => "")).slice(0, 400);

    const thinkingModeRejectsForcedChoice =
      response.status === 400 &&
      /thinking/i.test(detail) &&
      /tool[ _-]?choice/i.test(detail);

    if (thinkingModeRejectsForcedChoice) {
      // Some thinking-mode endpoints reject a forced tool choice while still
      // supporting ordinary automatic tool selection.
      response = await sendProbe(false, reasoningEffort);
      if (!response.ok) {
        detail = (await response.text().catch(() => "")).slice(0, 400);
      }
    }

    const reasoningBlocksFunctionTools =
      !response.ok &&
      response.status === 400 &&
      /reasoning_effort/i.test(detail) &&
      /(?:function\s+)?tools/i.test(detail);

    if (reasoningBlocksFunctionTools && reasoningEffort !== "none") {
      // Some reasoning models only allow function tools when reasoning is
      // explicitly disabled on the chat-completions endpoint.
      reasoningEffort = "none";
      response = await sendProbe(false, reasoningEffort);
      if (!response.ok) {
        detail = (await response.text().catch(() => "")).slice(0, 400);
      }
    }

    if (!response.ok) {
      throw new Error(
        `The model rejected the tool-call test (${response.status})${detail ? `: ${detail}` : ""}. Knowledge OS requires a model with tool calling.`,
      );
    }
  }

  if (reasoningEffort === "none") config.reasoningEffort = "none";

  const payload = (await response.json().catch(() => null)) as
    | { choices?: Array<{ message?: { tool_calls?: unknown } }> }
    | null;
  const toolCalls = payload?.choices?.[0]?.message?.tool_calls;
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    throw new Error(
      "The model did not return a tool call. Knowledge OS requires a model with tool calling.",
    );
  }
}

export async function testCompletion(config: LlmConfig): Promise<void> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: config.model,
      messages: [{ role: "user", content: "Reply with the single word OK." }],
      stream: false,
    }),
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 400);
    throw new Error(
      `The model rejected the connection (${response.status})${detail ? `: ${detail}` : ""}`,
    );
  }

  const payload = (await response.json().catch(() => null)) as
    | { choices?: Array<{ message?: { content?: unknown } }> }
    | null;
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("The model returned an empty test response.");
  }
}

export async function* streamCompletion(
  config: LlmConfig,
  messages: LlmMessage[],
): AsyncGenerator<string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: config.model,
      messages,
      stream: true,
    }),
    signal: AbortSignal.timeout(120_000),
  });

  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 400);
    throw new Error(
      `Model request failed (${response.status})${detail ? `: ${detail}` : ""}`,
    );
  }
  if (!response.body) throw new Error("The model returned an empty stream.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");

        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === "[DONE]") return;

        let payload: unknown;
        try {
          payload = JSON.parse(data);
        } catch {
          continue;
        }
        const delta = (
          payload as {
            choices?: Array<{ delta?: { content?: string | null } }>;
          }
        ).choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta.length > 0) yield delta;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export type ToolStreamEvent =
  | { type: "delta"; text: string }
  | { type: "tool_calls"; calls: LlmToolCall[] };

/**
 * Streams a chat completion while accumulating OpenAI-style function calls.
 * Text deltas are yielded as they arrive; the complete tool-call set is
 * yielded once the provider closes the step.
 */
export async function* streamCompletionWithTools(
  config: LlmConfig,
  messages: LlmMessage[],
  tools: LlmTool[],
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): AsyncGenerator<ToolStreamEvent> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 120_000,
  );
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.signal?.aborted) controller.abort();

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const partial = new Map<
    number,
    { id: string; name: string; arguments: string }
  >();

  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: config.model,
        messages,
        tools,
        ...(config.reasoningEffort
          ? { reasoning_effort: config.reasoningEffort }
          : {}),
        stream: true,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 400);
      throw new Error(
        `Model request failed (${response.status})${detail ? `: ${detail}` : ""}`,
      );
    }
    if (!response.body) throw new Error("The model returned an empty stream.");

    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finished = false;

    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");

        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === "[DONE]") {
          finished = true;
          break;
        }

        let payload: unknown;
        try {
          payload = JSON.parse(data);
        } catch {
          continue;
        }

        const delta = (
          payload as {
            choices?: Array<{
              delta?: {
                content?: string | null;
                tool_calls?: unknown;
              };
            }>;
          }
        ).choices?.[0]?.delta;

        if (typeof delta?.content === "string" && delta.content.length > 0) {
          yield { type: "delta", text: delta.content };
        }

        if (Array.isArray(delta?.tool_calls)) {
          for (const raw of delta.tool_calls) {
            if (!raw || typeof raw !== "object") continue;
            const item = raw as Record<string, unknown>;
            const rawIndex = Number(item.index);
            const index = Number.isFinite(rawIndex)
              ? Math.max(0, Math.floor(rawIndex))
              : 0;
            const functionRaw =
              item.function && typeof item.function === "object"
                ? (item.function as Record<string, unknown>)
                : {};
            const current = partial.get(index) ?? {
              id: "",
              name: "",
              arguments: "",
            };
            if (typeof item.id === "string" && item.id) current.id = item.id;
            if (typeof functionRaw.name === "string" && functionRaw.name) {
              current.name = functionRaw.name;
            }
            if (
              typeof functionRaw.arguments === "string" &&
              functionRaw.arguments
            ) {
              current.arguments += functionRaw.arguments;
            } else if (
              functionRaw.arguments &&
              typeof functionRaw.arguments === "object"
            ) {
              current.arguments += JSON.stringify(functionRaw.arguments);
            }
            partial.set(index, current);
          }
        }
      }
    }
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", onAbort);
    await reader?.cancel().catch(() => undefined);
  }

  const calls = [...partial.entries()]
    .sort(([left], [right]) => left - right)
    .map(([index, call]) => ({
      id: call.id || `call_${index}`,
      type: "function" as const,
      function: {
        name: call.name,
        arguments: call.arguments || "{}",
      },
    }))
    .filter((call) => call.function.name);

  if (calls.length > 0) yield { type: "tool_calls", calls };
}

