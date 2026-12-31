/**
 * The socket for the AI model. The assistant only knows the neutral types
 * below; `callModel` is the one place that talks to a provider.
 *
 * It speaks the "chat completions" format, which many providers and local model
 * servers accept, so choosing one is a matter of settings. For an API with its
 * own format, replace the body of `callModel`; nothing else changes.
 */
import { z } from "zod";

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export type ModelMessage =
  /** What the patient wrote. */
  | { role: "user"; text: string }
  /** Facts from this app (date, patient, pending proposal). Never patient text. */
  | { role: "context"; text: string }
  /** `raw` is the provider's own message, sent back unchanged on later calls. */
  | { role: "assistant"; text: string; toolCalls: ToolCall[]; raw?: unknown }
  | { role: "tool"; callId: string; content: string; isError: boolean };

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema of the input. */
  parameters: Record<string, unknown>;
}

export interface ModelRequest {
  system: string;
  tools: ToolDefinition[];
  messages: ModelMessage[];
  /** Epoch milliseconds after which the answer is no longer useful. */
  deadline: number;
}

export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  /** False when cut off or refused: its tool calls must not run. */
  complete: boolean;
  raw?: unknown;
}

export type CallModel = (request: ModelRequest) => Promise<ModelResponse>;

/** The key is optional because local model servers often have none. */
export const isModelConfigured = () =>
  Boolean(process.env.ASSISTANT_LLM_URL && process.env.ASSISTANT_LLM_MODEL);

const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.looseObject({
          content: z.string().nullish(),
          tool_calls: z
            .array(
              z.looseObject({
                id: z.string(),
                function: z.looseObject({ name: z.string(), arguments: z.string() }),
              })
            )
            .nullish(),
        }),
      })
    )
    .min(1),
});

const COMPLETE = new Set(["stop", "tool_calls"]);

export const callModel: CallModel = async ({ system, tools, messages, deadline }) => {
  const {
    ASSISTANT_LLM_URL: url,
    ASSISTANT_LLM_MODEL: model,
    ASSISTANT_LLM_KEY: key,
  } = process.env;
  if (!url || !model) throw new Error("ASSISTANT_LLM_URL and ASSISTANT_LLM_MODEL must be set");

  const body = JSON.stringify({
    model,
    messages: [{ role: "system", content: system }, ...messages.map(toWire)],
    tools: tools.map((t) => ({ type: "function", function: t })),
  });
  const response = await post(`${url.replace(/\/+$/, "")}/chat/completions`, body, key, deadline);
  const { message, finish_reason } = responseSchema.parse(response).choices[0];

  return {
    text: message.content ?? "",
    toolCalls: (message.tool_calls ?? []).map((call) => ({
      id: call.id,
      name: call.function.name,
      input: parseArguments(call.function.arguments),
    })),
    complete: COMPLETE.has(finish_reason ?? ""),
    raw: message,
  };
};

function toWire(message: ModelMessage): unknown {
  switch (message.role) {
    case "user":
      return { role: "user", content: message.text };
    case "context":
      return { role: "system", content: message.text };
    case "tool":
      return {
        role: "tool",
        tool_call_id: message.callId,
        content: message.isError ? `ERRO: ${message.content}` : message.content,
      };
    case "assistant":
      return message.raw ?? { role: "assistant", content: message.text };
  }
}

/** Unreadable arguments become null, which the tool rejects and the model can correct. */
function parseArguments(json: string): unknown {
  if (!json.trim()) return {};
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/** Retries once when the provider is busy, down or unreachable. */
async function post(url: string, body: string, key: string | undefined, deadline: number) {
  for (let attempt = 1; ; attempt++) {
    const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body,
      signal,
    }).catch((err: unknown) => {
      if (attempt > 1 || signal.aborted) throw err;
      return null;
    });
    if (response?.ok) return response.json();
    if (response && (attempt > 1 || (response.status !== 429 && response.status < 500))) {
      throw new Error(
        `Model API error ${response.status}: ${(await response.text()).slice(0, 500)}`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
