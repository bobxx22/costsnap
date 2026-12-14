import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleLater } from "@/lib/later";
import { viewKey } from "@/lib/view-key";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { OTHER_WALLET, WALLET, proofRowOf, signatureOf } from "@/test/proofs";
import { GET } from "./route";

// Proofs, files and the secret are made up.
const SECRET = "made-up-sponsor-secret";
const HASH = "5e".repeat(32);
const HELD = signatureOf(1);
const NOT_HELD = signatureOf(2);
const SAMPLE_PROOF = signatureOf(3);
/** Another wallet's proof naming the held file by its public SHA-256: that wallet never uploaded it. */
const NAMING_PROOF = signatureOf(4);

function view(sig: string, key: string | null, extra = "") {
  const query = `sig=${encodeURIComponent(sig)}${key === null ? "" : `&k=${encodeURIComponent(key)}`}${extra}`;
  return GET(new Request(`http://localhost/api/proof/view?${query}`, { headers: { "x-forwarded-for": "203.0.113.7" } }));
}

let db: FakeTables;
let calls: FakeCall[];

beforeEach(() => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
  db = new FakeTables()
    .put(
      "costsnap_proofs",
      proofRowOf(HELD, { receiptHash: HASH }),
      proofRowOf(NOT_HELD, { receiptHash: "6f".repeat(32) }),
      proofRowOf(SAMPLE_PROOF, { sample: true }),
      proofRowOf(NAMING_PROOF, { signer: OTHER_WALLET, receiptHash: HASH }),
    )
    .put("costsnap_receipt_files", { sha256: HASH, bytes: 4, content_type: "image/png", first_wallet: WALLET, stored_at: "2026-12-12T10:04:00Z" })
    .put("costsnap_receipt_holders", { sha256: HASH, wallet: WALLET, verified_at: "2026-12-12T10:04:00Z", confirmed: true })
    .putObject("costsnap-receipts", HASH, new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "image/png");
  calls = fakeSupabase(db.handle).calls;
});

afterEach(async () => {
  await settleLater();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/proof/view", () => {
  it("sends the holder of a valid key to a 5-minute link to the receipt file, uncached, and logs the view", async () => {
    const res = await view(HELD, viewKey(HELD, SECRET));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`https://project.supabase.example/storage/v1/object/sign/costsnap-receipts/${HASH}?token=made-up-token`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(calls.find((c) => c.path.startsWith("/storage/v1/object/sign/"))!.json).toEqual({ expiresIn: 300 });
    await settleLater();
    expect(calls.filter((c) => c.path === "/rest/v1/costsnap_audit").map((c) => c.json)).toEqual([
      expect.objectContaining({ kind: "proof_file", wallet: WALLET, proof_signature: HELD, receipt_sha256: HASH, data: { via: "view_link", download: false } }),
    ]);
  });

  it("asks storage to save the file under its name with download=1", async () => {
    const res = await view(HELD, viewKey(HELD, SECRET), "&download=1");
    expect(res.headers.get("location")).toBe(
      `https://project.supabase.example/storage/v1/object/sign/costsnap-receipts/${HASH}?token=made-up-token&download=receipt-5e5e5e5e.png`,
    );
  });

  it("answers 404 for a wrong key, another proof's key, no key, or no file, without reaching storage", async () => {
    const wrong = [
      await view(HELD, "A".repeat(22)),
      await view(HELD, viewKey(NOT_HELD, SECRET)),
      await view(HELD, null),
      await view(HELD, `${viewKey(HELD, SECRET)}x`),
      await view("not-a-signature", viewKey(HELD, SECRET)),
    ];
    for (const res of wrong) expect(res.status).toBe(404);
    expect(calls).toHaveLength(0);
    const notHeld = await view(NOT_HELD, viewKey(NOT_HELD, SECRET));
    expect(notHeld.status).toBe(404);
    expect(await notHeld.text()).toBe(await wrong[0]!.text());
    expect((await view(signatureOf(9), viewKey(signatureOf(9), SECRET))).status).toBe(404);
  });

  it("answers 404 for a valid key of a proof whose signer never uploaded the file it names (S1)", async () => {
    const res = await view(NAMING_PROOF, viewKey(NAMING_PROOF, SECRET));
    expect(res.status).toBe(404);
    expect(calls.some((c) => c.path.startsWith("/storage/"))).toBe(false);
  });

  it("answers 404 while the signer has not confirmed the upload made for it (E4)", async () => {
    db.rows("costsnap_receipt_holders")[0]!.confirmed = false;
    expect((await view(HELD, viewKey(HELD, SECRET))).status).toBe(404);
    expect(calls.some((c) => c.path.startsWith("/storage/"))).toBe(false);
  });

  it("sends a sample proof's key holder to the public sample file", async () => {
    const res = await view(SAMPLE_PROOF, viewKey(SAMPLE_PROOF, SECRET));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://proofs.example/sample-receipt.png");
  });

  it("answers 404 without storage or a secret, and 503 when storage fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    db.down.add("costsnap_proofs");
    expect((await view(HELD, viewKey(HELD, SECRET))).status).toBe(503);
    vi.stubEnv("SUPABASE_URL", "");
    expect((await view(HELD, viewKey(HELD, SECRET))).status).toBe(404);
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "");
    expect((await view(HELD, viewKey(HELD, SECRET))).status).toBe(404);
  });
});
