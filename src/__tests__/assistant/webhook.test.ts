/** @jest-environment node */
import { NextRequest } from "next/server";

jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));
jest.mock("@/connectors", () => ({ schedulingPort: jest.fn() }));
jest.mock("@/modules/assistant", () => ({
  receiveMessage: jest.fn(async () => "c1"),
  processConversation: jest.fn(),
}));
jest.mock("@/lib/prisma", () => ({ prisma: {} }));
jest.mock("@/modules/waitlist", () => ({ answerOffer: jest.fn().mockResolvedValue(null) }));

import { POST } from "@/app/api/webhooks/whatsapp/route";
import { receiveMessage } from "@/modules/assistant";

const CONFIG = {
  ASSISTANT_WEBHOOK_SECRET: "s3cret",
  ASSISTANT_LLM_URL: "http://model.test/v1",
  ASSISTANT_LLM_MODEL: "any-model",
  EVOLUTION_API_URL: "http://evolution.test",
  EVOLUTION_API_KEY: "test",
  ASSISTANT_STAFF_PHONE: "5511000000000",
};
const original = process.env;

beforeEach(() => {
  jest.clearAllMocks();
  process.env = { ...original, ...CONFIG };
});
afterAll(() => {
  process.env = original;
});

const post = (authorization?: string) =>
  POST(
    new NextRequest("http://localhost/api/webhooks/whatsapp", {
      method: "POST",
      headers: authorization ? { authorization } : {},
      body: JSON.stringify({
        event: "messages.upsert",
        instance: "clinica",
        data: {
          key: { id: "A", remoteJid: "5511987654321@s.whatsapp.net" },
          message: { conversation: "Oi" },
        },
      }),
    })
  );

it("accepts a message with the right secret", async () => {
  const response = await post("Bearer s3cret");
  expect(response.status).toBe(200);
  expect(receiveMessage).toHaveBeenCalledTimes(1);
});

it.each([undefined, "Bearer wrong", "s3cret"])("rejects authorization %s", async (value) => {
  expect((await post(value)).status).toBe(401);
  expect(receiveMessage).not.toHaveBeenCalled();
});

it.each(Object.keys(CONFIG))("stays off without %s", async (name) => {
  delete process.env[name];
  expect((await post("Bearer s3cret")).status).toBe(503);
  expect(receiveMessage).not.toHaveBeenCalled();
});
