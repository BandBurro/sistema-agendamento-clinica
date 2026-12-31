/** @jest-environment node */
import { alertError } from "@/lib/report-error";

const original = process.env;
const post = jest.fn(async () => new Response("ok"));

beforeEach(() => {
  post.mockClear();
  global.fetch = post as unknown as typeof fetch;
  process.env = { ...original, ERROR_WEBHOOK_URL: "https://hooks.test/x" };
});
afterAll(() => {
  process.env = original;
});

it("says where and what kind, never the message, and does not repeat itself", async () => {
  const err = Object.assign(new TypeError("patient Maria Segredo"), { code: "P2002" });
  await alertError("appointments POST", err);
  await alertError("appointments POST", err);
  expect(post).toHaveBeenCalledTimes(1);
  const [, init] = post.mock.calls[0] as unknown as [string, RequestInit];
  expect(init.body).toContain("appointments POST (TypeError P2002)");
  expect(init.body).not.toContain("Maria");
});

it("stays quiet when no address is set", async () => {
  delete process.env.ERROR_WEBHOOK_URL;
  await alertError("somewhere", new Error("x"));
  expect(post).not.toHaveBeenCalled();
});
