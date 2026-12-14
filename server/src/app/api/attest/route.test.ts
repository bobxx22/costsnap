import { generateKeyPairSync } from "node:crypto";
import { generateKeyPairSigner, signBytes } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attestationText, isoSeconds, sealText, type AttestationFields } from "@/lib/attestation";
import { settleLater } from "@/lib/later";
import { heldFile } from "@/lib/receipt-store";
import { SAMPLE } from "@/lib/sample";
import { supabaseConfig } from "@/lib/supabase";
import { textSha256 } from "@/lib/proof-index";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { startFakeTelegram, type FakeTelegram } from "@/test/fake-telegram";

const takeLimit = vi.fn();
const writeAttestation = vi.fn();
const sponsorProofCandidates = vi.fn();
const paidBySponsor = vi.fn();
const feePayerKnown = vi.fn();
const settlePendingProof = vi.fn();
const unfundedRecently = vi.fn();
const noteUnfunded = vi.fn();
const refundLimit = vi.fn();

vi.mock("@/lib/limits", async (importOriginal) => ({ ...(await importOriginal<object>()), takeLimit, refundLimit }));
vi.mock("@/lib/attestation-tx", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  writeAttestation,
  sponsorProofCandidates,
  paidBySponsor,
  feePayerKnown,
  settlePendingProof,
  unfundedRecently,
  noteUnfunded,
}));

const { POST } = await import("./route");
const { AttestationSendError } = await import("@/lib/attestation-tx");

/** Proof-like transactions of today that mention the sponsor, as sponsorProofCandidates returns them. */
function candidates(count: number, text = "CostSnap proof v1\nsomeone else's text") {
  // A sample proof's text has a "sample:" line; the default text is a proof of someone's own receipt. All are of
  // today (UTC), also just after midnight.
  const nowSec = Math.floor(Date.now() / 1000);
  const dayStartSec = nowSec - (nowSec % 86_400);
  return Array.from({ length: count }, (_, i) => ({ signature: `Candidate${i}`, blockTimeSec: Math.max(dayStartSec, nowSec - i), text }));
}

/** A throwaway sponsor key in the JSON-array form the server accepts. */
function newSponsorSecret(): string {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const secret = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return JSON.stringify([...secret, ...pub]);
}

const SECRET = newSponsorSecret();

// Made-up proof fields; the payment signature is invented.
const fields: Omit<AttestationFields, "signer" | "issuedAt"> = {
  receiptHash: "9f2c4e7a1b3d5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f7",
  receipt: { amount: 1840, currency: "uah", date: "2026-12-10", time: "21:14", timeZone: "Europe/Kyiv" },
  payment: {
    signature: "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU",
    payer: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    amount: 44.37,
    symbol: "USDC",
    time: "2026-12-10T19:17:42.000Z",
  },
  rate: { fiat: 41.49, currency: "UAH", usd: 0.9998, granularity: "5m", at: "2026-12-10T19:15:00Z", source: "CoinGecko" },
  fx: { usdToFiat: 41.4983, at: "2026-12-10T19:15:00Z", source: "CoinGecko" },
  value: 1840.91,
  sample: false,
};

/** A request body as the app sends it: a sealed text, signed by a fresh wallet. */
async function signedBody(opts: { sample?: boolean; token?: string; receiptHash?: string } = {}) {
  const wallet = await generateKeyPairSigner();
  const message = attestationText({
    ...fields,
    ...(opts.receiptHash ? { receiptHash: opts.receiptHash } : {}),
    signer: wallet.address,
    payment: { ...fields.payment, payer: opts.sample ? "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS" : wallet.address },
    sample: opts.sample ?? false,
    issuedAt: isoSeconds(Date.now()),
  });
  const signature = await signBytes(wallet.keyPair.privateKey, new TextEncoder().encode(message));
  return {
    wallet: wallet.address,
    message,
    token: opts.token ?? sealText(message, SECRET),
    signature: Buffer.from(signature).toString("base64"),
  };
}

/** Each test has a phone of its own: this instance answers 30 proof requests a minute per phone. */
let deviceNo = 0;
const device = () => `attest-device-${deviceNo}`;

