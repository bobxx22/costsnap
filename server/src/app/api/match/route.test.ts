import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchOption, MatchResponse } from "@/lib/api";
import { MissingConfigError } from "@/lib/env";
import { settleLater } from "@/lib/later";
import { fakeSupabase, json, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";

const runMatch = vi.fn();
const defaultMatchDeps = vi.fn();
const takeLimit = vi.fn();

vi.mock("@/lib/match-service", () => ({ runMatch, defaultMatchDeps }));
vi.mock("@/lib/limits", async (importOriginal) => ({ ...(await importOriginal<object>()), takeLimit }));

const { POST } = await import("./route");
const { clientHashes, clientKey } = await import("@/lib/limits");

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
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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

  it("refuses a pasted transaction signature together with the sample, before counting or matching (S3)", async () => {
    const pasted = "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU";
    const res = await post({ ...body, paymentSignature: pasted });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      ok: false,
      error: { kind: "unknown", message: "The request was not understood. Go back and try again.", retryable: false },
    });
    expect(takeLimit).not.toHaveBeenCalled();
    expect(runMatch).not.toHaveBeenCalled();
    expect(defaultMatchDeps).not.toHaveBeenCalled();
  });

  it("counts a lookup by signature as a search, with the CoinGecko calls counted (S3)", async () => {
    runMatch.mockResolvedValue({ ok: true, options: [], suggested: null });
    const pasted = "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU";
    expect((await post({ ...body, sample: undefined, paymentSignature: pasted })).status).toBe(200);
    expect(takeLimit).toHaveBeenCalledWith("match", expect.objectContaining({ wallet: body.wallet }));
    expect(defaultMatchDeps).toHaveBeenCalledWith({ sample: false });
    // Once the day's CoinGecko calls are used, it stops like any search of a person's own receipt.
    vi.stubEnv("COINGECKO_DAILY_CALLS", "1");
    const { countCoinGeckoCall } = await import("@/lib/limits");
    countCoinGeckoCall();
    expect((await post({ ...body, sample: false, paymentSignature: pasted })).status).toBe(429);
    vi.unstubAllEnvs();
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


describe("POST /api/match: what is kept and logged", () => {
  const own = { ...body, sample: undefined, receiptHash: "AB".repeat(32) };
  const option = (signature: string, message: string): MatchOption => ({
    candidate: {
      payment: {
        signature,
        time: "2026-12-10T19:56:00Z",
        token: { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", logoUrl: null },
        amount: 49.02,
        to: "Shop11111111111111111111111111111111111111",
        explorerUrl: `https://explorer.solana.com/tx/${signature}`,
      },
      score: 0.97,
      reasons: ["3 min after the receipt time"],
    },
    valuation: { receipt: { ...body.receipt, currency: "UAH" } } as MatchOption["valuation"],
    attestation: { message, token: "seal" },
  });
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");

  function project(read: unknown[]) {
    return fakeSupabase((call: FakeCall) => {
      if (call.method === "GET" && call.path === "/rest/v1/costsnap_audit") return json(read);
      if (call.method === "POST") return new Response(null, { status: 201 });
      return undefined;
    });
  }

  it("keeps each offered text's fields and valuation, and logs what was offered and what the person changed", async () => {
    const { calls } = project([{ id: 12, data: { ok: true, fields: { ...body.receipt, currency: "UAH", amount: 2251, merchant: "SAMPLE Bistr0" } } }]);
    runMatch.mockResolvedValue({ ok: true, options: [option("SigA", "text A"), option("SigB", "text B")], suggested: "SigA" });
    expect((await post(own)).status).toBe(200);
    await settleLater();

    const prepared = calls.find((c) => c.path === "/rest/v1/costsnap_prepared")!;
    expect(prepared.url.searchParams.get("on_conflict")).toBe("text_sha256");
    expect(prepared.json).toEqual([
      { text_sha256: sha("text A"), wallet: body.wallet, receipt_sha256: null, fields: { ...body.receipt, currency: "UAH" }, valuation: { receipt: { ...body.receipt, currency: "UAH" } } },
      { text_sha256: sha("text B"), wallet: body.wallet, receipt_sha256: null, fields: { ...body.receipt, currency: "UAH" }, valuation: { receipt: { ...body.receipt, currency: "UAH" } } },
    ]);

    const read = calls.find((c) => c.method === "GET")!;
    expect(read.url.searchParams.get("receipt_sha256")).toBe(`eq.${"ab".repeat(32)}`);
    // This phone's own reading only (S8).
    expect(read.url.searchParams.get("device_hash")).toBe(`eq.${clientHashes({ device: "device-1", ip: null }).device}`);
    const logged = calls.find((c) => c.method === "POST" && c.path === "/rest/v1/costsnap_audit")!.json;
    expect(logged).toMatchObject({
      kind: "match",
      wallet: body.wallet,
      receipt_sha256: "ab".repeat(32),
      data: {
        fields: { ...body.receipt, currency: "UAH" },
        edited: { amount: { before: 2251, after: 2215 }, merchant: { before: "SAMPLE Bistr0", after: "SAMPLE Bistro" } },
        readId: 12,
        sample: false,
        demo: false,
        paymentSignature: null,
        options: [
          { payment: "SigA", token: "USDC", amount: 49.02, score: 0.97, textSha256: sha("text A") },
          { payment: "SigB", token: "USDC", amount: 49.02, score: 0.97, textSha256: sha("text B") },
        ],
        suggested: "SigA",
      },
    });
    expect((logged as { data: object }).data).not.toHaveProperty("errorKind");
  });

  it("logs a failed search with its error kind and an unknown edit when the receipt was never read here", async () => {
    const { calls } = project([]);
    runMatch.mockResolvedValue({ ok: false, error: { kind: "no_payments", message: "m", retryable: false } });
    expect((await post(own)).status).toBe(404);
    await settleLater();
    expect(calls.some((c) => c.path === "/rest/v1/costsnap_prepared")).toBe(false);
    const logged = calls.find((c) => c.method === "POST" && c.path === "/rest/v1/costsnap_audit")!.json;
    expect(logged).toMatchObject({ kind: "match", data: { edited: null, readId: null, options: [], suggested: null, errorKind: "no_payments" } });
  });

  it("compares the fields with this phone's own reading, never another phone's reading of the same file (S8)", async () => {
    const db = new FakeTables();
    const { calls } = fakeSupabase(db.handle);
    const hashOf = (device: string) => clientHashes(clientKey(new Headers({ "x-costsnap-device": device }))).device;
    const read = (id: number, device: string, fields: object, at: string) =>
      db.put("costsnap_audit", { id, kind: "read", receipt_sha256: "ab".repeat(32), device_hash: hashOf(device), network_hash: null, data: { ok: true, fields }, at });
    const asRead = { ...body.receipt, currency: "UAH" };
    read(101, "phone-a", asRead, "2026-12-14T10:00:00Z");
    // Another phone read the same bytes later, with its own time zone.
    read(102, "phone-b", { ...asRead, timeZone: "Europe/Berlin" }, "2026-12-14T10:05:00Z");
    const ownId = 101;
    runMatch.mockResolvedValue({ ok: true, options: [], suggested: null });

    expect((await post(own, { "x-costsnap-device": "phone-a" })).status).toBe(200);
    await settleLater();
    const logged = () => calls.filter((c) => c.method === "POST" && c.path === "/rest/v1/costsnap_audit").map((c) => (c.json as { data: Record<string, unknown> }).data);
    expect(logged()[0]).toMatchObject({ edited: {}, readId: ownId });

    // A phone that never read the file has nothing to compare with.
    expect((await post(own, { "x-costsnap-device": "phone-c" })).status).toBe(200);
    await settleLater();
    expect(logged()[1]).toMatchObject({ edited: null, readId: null });
  });

  it("passes a pasted transaction signature on, and refuses one that cannot be a signature", async () => {
    project([]);
    runMatch.mockResolvedValue({ ok: true, options: [], suggested: null });
    const pasted = "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU";
    expect((await post({ ...own, paymentSignature: pasted })).status).toBe(200);
    expect(runMatch.mock.calls[0]![0]).toMatchObject({ paymentSignature: pasted });
    for (const bad of ["short", `${pasted}0`, "x".repeat(91)]) expect((await post({ ...own, paymentSignature: bad })).status).toBe(400);
    expect(runMatch).toHaveBeenCalledTimes(1);
  });

  it("keeps and logs nothing without Supabase", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    runMatch.mockResolvedValue({ ok: true, options: [option("SigA", "text A")], suggested: "SigA" });
    expect((await post(own)).status).toBe(200);
    await settleLater();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
