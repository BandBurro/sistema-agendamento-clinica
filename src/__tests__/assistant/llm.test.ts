/** @jest-environment node */
import { callModel, type ModelMessage } from "@/modules/assistant/llm";

const original = process.env;
const fetchMock = jest.fn();
const realFetch = global.fetch;

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as never;
  process.env = {
    ...original,
    ASSISTANT_LLM_URL: "http://model.test/v1/",
    ASSISTANT_LLM_MODEL: "any-model",
    ASSISTANT_LLM_KEY: "k",
  };
});
afterAll(() => {
  process.env = original;
  global.fetch = realFetch;
});

const answer = (message: object, finish_reason = "stop") =>
  new Response(JSON.stringify({ choices: [{ message, finish_reason }] }));
const ask = (messages: ModelMessage[] = [{ role: "user", text: "oi" }]) =>
  callModel({
    system: "regras",
    tools: [{ name: "t", description: "d", parameters: { type: "object" } }],
    messages,
    deadline: Date.now() + 5000,
  });
const toolCall = (args: string) => ({
  role: "assistant",
  content: null,
  provider_extra: "keep me",
  tool_calls: [{ id: "1", type: "function", function: { name: "t", arguments: args } }],
});

it("sends the conversation to the configured API and reads the answer", async () => {
  fetchMock.mockResolvedValue(answer({ role: "assistant", content: "Olá!" }));
  expect(await ask()).toMatchObject({ text: "Olá!", toolCalls: [], complete: true });
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("http://model.test/v1/chat/completions");
  expect(init.headers.Authorization).toBe("Bearer k");
  expect(JSON.parse(init.body)).toMatchObject({
    model: "any-model",
    messages: [
      { role: "system", content: "regras" },
      { role: "user", content: "oi" },
    ],
    tools: [{ type: "function", function: { name: "t" } }],
  });
});

it("returns tool calls and later replays the provider's message unchanged", async () => {
  const message = toolCall('{"a":1}');
  fetchMock.mockImplementation(async () => answer(message, "tool_calls"));
  const first = await ask();
  expect(first.toolCalls).toEqual([{ id: "1", name: "t", input: { a: 1 } }]);
  await ask([
    { role: "user", text: "oi" },
    { role: "assistant", ...first },
    { role: "tool", callId: "1", content: "x", isError: true },
  ]);
  const sent = JSON.parse(fetchMock.mock.calls[1][1].body).messages;
  expect(sent[2]).toEqual(message);
  expect(sent[3]).toEqual({ role: "tool", tool_call_id: "1", content: "ERRO: x" });
});

it("treats empty arguments as none and unreadable ones as invalid", async () => {
  fetchMock.mockResolvedValueOnce(answer(toolCall(""), "tool_calls"));
  expect((await ask()).toolCalls[0].input).toEqual({});
  fetchMock.mockResolvedValueOnce(answer(toolCall('{"a":'), "tool_calls"));
  expect((await ask()).toolCalls[0].input).toBeNull();
});

it("marks a cut-off answer as incomplete", async () => {
  fetchMock.mockResolvedValue(answer(toolCall("{}"), "length"));
  expect((await ask()).complete).toBe(false);
});

it("retries once when the API is busy, but not when it rejects the request", async () => {
  fetchMock
    .mockResolvedValueOnce(new Response("busy", { status: 503 }))
    .mockResolvedValueOnce(answer({ content: "ok" }));
  expect((await ask()).text).toBe("ok");
  fetchMock.mockReset().mockResolvedValue(new Response("bad key", { status: 401 }));
  await expect(ask()).rejects.toThrow("Model API error 401");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