function post(payload: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/attest", {
      method: "POST",
      headers: { "content-type": "application/json", "x-costsnap-device": device(), ...headers },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

let written = 0;

beforeEach(() => {
  deviceNo++;
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  vi.stubEnv("SOLANA_RPC_URL", "http://127.0.0.1:1");
  vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
  vi.stubEnv("ATTEST_DAILY_LIMIT", "");
  vi.stubEnv("SAMPLE_ATTEST_DAILY_LIMIT", "");
  takeLimit.mockResolvedValue({ ok: true });
  sponsorProofCandidates.mockResolvedValue([]);
  paidBySponsor.mockResolvedValue(true);
  feePayerKnown.mockReturnValue(false);
  unfundedRecently.mockReturnValue(false);
  writeAttestation.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    written++;
    return `Proof${written}Signature1111111111111111111111111111111111111111111111111111111111`;
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST /api/attest", () => {
  it("writes a sealed, signed text and links its proof page", async () => {
    const res = await post(await signedBody());
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, network: "mainnet" });
    expect(json.verifyUrl).toBe(`https://proofs.example/p/${json.signature}`);
    expect(takeLimit).toHaveBeenCalledWith("attest", expect.objectContaining({ device: device() }));
  });

  it("counts and writes the same text once when two requests arrive together", async () => {
    const body = await signedBody();
    const [a, b] = await Promise.all([post(body), post(body)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect((await a.json()).signature).toBe((await b.json()).signature);
    expect(takeLimit).toHaveBeenCalledTimes(1);
    expect(writeAttestation).toHaveBeenCalledTimes(1);
  });

  it("counts a sample proof against the sample's own quota", async () => {
    const body = await signedBody({ sample: true });
    expect((await post(body)).status).toBe(200);
    expect(takeLimit).toHaveBeenCalledWith("sample_attest", expect.objectContaining({ wallet: body.wallet }));
  });

  it("stops once the sponsor has paid for the day's proofs on chain", async () => {
    sponsorProofCandidates.mockResolvedValue(candidates(300));
    feePayerKnown.mockReturnValue(true);
    const res = await post(await signedBody());
    expect(res.status).toBe(429);
    expect((await res.json()).error.message).toMatch(/Today's limit of proofs/);
    expect(writeAttestation).not.toHaveBeenCalled();
    // Read back to the start of the UTC day at least.
    const [, , sinceSec] = sponsorProofCandidates.mock.calls[0]!;
    const nowSec = Math.floor(Date.now() / 1000);
    expect(sinceSec).toBeLessThanOrEqual(nowSec - (nowSec % 86_400));
  });

  it("counts sample proofs and proofs of people's own receipts apart", async () => {
    const sampleText = "CostSnap proof v1\nsample: demo receipt; public payment by X, not by the signer";
    // A day full of sample proofs does not stop a proof of someone's own receipt...
    sponsorProofCandidates.mockResolvedValue(candidates(150, sampleText));
    feePayerKnown.mockReturnValue(true);
    expect((await post(await signedBody())).status).toBe(200);
    // ...but it does stop another sample proof.
    const res = await post(await signedBody({ sample: true }));
    expect(res.status).toBe(429);
    expect((await res.json()).error.message).toMatch(/Today's limit of proofs/);
  });

  it("does not count transactions in the proof format that the sponsor did not pay for", async () => {
    sponsorProofCandidates.mockResolvedValue(candidates(300));
    paidBySponsor.mockResolvedValue(false);
    feePayerKnown.mockReturnValue(true);
    expect((await post(await signedBody())).status).toBe(200);
    expect(writeAttestation).toHaveBeenCalledTimes(1);
  });

  it("checks who paid only when the candidates could fill the day", async () => {
    sponsorProofCandidates.mockResolvedValue(candidates(299));
    expect((await post(await signedBody())).status).toBe(200);
    expect(paidBySponsor).not.toHaveBeenCalled();
  });

  it("reads at most 100 new payers per request, so a flood of copies fails open instead of slowing it", async () => {
    sponsorProofCandidates.mockResolvedValue(candidates(1000));
    expect((await post(await signedBody())).status).toBe(200);
    expect(paidBySponsor).toHaveBeenCalledTimes(100);
    expect(writeAttestation).toHaveBeenCalledTimes(1);
  });

  it("returns the proof already on chain for the same text instead of writing it again", async () => {
    const body = await signedBody();
    sponsorProofCandidates.mockResolvedValue([...candidates(3), { signature: "AlreadyWritten1111", blockTimeSec: null, text: body.message }]);
    const res = await post(body);
    expect(res.status).toBe(200);
    expect((await res.json()).signature).toBe("AlreadyWritten1111");
    expect(writeAttestation).not.toHaveBeenCalled();
    expect(paidBySponsor).toHaveBeenCalledWith(expect.anything(), "AlreadyWritten1111", expect.any(String));
    // Nothing was spent, so the request does not count.
    expect(refundLimit).toHaveBeenCalledWith("attest", expect.objectContaining({ wallet: body.wallet }));
  });

  it("writes again when the only copy of the text on chain was paid by someone else", async () => {
    const body = await signedBody();
    sponsorProofCandidates.mockResolvedValue([{ signature: "CopiedByOthers111", blockTimeSec: null, text: body.message }]);
    paidBySponsor.mockResolvedValue(false);
    const res = await post(body);
    expect(res.status).toBe(200);
    expect((await res.json()).signature).not.toBe("CopiedByOthers111");
    expect(writeAttestation).toHaveBeenCalledTimes(1);
  });

  it("writes when the proofs on chain cannot be read", async () => {
    sponsorProofCandidates.mockRejectedValue(new Error("rpc down"));
    expect((await post(await signedBody())).status).toBe(200);
    expect(writeAttestation).toHaveBeenCalledTimes(1);
  });

  it("after a send it stopped waiting for, waits for that transaction on a retry instead of sending another", async () => {
    const body = await signedBody();
    const pending = { signature: "PendingProof1111", lastValidBlockHeight: 1000n };
    writeAttestation.mockRejectedValueOnce(new AttestationSendError("not confirmed in time", "unconfirmed", pending));
    const first = await post(body);
    expect(first.status).toBe(504);
    expect((await first.json()).error).toMatchObject({ kind: "network", retryable: true });

    // Still in flight: asked to wait again, nothing new is counted or sent.
    settlePendingProof.mockRejectedValueOnce(new AttestationSendError("may still land", "unconfirmed", pending));
    expect((await post(body)).status).toBe(504);
    // Landed: that transaction is the proof.
    settlePendingProof.mockResolvedValueOnce(pending.signature);
    const third = await post(body);
    expect(third.status).toBe(200);
    expect((await third.json()).signature).toBe(pending.signature);
    expect(writeAttestation).toHaveBeenCalledTimes(1);
    expect(takeLimit).toHaveBeenCalledTimes(1);
  });

  it("sends again once the earlier transaction can no longer land", async () => {
    const body = await signedBody();
    const pending = { signature: "PendingProof2222", lastValidBlockHeight: 1000n };
    writeAttestation.mockRejectedValueOnce(new AttestationSendError("not confirmed in time", "unconfirmed", pending));
    expect((await post(body)).status).toBe(504);
    settlePendingProof.mockResolvedValueOnce(null);
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(writeAttestation).toHaveBeenCalledTimes(2);
  });

  it("pauses proofs, gives the count back and says so in the log, when the sponsor cannot pay the fee", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    writeAttestation.mockRejectedValueOnce(new AttestationSendError('refused in simulation: "AccountNotFound"', "unfunded"));
    const body = await signedBody({ sample: true });
    const res = await post(body);
    expect(res.status).toBe(503);
    // Not offered as a retry: each retry would ask the wallet again for nothing.
    expect((await res.json()).error).toMatchObject({ message: expect.stringMatching(/paused/), retryable: false });
    expect(logged).toHaveBeenCalledWith(expect.stringMatching(/sponsor key has too little SOL/));
    expect(noteUnfunded).toHaveBeenCalled();
    expect(refundLimit).toHaveBeenCalledWith("sample_attest", expect.objectContaining({ wallet: body.wallet }));
    logged.mockRestore();
  });

  it("right after that, refuses at once without counting or reading Solana", async () => {
    unfundedRecently.mockReturnValue(true);
    const res = await post(await signedBody());
    expect(res.status).toBe(503);
    expect(takeLimit).not.toHaveBeenCalled();
    expect(sponsorProofCandidates).not.toHaveBeenCalled();
    expect(writeAttestation).not.toHaveBeenCalled();
  });

  it("gives the write a deadline 50 seconds after the request came in", async () => {
    const before = Date.now();
    expect((await post(await signedBody())).status).toBe(200);
    const { deadline } = writeAttestation.mock.calls[0]![0] as { deadline: number };
    expect(deadline).toBeGreaterThanOrEqual(before + 50_000);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 50_000);
  });

  it("answers 429 when a limit is reached and lets the same text through later", async () => {
    const body = await signedBody();
    const error = { kind: "limit", message: "This wallet has written 20 proofs in the last 24 hours. Try again later.", retryable: false };
    takeLimit.mockResolvedValueOnce({ ok: false, error });
    const refused = await post(body);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ ok: false, error });
    expect((await post(body)).status).toBe(200);
  });

  it("refuses other sites, other content types and big bodies before anything else", async () => {
    const body = await signedBody();
    expect((await post(body, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post(body, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(JSON.stringify({ ...body, padding: "x".repeat(5_000) }))).status).toBe(413);
    expect(takeLimit).not.toHaveBeenCalled();
  });

  it("refuses a text this server did not seal, without counting it", async () => {
    const res = await post(await signedBody({ token: "x".repeat(43) }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/not prepared here/);
    expect(takeLimit).not.toHaveBeenCalled();
  });
});


describe("POST /api/attest with receipt storage", () => {
  /** A project whose tables start empty; `hold` gives a wallet the receipt file the texts name. */
  function project(opts: { down?: boolean } = {}) {
    const db = new FakeTables();
    if (opts.down) db.down.add("costsnap_receipt_holders");
    const { calls } = fakeSupabase(db.handle);
    return { db, calls };
  }
  function hold(db: FakeTables, wallet: string, hash = fields.receiptHash) {
    db.put("costsnap_receipt_files", { sha256: hash, bytes: 1, content_type: "image/jpeg", first_wallet: wallet, stored_at: "2026-12-13T10:00:00Z" });
    db.put("costsnap_receipt_holders", { sha256: hash, wallet, verified_at: "2026-12-13T10:00:00Z" });
  }
  const audits = (calls: FakeCall[]) => calls.filter((c) => c.path === "/rest/v1/costsnap_audit").map((c) => c.json as Record<string, unknown>);

  it("answers 409 receipt_missing before anything is counted when the file has not reached the server", async () => {
    const { calls } = project();
    const body = await signedBody();
    const res = await post(body);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      ok: false,
      code: "receipt_missing",
      error: { kind: "unknown", message: "The receipt file has not reached CostSnap yet. Try again.", retryable: true },
    });
    expect(takeLimit).not.toHaveBeenCalled();
    expect(writeAttestation).not.toHaveBeenCalled();
    await settleLater();
    expect(audits(calls)).toEqual([
      expect.objectContaining({ kind: "attest_failed", wallet: body.wallet, receipt_sha256: fields.receiptHash, data: expect.objectContaining({ reason: "receipt_missing" }) }),
    ]);
  });

  it("refuses a text naming a file another wallet holds: the signer must have uploaded it itself (S1)", async () => {
    const { db } = project();
    hold(db, "Bx7Wd9F4h2Kq8zLmN3pR5tV6yA1cE2gH4jK6mP8qS9u");
    const res = await post(await signedBody());
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("receipt_missing");
    expect(writeAttestation).not.toHaveBeenCalled();
  });

  it("writes nothing when receipt storage cannot be reached (fail closed)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    project({ down: true });
    const res = await post(await signedBody());
    expect(res.status).toBe(503);
    expect((await res.json()).error).toEqual({
      kind: "network",
      message: "Receipt storage cannot be reached right now. Try again in a minute.",
      retryable: true,
    });
    expect(takeLimit).not.toHaveBeenCalled();
    expect(writeAttestation).not.toHaveBeenCalled();
  });

  it("needs no upload for the bundled sample file", async () => {
    const { calls } = project();
    const res = await post(await signedBody({ sample: true, receiptHash: SAMPLE.receiptHash }));
    expect(res.status).toBe(200);
    expect(calls.some((c) => c.path === "/rest/v1/costsnap_receipt_files" || c.path === "/rest/v1/costsnap_receipt_holders")).toBe(false);
  });

  it("needs no upload of the person's own file for a sample-marked proof only when it names the sample file", async () => {
    project();
    // Test mode: a sample line, but the person's own receipt file.
    expect((await post(await signedBody({ sample: true }))).status).toBe(409);
  });

  it("files the proof with its prepared fields and logs it once the signer holds the file", async () => {
    const { db, calls } = project();
    const body = await signedBody();
    hold(db, body.wallet);
    const prepared = { fields: { merchant: "SAMPLE Kavarnia" }, valuation: { valueInReceiptCurrency: 1840.91 } };
    db.put("costsnap_prepared", { text_sha256: textSha256(body.message), wallet: body.wallet, receipt_sha256: fields.receiptHash, ...prepared });
    const res = await post(body);
    expect(res.status).toBe(200);
    const { signature } = (await res.json()) as { signature: string };
    await settleLater();
    const filed = calls.find((c) => c.path === "/rest/v1/costsnap_proofs")!;
    expect(filed.url.searchParams.get("on_conflict")).toBe("signature");
    expect(filed.json).toMatchObject({
      signature,
      signer: body.wallet,
      receipt_sha256: fields.receiptHash,
      payment_signature: fields.payment.signature,
      sample: false,
      network: "mainnet",
      text: body.message,
      fields: prepared.fields,
      valuation: prepared.valuation,
    });
    expect(audits(calls)).toEqual([
      expect.objectContaining({
        kind: "attest",
        wallet: body.wallet,
        proof_signature: signature,
        data: { sample: false, payment: fields.payment.signature, via: "written", shared: false, walletProven: true, holder: "confirmed_now" },
      }),
    ]);
  });

  it("confirms the signer's holder row once its signature checks out, so the file is served from then on (E4)", async () => {
    const { db, calls } = project();
    const body = await signedBody();
    hold(db, body.wallet);
    const cfg = supabaseConfig()!;
    // Uploaded for the wallet by whoever had the text: not served yet.
    expect(await heldFile(cfg, fields.receiptHash, body.wallet)).toBeNull();
    // A signature that does not check out confirms nothing.
    const forged = await post({ ...body, signature: Buffer.from(new Uint8Array(64).fill(1)).toString("base64") });
    expect(forged.status).toBe(400);
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    expect(db.rows("costsnap_receipt_holders")[0]).not.toMatchObject({ confirmed: true });

    expect((await post(body)).status).toBe(200);
    expect(db.rows("costsnap_receipt_holders")).toEqual([expect.objectContaining({ wallet: body.wallet, confirmed: true })]);
    expect(await heldFile(cfg, fields.receiptHash, body.wallet)).toMatchObject({ sha256: fields.receiptHash });

    // Confirmed once: a retry of the same text writes nothing more to the row, and says it was confirmed before.
    const patches = calls.filter((c) => c.method === "PATCH").length;
    sponsorProofCandidates.mockResolvedValue([{ signature: "AlreadyWritten3333", blockTimeSec: null, text: body.message }]);
    expect((await post(body)).status).toBe(200);
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(patches);
    await settleLater();
    expect(audits(calls).filter((a) => a.kind === "attest").map((a) => (a.data as { holder: string }).holder)).toEqual(["confirmed_now", "confirmed_before"]);
  });

  it("asks for the upload again when the holder row went between the check and its confirmation", async () => {
    const db = new FakeTables();
    fakeSupabase((call) => {
      // The daily clean-up deletes the row just before the confirmation reaches it.
      if (call.method === "PATCH" && call.path === "/rest/v1/costsnap_receipt_holders") db.tables.costsnap_receipt_holders = [];
      return db.handle(call);
    });
    const body = await signedBody();
    hold(db, body.wallet);
    const res = await post(body);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("receipt_missing");
    expect(writeAttestation).not.toHaveBeenCalled();
  });

  it("logs the send, with the transaction's signature, before the transaction goes out (E3)", async () => {
    const { db } = project();
    const body = await signedBody();
    hold(db, body.wallet);
    const order: string[] = [];
    writeAttestation.mockImplementationOnce(async (opts: { onSend: (signature: string) => Promise<void> }) => {
      await opts.onSend("SentProof111111111111111111111111111111111111111111111111111111111");
      order.push(`sent with ${db.rows("costsnap_audit").filter((r) => r.kind === "attest_sent").length} attest_sent row`);
      return "SentProof111111111111111111111111111111111111111111111111111111111";
    });
    expect((await post(body)).status).toBe(200);
    expect(order).toEqual(["sent with 1 attest_sent row"]);
    expect(db.rows("costsnap_audit").find((r) => r.kind === "attest_sent")).toMatchObject({
      wallet: body.wallet,
      receipt_sha256: fields.receiptHash,
      proof_signature: "SentProof111111111111111111111111111111111111111111111111111111111",
      data: { sample: false, payment: fields.payment.signature },
    });
  });

  it("sends nothing, answers 503 and gives the count back when the send cannot be logged first (E3)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { db } = project();
    const body = await signedBody();
    hold(db, body.wallet);
    db.down.add("costsnap_audit");
    db.downStatus = 400;
    let sent = false;
    writeAttestation.mockImplementationOnce(async (opts: { onSend: (signature: string) => Promise<void> }) => {
      await opts.onSend("NeverSent11111111111111111111111111111111111111111111111111111111");
      sent = true;
      return "NeverSent11111111111111111111111111111111111111111111111111111111";
    });
    const res = await post(body);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toEqual({ kind: "network", message: "Receipt storage cannot be reached right now. Try again in a minute.", retryable: true });
    expect(sent).toBe(false);
    expect(refundLimit).toHaveBeenCalledWith("attest", expect.objectContaining({ wallet: body.wallet }));
    // The same text may be tried again once the log works.
    db.down.clear();
    expect((await post(body)).status).toBe(200);
  });

  it("never holds the sample up for the send's log row, even with the project down", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeSupabase(() => new Response("down", { status: 503 }));
    writeAttestation.mockImplementationOnce(async (opts: { onSend: (signature: string) => Promise<void> }) => {
      await opts.onSend("SampleSent1111111111111111111111111111111111111111111111111111111");
      return "SampleSent1111111111111111111111111111111111111111111111111111111";
    });
    expect((await post(await signedBody({ sample: true, receiptHash: SAMPLE.receiptHash }))).status).toBe(200);
    await settleLater();
  });

  it("files and logs a proof already on chain too", async () => {
    const { db, calls } = project();
    const body = await signedBody();
    hold(db, body.wallet);
    sponsorProofCandidates.mockResolvedValue([{ signature: "AlreadyWritten2222", blockTimeSec: null, text: body.message }]);
    expect((await post(body)).status).toBe(200);
    await settleLater();
    expect(calls.find((c) => c.path === "/rest/v1/costsnap_proofs")!.json).toMatchObject({ signature: "AlreadyWritten2222" });
    expect(audits(calls)).toEqual([expect.objectContaining({ kind: "attest", proof_signature: "AlreadyWritten2222", data: expect.objectContaining({ via: "on_chain" }) })]);
  });

  it("logs a proof Solana refused, with the error kind", async () => {
    const { db, calls } = project();
    const body = await signedBody();
    hold(db, body.wallet);
    writeAttestation.mockRejectedValueOnce(new AttestationSendError("refused in simulation", "refused"));
    expect((await post(body)).status).toBe(502);
    await settleLater();
    expect(audits(calls)).toEqual([expect.objectContaining({ kind: "attest_failed", data: expect.objectContaining({ errorKind: "unknown", reason: "refused" }) })]);
    expect(calls.some((c) => c.path === "/rest/v1/costsnap_proofs")).toBe(false);
  });

  it("logs a failure once per text and reason, however often the text is sent again (S4)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { db, calls } = project();
    const body = await signedBody();
    for (let i = 0; i < 5; i++) expect((await post(body)).status).toBe(409);
    await settleLater();
    expect(audits(calls)).toHaveLength(1);
    // Another reason for the same text is logged once more...
    db.down.add("costsnap_receipt_holders");
    db.downStatus = 400;
    for (let i = 0; i < 3; i++) expect((await post(body)).status).toBe(503);
    // ...and another text has rows of its own.
    db.down.clear();
    expect((await post(await signedBody())).status).toBe(409);
    await settleLater();
    expect(audits(calls).map((a) => (a.data as { reason: string }).reason)).toEqual(["receipt_missing", "storage_unavailable", "receipt_missing"]);
  });

  it("answers at most 30 requests a minute per phone, before anything is looked up (S4)", async () => {
    const { calls } = project();
    const body = await signedBody();
    for (let i = 0; i < 30; i++) expect((await post(body)).status).toBe(409);
    const before = calls.length;
    const refused = await post(body);
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toMatchObject({ kind: "limit", message: expect.stringMatching(/proof requests from this phone/) });
    expect(calls.length).toBe(before);
    // Another phone is not affected.
    expect((await post(await signedBody(), { "x-costsnap-device": `${device()}-other` })).status).toBe(409);
  });

  it("answers at most 30 requests a minute per wallet and per network, whatever the phone (S4)", async () => {
    project();
    const body = await signedBody();
    for (let i = 0; i < 30; i++) expect((await post(body, { "x-costsnap-device": `${device()}-w${i}` })).status).toBe(409);
    const byWallet = await post(body, { "x-costsnap-device": `${device()}-w-new` });
    expect(byWallet.status).toBe(429);
    expect((await byWallet.json()).error.message).toMatch(/proof requests for this wallet/);

    const network = { "x-forwarded-for": `198.51.100.${deviceNo % 250}` };
    for (let i = 0; i < 30; i++) {
      expect((await post(await signedBody(), { ...network, "x-costsnap-device": `${device()}-n${i}` })).status).toBe(409);
    }
    const byNetwork = await post(await signedBody(), { ...network, "x-costsnap-device": `${device()}-n-new` });
    expect(byNetwork.status).toBe(429);
    expect((await byNetwork.json()).error.message).toMatch(/proof requests from your network/);
  });
});

