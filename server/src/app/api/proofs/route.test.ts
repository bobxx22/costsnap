import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attestationText } from "@/lib/attestation";
import { createSession } from "@/lib/session";
import { fakeSupabase, json } from "@/test/fake-supabase";
import { POST } from "./route";

// Made-up wallet, secret, proof and rows.
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SECRET = "made-up-sponsor-secret";
const HASH = "ab".repeat(32);
const TEXT = attestationText({
  signer: WALLET,
  receiptHash: HASH,
  receipt: { amount: 100, currency: "EUR", date: "2026-12-08", time: "11:02", timeZone: "Europe/Lisbon" },
  payment: {
    signature: "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU",
    payer: WALLET,
    amount: 111.2,
    symbol: "USDC",
    time: "2026-12-08T11:04:00Z",
  },
  rate: { fiat: 0.9, currency: "EUR", usd: 1, granularity: "hourly", at: "2026-12-08T11:00:00Z", source: "CoinGecko hourly price" },
  fx: { usdToFiat: 0.9, at: "2026-12-08T11:00:00Z", source: "CoinGecko" },
  value: 100.08,
  sample: false,
  issuedAt: "2026-12-08T11:10:00Z",
});

function post(session: string | null, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/proofs", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-costsnap-device": "proofs-device",
        ...(session ? { authorization: `Bearer ${session}` } : {}),
        ...headers,
      },
      body: "{}",
    }),
  );
}

beforeEach(() => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/proofs", () => {
  it("lists the signed-in wallet's proofs only, with the files it holds", async () => {
    let holder = true;
    const { calls } = fakeSupabase((call) => {
      if (call.path === "/rest/v1/costsnap_proofs") {
        return json([
          {
            signature: "ProofSig111",
            signer: WALLET,
            receipt_sha256: HASH,
            payment_signature: null,
            sample: false,
            network: "mainnet",
            text: TEXT,
            fields: null,
            valuation: null,
            written_at: "2026-12-08T11:11:00+00:00",
            telegram_sent_at: null,
          },
        ]);
      }
      if (call.path === "/rest/v1/costsnap_receipt_files") return json([{ sha256: HASH, bytes: 10, content_type: "image/jpeg" }]);
      if (call.path === "/rest/v1/costsnap_receipt_holders") {
        // The file is held for this wallet only when its own upload of it was checked.
        return json(call.url.searchParams.get("wallet") === `eq.${WALLET}` && holder ? [{ sha256: HASH, wallet: WALLET, verified_at: "2026-12-08T11:09:00Z" }] : []);
      }
      return undefined;
    });
    const res = await post(createSession(WALLET, SECRET).session);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: true; proofs: Array<Record<string, unknown>> };
    expect(body.proofs).toHaveLength(1);
    expect(body.proofs[0]).toMatchObject({
      id: "ProofSig111",
      verifyUrl: "https://proofs.example/p/ProofSig111",
      receiptHash: HASH,
      signer: WALLET,
      fileStored: true,
      valuation: { receipt: { amount: 100, currency: "EUR", merchant: null }, valueInReceiptCurrency: 100.08 },
    });
    expect(calls[0]!.url.searchParams.get("signer")).toBe(`eq.${WALLET}`);

    // A stored file the wallet never uploaded itself is not its file.
    holder = false;
    const again = (await (await post(createSession(WALLET, SECRET).session)).json()) as { proofs: Array<Record<string, unknown>> };
    expect(again.proofs[0]).toMatchObject({ id: "ProofSig111", fileStored: false });
  });

  it("answers an empty list without Supabase, and 503 when the database cannot be read", async () => {
    const { session } = createSession(WALLET, SECRET);
    expect(await (await post(session)).json()).toEqual({ ok: true, proofs: [] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeSupabase(() => new Response("down", { status: 503 }));
    const res = await post(session);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatchObject({ kind: "network", retryable: true });
  });

  it("answers 401 without a valid session", async () => {
    const res = await post(createSession(WALLET, "another-secret").session);
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("session_expired");
  });
});
