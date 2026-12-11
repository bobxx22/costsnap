import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReaderClient } from "@/lib/read-receipt";

// The receipt answer below is made up for the tests.

const reply = vi.hoisted(() => ({ text: "" }));

vi.mock("@/lib/read-receipt", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/read-receipt")>();
  const client: ReaderClient = {
    messages: {
      create: async () =>
        ({
          content: [{ type: "text", text: reply.text, citations: null }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1600, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, cache_creation: null },
        }) as unknown as Anthropic.Message,
    },
  };
  return { ...original, readDepsFromEnv: () => ({ client }) };
});

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString("base64");
const ANSWER = {
  is_receipt: true,
  date: "2026-12-10",
  date_as_printed: "10.12.2026",
  time: "21:53",
  time_as_printed: "21:53",
  total: "346.50",
  total_as_printed: "346.50",
  currency: "UAH",
  currency_as_printed: "UAH",
  merchant: "SAMPLE Kavarnia",
  unsure: [],
};

async function route() {
  vi.resetModules();
  return import("./route");
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/read", {
    method: "POST",
    headers: { "content-type": "application/json", "x-costsnap-device": "device-test", "x-forwarded-for": "203.0.113.5", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  for (const name of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "AI_BUDGET_DAILY_USD"]) vi.stubEnv(name, "");
  reply.text = JSON.stringify(ANSWER);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/read", () => {
  it("returns the fields, not cached", async () => {
    const { POST } = await route();
    const res = await POST(post({ mime: "image/jpeg", data: JPEG, timeZone: "Europe/Kyiv" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: true,
      fields: {
        date: "2026-12-10",
        time: "21:53",
        timeZone: "Europe/Kyiv",
        amount: 346.5,
        currency: "UAH",
        merchant: "SAMPLE Kavarnia",
        unsure: [],
      },
    });
  });

  it("refuses bad requests and files it cannot read before counting them", async () => {
    const { POST } = await route();
    expect((await POST(post("{not json"))).status).toBe(400);
    expect((await POST(post({ mime: "image/jpeg", data: JPEG }))).status).toBe(400);
    expect((await POST(post({ mime: "image/jpeg", data: JPEG, timeZone: "Nowhere/City" }))).status).toBe(400);
    const gif = Buffer.from("GIF89a\x01\x00\x01\x00").toString("base64");
    const res = await POST(post({ mime: "image/gif", data: gif, timeZone: "Europe/Kyiv" }));
    expect(res.status).toBe(415);
    expect(await res.json()).toMatchObject({ ok: false, error: { kind: "unreadable_receipt" } });
  });

  it("refuses a body over the size limit without reading it all", async () => {
    const { POST } = await route();
    const huge = "A".repeat(7 * 1024 * 1024);
    const res = await POST(post({ mime: "image/jpeg", data: huge, timeZone: "Europe/Kyiv" }));
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ ok: false, error: { kind: "unreadable_receipt" } });
  });

  it("stops at the device limit", async () => {
    const { POST } = await route();
    for (let i = 0; i < 30; i++) {
      expect((await POST(post({ mime: "image/jpeg", data: JPEG, timeZone: "Europe/Kyiv" }))).status).toBe(200);
    }
    const res = await POST(post({ mime: "image/jpeg", data: JPEG, timeZone: "Europe/Kyiv" }));
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ ok: false, error: { kind: "limit", retryable: false } });
  });

  it("pauses reading once the day's budget is spent", async () => {
    vi.stubEnv("AI_BUDGET_DAILY_USD", "0.0005");
    const { POST } = await route();
    // One reading here costs (1600 x 0.1 + 200 x 0.5) / 1e6 = $0.00026.
    expect((await POST(post({ mime: "image/jpeg", data: JPEG, timeZone: "Europe/Kyiv" }))).status).toBe(200);
    expect((await POST(post({ mime: "image/jpeg", data: JPEG, timeZone: "Europe/Kyiv" }))).status).toBe(200);
    const res = await POST(post({ mime: "image/jpeg", data: JPEG, timeZone: "Europe/Kyiv" }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, error: { kind: "limit" } });
  });

  it("refuses a browser request from another site", async () => {
    const { POST } = await route();
    const body = { mime: "image/jpeg", data: JPEG, timeZone: "Europe/Kyiv" };
    expect((await POST(post(body, { "sec-fetch-site": "cross-site" }))).status).toBe(403);
    expect((await POST(post(body, { origin: "https://elsewhere.example" }))).status).toBe(403);
    expect((await POST(post(body, { "sec-fetch-site": "same-origin" }))).status).toBe(200);
  });

  it("passes on a reading failure as a user-facing error", async () => {
    reply.text = JSON.stringify({ ...ANSWER, is_receipt: false });
    const { POST } = await route();
    const res = await POST(post({ mime: "image/jpeg", data: JPEG, timeZone: "Europe/Kyiv" }));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ ok: false, error: { kind: "unreadable_receipt", retryable: false } });
    expect(console.warn).toHaveBeenCalledWith("read: not_a_receipt");
  });
});