describe("POST /api/attest with a Telegram chat linked", () => {
  let telegram: FakeTelegram;

  beforeEach(async () => {
    telegram = await startFakeTelegram();
  });

  afterEach(async () => {
    await settleLater();
    await telegram.close();
  });

  /** Storage holds the receipt file (a made-up JPEG); the signer's wallet is linked to chat 777. */
  function project(wallet: string, autoSend = true) {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 7, 7]);
    const db = new FakeTables()
      .put("costsnap_receipt_files", { sha256: fields.receiptHash, bytes: jpeg.length, content_type: "image/jpeg", first_wallet: wallet, stored_at: "2026-12-13T10:00:00Z" })
      .put("costsnap_receipt_holders", { sha256: fields.receiptHash, wallet, verified_at: "2026-12-13T10:00:00Z" })
      .putObject("costsnap-receipts", fields.receiptHash, jpeg, "image/jpeg")
      .put("costsnap_telegram_links", { wallet, chat_id: 777, username: null, auto_send: autoSend, linked_at: "2026-12-13T09:00:00Z" });
    fakeSupabase(db.handle);
    return db;
  }

  it("sends the new proof with its receipt photo, once, even when the same text is sent again", async () => {
    const body = await signedBody();
    const db = project(body.wallet);
    const res = await post(body);
    expect(res.status).toBe(200);
    const { signature } = (await res.json()) as { signature: string };
    await settleLater();
    const [photo] = telegram.of("sendPhoto");
    expect(photo!.params).toMatchObject({ chat_id: "777", parse_mode: "HTML", caption: expect.stringContaining(`/p/${signature}?k=`) });
    expect(photo!.files.photo!.type).toBe("image/jpeg");
    expect(db.rows("costsnap_proofs")[0]).toMatchObject({ signature, telegram_sent_at: expect.any(String) });

    // A retry finds the proof already on chain: filed again, but not sent again.
    sponsorProofCandidates.mockResolvedValue([{ signature, blockTimeSec: null, text: body.message }]);
    expect((await post(body)).status).toBe(200);
    await settleLater();
    expect(telegram.of("sendPhoto")).toHaveLength(1);
  });

  it("sends nothing while the chat's auto-send is off", async () => {
    const body = await signedBody();
    project(body.wallet, false);
    expect((await post(body)).status).toBe(200);
    await settleLater();
    expect(telegram.calls).toHaveLength(0);
  });
});
