import { generateKeyPairSync } from "node:crypto";
import { generateKeyPairSigner, signBytes } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attestationText, isoSeconds, sealText, type AttestationFields } from "@/lib/attestation";

const takeLimit = vi.fn();
const writeAttestation = vi.fn();
const sponsorTransactionsSince = vi.fn();

vi.mock("@/lib/limits", async (importOriginal) => ({ ...(await importOriginal<object>()), takeLimit }));
vi.mock("@/lib/attestation-tx", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  writeAttestation,
  sponsorTransactionsSince,
}));

const { POST } = await import("./route");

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
async function signedBody(opts: { sample?: boolean; token?: string } = {}) {
  const wallet = await generateKeyPairSigner();
  const message = attestationText({
    ...fields,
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

function post(payload: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/attest", {
      method: "POST",
      headers: { "content-type": "application/json", "x-costsnap-device": "device-1", ...headers },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

let written = 0;

beforeEach(() => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  vi.stubEnv("SOLANA_RPC_URL", "http://127.0.0.1:1");
  vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
  vi.stubEnv("ATTEST_DAILY_LIMIT", "");
  vi.stubEnv("SAMPLE_ATTEST_DAILY_LIMIT", "");
  takeLimit.mockResolvedValue({ ok: true });
  sponsorTransactionsSince.mockResolvedValue(0);
  writeAttestation.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    written++;
    return `Proof${written}Signature1111111111111111111111111111111111111111111111111111111111`;
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("POST /api/attest", () => {
  it("writes a sealed, signed text and links its proof page", async () => {
    const res = await post(await signedBody());
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, network: "mainnet" });
    expect(json.verifyUrl).toBe(`https://proofs.example/p/${json.signature}`);
    expect(takeLimit).toHaveBeenCalledWith("attest", expect.objectContaining({ device: "device-1" }));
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
    sponsorTransactionsSince.mockResolvedValue(450);
    const res = await post(await signedBody());
    expect(res.status).toBe(429);
    expect((await res.json()).error.message).toMatch(/Today's limit of proofs/);
    expect(writeAttestation).not.toHaveBeenCalled();
    // Counted from the start of the UTC day, up to both totals together.
    const [, , sinceSec, atMost] = sponsorTransactionsSince.mock.calls[0]!;
    expect(sinceSec % 86_400).toBe(0);
    expect(atMost).toBe(450);
  });

  it("writes when the count on chain cannot be read", async () => {
    sponsorTransactionsSince.mockRejectedValue(new Error("rpc down"));
    expect((await post(await signedBody())).status).toBe(200);
    expect(writeAttestation).toHaveBeenCalledTimes(1);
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
