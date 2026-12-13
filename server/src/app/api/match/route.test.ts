import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchResponse } from "@/lib/api";
import { MissingConfigError } from "@/lib/env";

const runMatch = vi.fn();
const defaultMatchDeps = vi.fn();
const takeLimit = vi.fn();

vi.mock("@/lib/match-service", () => ({ runMatch, defaultMatchDeps }));
vi.mock("@/lib/limits", async (importOriginal) => ({ ...(await importOriginal<object>()), takeLimit }));

const { POST } = await import("./route");

// Made-up request values.
const body = {
  wallet: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  receipt: {
    date: "2026-12-10",
    time: "21:53",
    timeZone: "Europe/Kyiv",
    amount: 2215,
    currency: "uah",
    merchant: "SAMPLE Bistro",
    unsure: ["merchant"],
  },
  receiptHash: "ab".repeat(32),
  sample: true,
};

function post(payload: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/match", {
      method: "POST",
      headers: { "content-type": "application/json", "x-costsnap-device": "device-1", ...headers },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

beforeEach(() => {
  takeLimit.mockResolvedValue({ ok: true });
  defaultMatchDeps.mockReturnValue({ fake: true });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/match", () => {
  it("answers test mode only while the server allows it", async () => {
    runMatch.mockResolvedValue({ ok: true, options: [], suggested: null } satisfies MatchResponse);
    const demo = { ...body, sample: false, demo: true };
    vi.stubEnv("ALLOW_DEMO_PAYER", "");
    const off = await post(demo);
    expect(off.status).toBe(403);
    expect(((await off.json()) as MatchResponse).ok).toBe(false);
    expect(runMatch).not.toHaveBeenCalled();
    vi.stubEnv("ALLOW_DEMO_PAYER", "1");
    const on = await post(demo);
    expect(on.status).toBe(200);
    expect(runMatch.mock.calls[0]![0]).toMatchObject({ demo: true, sample: false });
    // It searches like a wallet's own receipt: counted against that wallet.
    expect(takeLimit).toHaveBeenCalledWith("match", expect.objectContaining({ wallet: body.wallet }));
    vi.unstubAllEnvs();
  });

  it("runs the match with the checked body and returns its result", async () => {
    const result: MatchResponse = { ok: true, options: [], suggested: null };
    runMatch.mockResolvedValue(result);
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    // The sample counts apart from searches of a wallet.
    expect(takeLimit).toHaveBeenCalledWith("sample_match", { device: "device-1", ip: null, wallet: undefined });
    const [input, deps, now] = runMatch.mock.calls[0]!;
    expect(input).toEqual({ ...body, receipt: { ...body.receipt, currency: "UAH" } });
    expect(deps).toEqual({ fake: true });
    expect(typeof now).toBe("number");
    // The sample's data has a cache of its own.
    expect(defaultMatchDeps).toHaveBeenCalledWith({ sample: true });
  });

  it("stops searches of people's own receipts once the day's CoinGecko calls are used, but not the sample", async () => {
    vi.stubEnv("COINGECKO_DAILY_CALLS", "1");
    const { countCoinGeckoCall } = await import("@/lib/limits");
    countCoinGeckoCall();
    runMatch.mockResolvedValue({ ok: true, options: [], suggested: null });
    const own = await post({ ...body, sample: undefined });
    expect(own.status).toBe(429);
    expect((await own.json()).error).toMatchObject({ kind: "limit", message: expect.stringMatching(/try the sample receipt/) });
    expect(takeLimit).not.toHaveBeenCalled();
    expect((await post(body)).status).toBe(200);
    vi.unstubAllEnvs();
  });

  it("refuses bodies it does not understand without counting or matching", async () => {
    const bad = [
      "not json",
      { ...body, wallet: "0xNotBase58" },
      { ...body, receiptHash: "abc" },
      { ...body, sample: "yes" },
      { ...body, receipt: { ...body.receipt, time: "25:00" } },
      { ...body, receipt: { ...body.receipt, timeZone: "Mars/Olympus_Mons" } },
      { ...body, receipt: { ...body.receipt, amount: -5 } },
      { ...body, receipt: { ...body.receipt, currency: "US" } },
      { ...body, receipt: { ...body.receipt, unsure: ["total"] } },
      { ...body, receipt: { ...body.receipt, merchant: "x".repeat(201) } },
    ];
    for (const payload of bad) {
      const res = await post(payload);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        ok: false,
        error: { kind: "unknown", message: "The request was not understood. Go back and try again.", retryable: false },
      });
    }
    expect(takeLimit).not.toHaveBeenCalled();
    expect(runMatch).not.toHaveBeenCalled();
  });

  it("refuses a body over 16 KB unread", async () => {
    const res = await post(JSON.stringify({ ...body, padding: "x".repeat(20_000) }));
    expect(res.status).toBe(413);
    expect(takeLimit).not.toHaveBeenCalled();
  });

  it("refuses other sites' pages and bodies not sent as JSON, before counting", async () => {
    runMatch.mockResolvedValue({ ok: true, options: [], suggested: null });
    expect((await post(body, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post(body, { origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await post(body, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(body, { "content-type": "application/x-www-form-urlencoded" })).status).toBe(415);
    expect(takeLimit).not.toHaveBeenCalled();
    expect((await post(body, { "sec-fetch-site": "same-origin", "content-type": "application/json; charset=utf-8" })).status).toBe(200);
  });

  it("answers 429 with the limit error when the client is over its limit", async () => {
    const error = { kind: "limit", message: "Daily limit reached. Try again tomorrow.", retryable: false };
    takeLimit.mockResolvedValue({ ok: false, error });
    const res = await post(body);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ ok: false, error });
    expect(runMatch).not.toHaveBeenCalled();
  });

  it("answers 503 when the server is not configured", async () => {
    defaultMatchDeps.mockImplementation(() => {
      throw new MissingConfigError("COINGECKO_API_KEY");
    });
    const res = await post(body);
    expect(res.status).toBe(503);
    expect((await res.json()).error.kind).toBe("unknown");
  });

  it("maps service errors to HTTP statuses and passes the error through", async () => {
    for (const [kind, status] of [
      ["network", 502],
      ["rate_unavailable", 422],
      ["unknown", 500],
    ] as const) {
      const error = { kind, message: "m", retryable: true };
      runMatch.mockResolvedValueOnce({ ok: false, error });
      const res = await post(body);
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ ok: false, error });
    }
  });

  it("accepts a receipt without a time and without the sample flag", async () => {
    runMatch.mockResolvedValue({ ok: true, options: [], suggested: null });
    const { sample: _sample, ...rest } = body;
    void _sample;
    const res = await post({ ...rest, receipt: { ...body.receipt, time: null, merchant: null } });
    expect(res.status).toBe(200);
    expect(runMatch.mock.calls[0]![0].sample).toBeUndefined();
    // A search of a wallet counts against that wallet too.
    expect(takeLimit).toHaveBeenCalledWith("match", { device: "device-1", ip: null, wallet: body.wallet });
  });
});
