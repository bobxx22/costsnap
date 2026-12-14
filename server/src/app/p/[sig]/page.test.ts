/**
 * The proof page says what CostSnap keeps about a proof (the receipt file it holds, and since when) only for a proof
 * CostSnap wrote whose signature checks out: a memo anyone else paid for may name any wallet and file, and must not
 * tell whether that wallet holds that file (E4). Chain reads are mocked; wallets, files and signatures are made up.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attestationText, isoSeconds, parseAttestationText } from "@/lib/attestation";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";

const ALICE = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const EVE = "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS";
const SPONSOR = "Sponsor1111111111111111111111111111111111";
const FILE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from("a receipt Alice uploaded")]);
const H = createHash("sha256").update(FILE).digest("hex");

/** What the mocked chain read answers for the next page. */
let chain = { feePayer: SPONSOR, signatureValid: true, text: "" };

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "192.0.2.77" }) }));
vi.mock("@solana-mobile/skr-genesis-token", () => ({ getSeekerGenesisTokens: vi.fn(async () => []) }));
vi.mock("@/lib/attestation-tx", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sponsorAddresses: () => [SPONSOR],
  readAttestation: async (_rpc: unknown, signature: string) => ({
    signature,
    found: true,
    failed: false,
    slot: 1,
    blockTime: "2026-12-14T01:00:00.000Z",
    feePayer: chain.feePayer,
    text: chain.text,
    parsed: parseAttestationText(chain.text),
    ed25519Signer: chain.signatureValid ? ALICE : null,
    signatureValid: chain.signatureValid,
    consistent: chain.signatureValid,
  }),
}));
vi.mock("@/lib/payment-check", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkPayment: async () => {
    throw new Error("not read in this test");
  },
}));
vi.mock("./hash-check", () => ({ HashCheck: () => null }));
vi.mock("./proof.module.css", () => ({ default: new Proxy({}, { get: (_t, k) => String(k) }) }));

const { default: ProofPage } = await import("./page");
const { renderToStaticMarkup } = await import("react-dom/server");

/** A proof text of Alice naming H; each page gets a signature of its own (the page caches per signature). */
let n = 0;
function proofOf(over: Partial<typeof chain>): string {
  chain = {
    feePayer: SPONSOR,
    signatureValid: true,
    text: attestationText({
      signer: ALICE,
      receiptHash: H,
      receipt: { amount: 1, currency: "EUR", date: "2026-12-01", time: "10:00", timeZone: "Europe/Berlin" },
      payment: { signature: "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU", payer: ALICE, amount: 1, symbol: "USDC", time: "2026-12-01T10:01:00Z" },
      rate: { fiat: 0.9, currency: "EUR", usd: 1, granularity: "5m", at: "2026-12-01T10:00:00Z", source: "CoinGecko" },
      fx: null,
      value: 0.9,
      sample: false,
      issuedAt: isoSeconds(Date.now()),
    }),
    ...over,
  };
  return `${"4".repeat(80)}${String(++n).padStart(8, "2")}`.slice(0, 88);
}

let db: FakeTables;
let calls: FakeCall[];
beforeEach(() => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", "made-up-sponsor-secret");
  db = new FakeTables()
    .put("costsnap_receipt_files", { sha256: H, bytes: FILE.length, content_type: "image/jpeg", first_wallet: ALICE, stored_at: "2026-12-01T10:00:00Z" })
    .put("costsnap_receipt_holders", { sha256: H, wallet: ALICE, verified_at: "2026-12-01T10:00:00Z", confirmed: true });
  calls = fakeSupabase(db.handle).calls;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const render = async (sig: string) => renderToStaticMarkup(await ProofPage({ params: Promise.resolve({ sig }), searchParams: Promise.resolve({}) }));
const HELD_LINE = "Receipt file: held by CostSnap since 2026-12-01 10:00 UTC, privately, as the proof&#x27;s evidence.";

describe("the proof page's receipt file line", () => {
  it("is shown for a proof CostSnap wrote whose signature checks out", async () => {
    expect(await render(proofOf({}))).toContain(HELD_LINE);
  });

  it("says nothing, and looks nothing up, for a memo someone else paid for that names a wallet and a file", async () => {
    const page = await render(proofOf({ feePayer: EVE, signatureValid: false }));
    expect(page).toContain("CostSnap did not write this transaction");
    expect(page).not.toContain("Receipt file:");
    expect(calls.some((c) => c.path === "/rest/v1/costsnap_receipt_holders")).toBe(false);
  });

  it("says nothing for a CostSnap transaction whose signature does not check out", async () => {
    expect(await render(proofOf({ signatureValid: false }))).not.toContain("Receipt file:");
  });

  it("says not held while the signer has not confirmed the upload made for it", async () => {
    db.rows("costsnap_receipt_holders")[0]!.confirmed = false;
    const page = await render(proofOf({}));
    expect(page).toContain("Receipt file: not held by CostSnap.");
    expect(page).not.toContain(HELD_LINE);
  });
});
