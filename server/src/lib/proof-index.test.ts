import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, json, type FakeCall } from "@/test/fake-supabase";
import type { MatchOption } from "./api";
import { attestationText, parseAttestationText, type AttestationFields } from "./attestation";
import type { Valuation } from "./contract";
import { MAX_PROOFS, proofFromRow, proofRow, proofsOf, recordProof, savePrepared, textSha256, valuationFromText, type ProofRow } from "./proof-index";
import { SAMPLE } from "./sample";
import { supabaseConfig } from "./supabase";

// Made-up proof fields; wallets, signatures and hashes are invented.
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const PAYMENT = "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU";
const HASH = "9f2c4e7a1b3d5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f7";

const fields: AttestationFields = {
  signer: WALLET,
  receiptHash: HASH,
  receipt: { amount: 1840, currency: "UAH", date: "2026-12-10", time: "21:14", timeZone: "Europe/Kyiv" },
  payment: { signature: PAYMENT, payer: WALLET, amount: 44.37, symbol: "USDC", time: "2026-12-10T19:17:42Z" },
  rate: { fiat: 41.49, currency: "UAH", usd: 0.9998, granularity: "5m", at: "2026-12-10T19:15:00Z", source: "CoinGecko 5-minute price" },
  fx: { usdToFiat: 41.4983, at: "2026-12-10T19:15:00Z", source: "CoinGecko" },
  value: 1840.91,
  sample: false,
  issuedAt: "2026-12-10T19:30:00Z",
};
const TEXT = attestationText(fields);
const PARSED = parseAttestationText(TEXT)!;

