import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, json } from "@/test/fake-supabase";
import { audit, auditRow, auditWith, latestRead } from "./audit";
import { settleLater } from "./later";
import { supabaseConfig } from "./supabase";

// Device ids, addresses and wallets below are made up for the tests.
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const HASH = "cd".repeat(32);

function request(headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/x", {
    method: "POST",
    headers: {
      "x-costsnap-device": "raw-device-id-77",
      "x-forwarded-for": "203.0.113.45",
      "x-vercel-ip-country": "ua",
      "x-costsnap-app": "CostSnap/1.1.0 (Android 16; Google sdk_gphone64_x86_64; emulator)",
      ...headers,
    },
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("audit", () => {
  it("writes nothing without Supabase", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    audit(request(), { kind: "read", data: { ok: true } });
    await settleLater();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("writes one row with salted hashes of who asked, never the raw device id or address", async () => {
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "made-up-sponsor-secret");
    const { calls } = fakeSupabase(() => new Response(null, { status: 201 }));
    audit(request(), { kind: "match", wallet: WALLET, receiptSha256: HASH, data: { sample: false, options: [] } });
    await settleLater();
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call).toMatchObject({ method: "POST", path: "/rest/v1/costsnap_audit" });
    expect(call.headers.get("prefer")).toBe("return=minimal");
    const row = call.json as Record<string, unknown>;
    expect(row).toMatchObject({
      kind: "match",
      wallet: WALLET,
      receipt_sha256: HASH,
      proof_signature: null,
      country: "UA",
      app: "CostSnap/1.1.0 (Android 16; Google sdk_gphone64_x86_64; emulator)",
      data: { sample: false, options: [] },
    });
    expect(row.device_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(row.network_hash).toMatch(/^[0-9a-f]{32}$/);
    const text = Buffer.from(call.bytes!).toString("utf8");
    expect(text).not.toContain("raw-device-id-77");
    expect(text).not.toContain("203.0.113.45");
  });

  it("keeps the device empty without a device id, cuts the app line and drops an odd country", () => {
    const row = auditRow(new Headers({ "x-costsnap-app": `A\t${"x".repeat(300)}`, "x-vercel-ip-country": "Narnia" }), { kind: "sign_in" });
    expect(row.device_hash).toBeNull();
    expect(row.network_hash).toBeNull();
    expect(row.country).toBeNull();
    expect(row.app).toHaveLength(200);
    expect(row.app!.startsWith("A x")).toBe(true);
  });

  it("replaces data far larger than any event carries by a note of its size", () => {
    const row = auditRow(new Headers(), { kind: "read", data: { blob: "x".repeat(20_000) } });
    expect(row.data).toEqual({ truncated: true, chars: expect.any(Number) });
  });

  it("never throws or blocks when the database fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeSupabase(() => new Response("down", { status: 503 }));
    expect(() => audit(request(), { kind: "attest", proofSignature: "Sig111" })).not.toThrow();
    await settleLater();
    expect(warn).toHaveBeenCalledWith("Later: audit attest failed (project.supabase.example: HTTP 503)");
  });

  it("builds an event after the answer when it needs a lookup first", async () => {
    const DEVICE = "d".repeat(32);
    const { calls } = fakeSupabase((call) =>
      call.method === "GET" ? json([{ id: 41, data: { ok: true, fields: { amount: 10 } } }]) : new Response(null, { status: 201 }),
    );
    auditWith(request(), "match", async (cfg) => ({
      kind: "match",
      receiptSha256: HASH,
      data: { read: await latestRead(cfg, HASH, { device: DEVICE, network: "n".repeat(32) }) },
    }));
    await settleLater();
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    // Only a reading from the same phone (S8).
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      select: "id,data",
      kind: "eq.read",
      receipt_sha256: `eq.${HASH}`,
      "data->>ok": "eq.true",
      device_hash: `eq.${DEVICE}`,
      order: "at.desc",
      limit: "1",
    });
    expect((calls[1]!.json as { data: unknown }).data).toEqual({ read: { id: 41, data: { ok: true, fields: { amount: 10 } } } });
  });

  it("finds no reading for a file never read here", async () => {
    fakeSupabase(() => json([]));
    expect(await latestRead(supabaseConfig()!, HASH, { device: "d".repeat(32), network: null })).toBeNull();
  });

  it("without a device id, uses only readings that had none either, from the same network; with neither, none (S8)", async () => {
    const NETWORK = "n".repeat(32);
    const { calls } = fakeSupabase(() => json([{ id: "7", data: null }]));
    expect(await latestRead(supabaseConfig()!, HASH, { device: null, network: NETWORK })).toEqual({ id: 7, data: {} });
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toMatchObject({ device_hash: "is.null", network_hash: `eq.${NETWORK}` });
    expect(await latestRead(supabaseConfig()!, HASH, { device: null, network: null })).toBeNull();
    expect(calls).toHaveLength(1);
  });
});