const valuation: Valuation = {
  receipt: { date: "2026-12-10", time: "21:14", timeZone: "Europe/Kyiv", amount: 1840, currency: "UAH", merchant: "SAMPLE Kavarnia", unsure: [] },
  payment: {
    signature: PAYMENT,
    time: "2026-12-10T19:17:42Z",
    token: { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", logoUrl: null },
    amount: 44.37,
    to: "Shop11111111111111111111111111111111111111",
    explorerUrl: `https://explorer.solana.com/tx/${PAYMENT}`,
  },
  rate: {
    token: { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", logoUrl: null },
    usd: 0.9998,
    fiat: 41.49,
    currency: "UAH",
    at: "2026-12-10T19:15:00Z",
    granularity: "5m",
    source: "CoinGecko 5-minute price",
    fx: { usdToFiat: 41.4983, at: "2026-12-10T19:15:00Z", source: "CoinGecko" },
  },
  valueInReceiptCurrency: 1840.91,
  gapToReceipt: -0.91,
  ifBookedAt: { dayAverage: 1838.2, today: 1851 },
};

beforeEach(() => {
  vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("prepared texts", () => {
  it("keeps the fields and valuation behind each option, by the SHA-256 of its text", async () => {
    const { calls } = fakeSupabase(() => new Response(null, { status: 201 }));
    const option: MatchOption = {
      candidate: { payment: valuation.payment, score: 1, reasons: [] },
      valuation,
      attestation: { message: TEXT, token: "seal" },
    };
    await savePrepared(supabaseConfig()!, WALLET, [option]);
    expect(calls[0]).toMatchObject({ method: "POST", path: "/rest/v1/costsnap_prepared" });
    expect(calls[0]!.url.searchParams.get("on_conflict")).toBe("text_sha256");
    expect(calls[0]!.headers.get("prefer")).toBe("return=minimal,resolution=ignore-duplicates");
    expect(calls[0]!.json).toEqual([{ text_sha256: textSha256(TEXT), wallet: WALLET, receipt_sha256: HASH, fields: valuation.receipt, valuation }]);
    await savePrepared(supabaseConfig()!, WALLET, []);
    expect(calls).toHaveLength(1);
  });
});

describe("filing a written proof", () => {
  function db(prepared: unknown[]) {
    return fakeSupabase((call: FakeCall) => {
      if (call.path === "/rest/v1/costsnap_prepared") return json(prepared);
      if (call.path === "/rest/v1/costsnap_proofs") return new Response(null, { status: 201 });
      return undefined;
    });
  }

  it("files it with the fields and valuation prepared for its exact text", async () => {
    const { calls } = db([{ fields: valuation.receipt, valuation }]);
    await recordProof(supabaseConfig()!, { signature: "ProofSig111", text: TEXT, parsed: PARSED, network: "mainnet" });
    expect(calls[0]!.url.searchParams.get("text_sha256")).toBe(`eq.${textSha256(TEXT)}`);
    const upsert = calls[1]!;
    expect(upsert.url.searchParams.get("on_conflict")).toBe("signature");
    expect(upsert.headers.get("prefer")).toBe("return=minimal,resolution=merge-duplicates");
    expect(upsert.json).toEqual({
      signature: "ProofSig111",
      kind: "receipt",
      signer: WALLET,
      receipt_sha256: HASH,
      payment_signature: PAYMENT,
      sample: false,
      network: "mainnet",
      text: TEXT,
      fields: valuation.receipt,
      valuation,
    });
  });

  it("files it without them when they are gone, and never wipes them on a later run", async () => {
    const { calls } = db([]);
    await recordProof(supabaseConfig()!, { signature: "ProofSig111", text: TEXT, parsed: PARSED, network: "devnet" });
    const row = calls[1]!.json as Record<string, unknown>;
    expect(row).not.toHaveProperty("fields");
    expect(row).not.toHaveProperty("valuation");
    expect(row.network).toBe("devnet");
  });
});

describe("listing proofs", () => {
  const row = (over: Partial<ProofRow> = {}): ProofRow => ({
    signature: "ProofSig111",
    signer: WALLET,
    receipt_sha256: HASH,
    payment_signature: PAYMENT,
    sample: false,
    network: "mainnet",
    text: TEXT,
    fields: valuation.receipt,
    valuation,
    written_at: "2026-12-10T19:31:02.123456+00:00",
    telegram_sent_at: null,
    ...over,
  });

  it("gives the contract's Proof, newest first, with the signer and whether the file is held", async () => {
    const { calls } = fakeSupabase((call) => {
      if (call.path === "/rest/v1/costsnap_proofs") {
        return json([row(), row({ signature: "ProofSig222", receipt_sha256: SAMPLE.receiptHash, valuation: null, fields: null })]);
      }
      if (call.path === "/rest/v1/costsnap_receipt_files") return json([]);
      if (call.path === "/rest/v1/costsnap_receipt_holders") return json([]);
      return undefined;
    });
    const proofs = await proofsOf(supabaseConfig()!, WALLET);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toMatchObject({ signer: `eq.${WALLET}`, order: "written_at.desc", limit: String(MAX_PROOFS) });
    // Only real receipt hashes are looked up, and only as held by this wallet, confirmed: the sample file is public.
    const holders = calls.find((c) => c.path === "/rest/v1/costsnap_receipt_holders")!;
    expect(Object.fromEntries(holders.url.searchParams)).toMatchObject({ wallet: `eq.${WALLET}`, sha256: `in.(${HASH})`, confirmed: "is.true" });
    expect(calls.find((c) => c.path === "/rest/v1/costsnap_receipt_files")!.url.searchParams.get("sha256")).toBe(`in.(${HASH})`);
    expect(proofs[0]).toEqual({
      id: "ProofSig111",
      signature: "ProofSig111",
      network: "mainnet",
      verifyUrl: "https://proofs.example/p/ProofSig111",
      createdAt: "2026-12-10T19:31:02.123Z",
      receiptHash: HASH,
      valuation,
      signer: WALLET,
      fileStored: false,
    });
    // The sample's file is public, not kept: the server says so as the app does (R4).
    expect(proofs[1]).toMatchObject({ id: "ProofSig222", fileStored: false });
    // Without the prepared valuation, the numbers come from the text itself.
    expect(proofs[1]!.valuation).toEqual(valuationFromText(PARSED));
  });

  it("marks a proof whose file the server holds, and never a sample's (R4)", () => {
    expect(proofFromRow(row(), new Set([HASH]))?.fileStored).toBe(true);
    expect(proofFromRow(row(), new Set())?.fileStored).toBe(false);
    expect(proofFromRow(row({ receipt_sha256: SAMPLE.receiptHash }), new Set())?.fileStored).toBe(false);
    expect(proofFromRow(row({ text: "not a proof" }), new Set())).toBeNull();
  });

  it("rebuilds a valuation from the text without guessing what it does not say", () => {
    const v = valuationFromText(PARSED, { merchant: "SAMPLE Kavarnia" });
    expect(v.receipt).toEqual({ date: "2026-12-10", time: "21:14", timeZone: "Europe/Kyiv", amount: 1840, currency: "UAH", merchant: "SAMPLE Kavarnia", unsure: [] });
    expect(v.payment).toMatchObject({ signature: PAYMENT, amount: 44.37, to: "", token: { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } });
    expect(v.rate).toMatchObject({ usd: 0.9998, fiat: 41.49, granularity: "5m", fx: { usdToFiat: 41.4983 } });
    expect(v.valueInReceiptCurrency).toBe(1840.91);
    expect(v.gapToReceipt).toBe(-0.91);
    expect(v.ifBookedAt).toEqual({ dayAverage: null, today: null });
    expect(valuationFromText(PARSED).receipt.merchant).toBeNull();
  });

  it("finds one proof by its signature", async () => {
    const { calls } = fakeSupabase(() => json([row()]));
    expect(await proofRow(supabaseConfig()!, "ProofSig111")).toMatchObject({ signer: WALLET });
    expect(calls[0]!.url.searchParams.get("signature")).toBe("eq.ProofSig111");
    fakeSupabase(() => json([]));
    expect(await proofRow(supabaseConfig()!, "Unknown111")).toBeNull();
  });
});
