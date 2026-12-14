/**
 * S1 end to end: Bob names Alice's receipt file by its public SHA-256 in a text of his own. He never gets her file:
 * the upload answers him with a staging link of his own, the proof is refused, and a proof of his that names her file
 * anyway (one written before holders existed) is served by no route: the file link, the view link, the export, the
 * Telegram card and /last. E4: an upload made for a wallet by whoever holds a text prepared for it is served by no
 * route until that wallet's own signature confirms it. Everything is made up and in memory; nothing reaches a chain or
 * Telegram.
 */

import { createHash, generateKeyPairSync } from "node:crypto";
import { generateKeyPairSigner, signBytes } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attestationText, isoSeconds, sealText } from "@/lib/attestation";
import { settleLater } from "@/lib/later";
import { createSession } from "@/lib/session";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { FAKE_BOT_TOKEN, startFakeTelegram, type FakeTelegram } from "@/test/fake-telegram";
import { proofRowOf, signatureOf } from "@/test/proofs";

const writeAttestation = vi.fn();
const sponsorProofCandidates = vi.fn(async () => []);
vi.mock("@/lib/attestation-tx", async (importOriginal) => ({ ...(await importOriginal<object>()), writeAttestation, sponsorProofCandidates }));

const { POST: upload } = await import("./upload/route");
const { POST: attest } = await import("../attest/route");
const { POST: proofFile } = await import("../proof/file/route");
const { GET: proofView } = await import("../proof/view/route");
const { POST: webhook } = await import("../telegram/webhook/route");
const { buildExport } = await import("@/lib/export");
const { proofsOf } = await import("@/lib/proof-index");
const { sendProof, webhookSecret } = await import("@/lib/telegram");
const { stagingPath } = await import("@/lib/receipt-store");
const { viewKey } = await import("@/lib/view-key");
const { supabaseConfig } = await import("@/lib/supabase");

const SECRET = "made-up-sponsor-secret";
const ALICE = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
/** Alice's private receipt photo; her proof on chain names its SHA-256 publicly. */
const ALICE_FILE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from("ALICE-PRIVATE-RECEIPT")]);
const H = createHash("sha256").update(ALICE_FILE).digest("hex");
const ALICE_PROOF = signatureOf(1);
/** A proof of Bob's naming H, written before holders existed. */
const BOB_PROOF = signatureOf(2);
const CHAT = 3131;

const app = { "content-type": "application/json", "x-costsnap-device": "bob-phone" };
const postTo = (handler: (req: Request) => Promise<Response>, path: string, body: unknown, headers: Record<string, string> = {}) =>
  handler(new Request(`http://localhost${path}`, { method: "POST", headers: { ...app, ...headers }, body: JSON.stringify(body) }));

let db: FakeTables;
let calls: FakeCall[];
let telegram: FakeTelegram;

beforeEach(async () => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
  telegram = await startFakeTelegram();
  db = new FakeTables()
    .put("costsnap_receipt_files", { sha256: H, bytes: ALICE_FILE.length, content_type: "image/jpeg", first_wallet: ALICE, stored_at: "2026-12-01T10:00:00Z" })
    .put("costsnap_receipt_holders", { sha256: H, wallet: ALICE, verified_at: "2026-12-01T10:00:00Z", confirmed: true })
    .putObject("costsnap-receipts", H, ALICE_FILE, "image/jpeg")
    .put("costsnap_proofs", proofRowOf(ALICE_PROOF, { signer: ALICE, receiptHash: H, writtenAt: "2026-12-01T10:01:00+00:00" }));
  calls = fakeSupabase(db.handle).calls;
});

afterEach(async () => {
  await settleLater();
  await telegram.close();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Storage calls that would read or link Alice's file. */
const touchesAliceFile = () => calls.filter((c) => c.path.startsWith("/storage/") && c.path.endsWith(`/costsnap-receipts/${H}`));

describe("a wallet that names another wallet's file by its SHA-256 (S1)", () => {
  it("gets a staging link of its own instead of stored, and its proof is refused", async () => {
    const bob = await generateKeyPairSigner();
    const message = attestationText({
      signer: bob.address,
      receiptHash: H,
      receipt: { amount: 12.4, currency: "EUR", date: "2026-12-12", time: "10:00", timeZone: "Europe/Lisbon" },
      payment: { signature: "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU", payer: bob.address, amount: 0.001, symbol: "SOL", time: "2026-12-12T10:02:07Z" },
      rate: { fiat: 120, currency: "EUR", usd: 130, granularity: "5m", at: "2026-12-12T10:00:00Z", source: "CoinGecko" },
      fx: null,
      value: 0.12,
      sample: false,
      issuedAt: isoSeconds(Date.now()),
    });
    const token = sealText(message, SECRET);

    const up = await postTo(upload, "/api/receipt/upload", { message, token });
    expect(await up.json()).toEqual({
      ok: true,
      stored: false,
      uploadUrl: `https://project.supabase.example/storage/v1/object/upload/sign/costsnap-receipts/${stagingPath(bob.address, H)}?token=made-up-upload-token`,
    });

    const signature = Buffer.from(await signBytes(bob.keyPair.privateKey, new TextEncoder().encode(message))).toString("base64");
    const res = await postTo(attest, "/api/attest", { wallet: bob.address, message, token, signature });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("receipt_missing");
    expect(writeAttestation).not.toHaveBeenCalled();
    expect(db.rows("costsnap_proofs").map((r) => r.signature)).toEqual([ALICE_PROOF]);
    expect(touchesAliceFile()).toEqual([]);
  });

  it("is served the file by no route for a proof of its own that names it", async () => {
    const bob = (await generateKeyPairSigner()).address;
    db.put("costsnap_proofs", proofRowOf(BOB_PROOF, { signer: bob, receiptHash: H, writtenAt: "2026-12-02T10:00:00+00:00" }));
    db.put("costsnap_telegram_links", { wallet: bob, chat_id: CHAT, username: null, auto_send: true, linked_at: "2026-12-02T09:00:00Z" });
    const session = createSession(bob, SECRET).session;
    const cfg = supabaseConfig()!;

    // The file link and the private view link.
    expect((await postTo(proofFile, "/api/proof/file", { proof: BOB_PROOF }, { authorization: `Bearer ${session}` })).status).toBe(404);
    expect((await proofView(new Request(`http://localhost/api/proof/view?sig=${BOB_PROOF}&k=${viewKey(BOB_PROOF, SECRET)}`))).status).toBe(404);
    // The app's list and the export.
    expect((await proofsOf(cfg, bob))[0]).toMatchObject({ id: BOB_PROOF, fileStored: false });
    const built = await buildExport(cfg, bob);
    expect(built).toMatchObject({ count: 1, files: 0 });
    expect(Buffer.from(built.zip).includes(Buffer.from("ALICE-PRIVATE-RECEIPT"))).toBe(false);
    // Telegram: the new-proof card and /last carry the card alone.
    expect(await sendProof(cfg, CHAT, db.rows("costsnap_proofs").find((r) => r.signature === BOB_PROOF) as never)).toBe("message");
    const last = await webhook(
      new Request("http://localhost/api/telegram/webhook", {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": webhookSecret(FAKE_BOT_TOKEN) },
        body: JSON.stringify({ update_id: 1, message: { message_id: 1, date: 1, chat: { id: CHAT, type: "private" }, from: { id: CHAT, is_bot: false }, text: "/last" } }),
      }),
    );
    expect(last.status).toBe(200);
    await settleLater();
    expect(telegram.of("sendMessage")).toHaveLength(2);
    expect(telegram.of("sendPhoto")).toEqual([]);
    expect(telegram.of("sendDocument")).toEqual([]);
    expect(touchesAliceFile()).toEqual([]);

    // Alice, who uploaded it, still gets her file.
    const alice = await postTo(proofFile, "/api/proof/file", { proof: ALICE_PROOF }, { authorization: `Bearer ${createSession(ALICE, SECRET).session}` });
    expect(alice.status).toBe(200);
    expect((await alice.json()).url).toContain(`/object/sign/costsnap-receipts/${H}`);
  });
});

describe("an upload made for a wallet by someone else who has its text (E4)", () => {
  it("makes an unconfirmed holder, served by no route, until the wallet's own signature confirms it", async () => {
    // A throwaway sponsor key: this proof is written (the chain write itself is mocked).
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const KEY = JSON.stringify([...privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32), ...publicKey.export({ format: "der", type: "spki" }).subarray(-32)]);
    vi.stubEnv("SOLANA_SPONSOR_SECRET", KEY);
    vi.stubEnv("SOLANA_RPC_URL", "http://127.0.0.1:1");
    const carol = await generateKeyPairSigner();
    const EVE_FILE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from("A-FILE-EVE-CHOSE")]);
    const HE = createHash("sha256").update(EVE_FILE).digest("hex");
    const message = attestationText({
      signer: carol.address,
      receiptHash: HE,
      receipt: { amount: 12.4, currency: "EUR", date: "2026-12-12", time: "10:00", timeZone: "Europe/Lisbon" },
      payment: { signature: "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU", payer: carol.address, amount: 0.001, symbol: "SOL", time: "2026-12-12T10:02:07Z" },
      rate: { fiat: 120, currency: "EUR", usd: 130, granularity: "5m", at: "2026-12-12T10:00:00Z", source: "CoinGecko" },
      fx: null,
      value: 0.12,
      sample: false,
      issuedAt: isoSeconds(Date.now()),
    });
    const token = sealText(message, KEY);

    // Eve, who has the text, uploads a file of her choice for Carol's wallet.
    const eve = { "x-costsnap-device": "eve-phone", "x-forwarded-for": "192.0.2.66" };
    expect((await postTo(upload, "/api/receipt/upload", { message, token }, eve)).status).toBe(200);
    db.putObject("costsnap-receipts", stagingPath(carol.address, HE), EVE_FILE, "image/jpeg");
    expect(await (await postTo(upload, "/api/receipt/upload", { message, token }, eve)).json()).toEqual({ ok: true, stored: true });
    await settleLater();
    expect(db.rows("costsnap_receipt_holders").find((r) => r.sha256 === HE)).toMatchObject({ wallet: carol.address, confirmed: false });
    // The log says the wallet did not prove anything by that upload.
    expect(db.rows("costsnap_audit").find((r) => r.kind === "upload" && r.receipt_sha256 === HE)).toMatchObject({ wallet: carol.address, data: expect.objectContaining({ walletProven: false }) });

    // Even a filed proof of Carol's naming that file is served nothing while the holder is unconfirmed.
    const CAROL_PROOF = signatureOf(3);
    db.put("costsnap_proofs", proofRowOf(CAROL_PROOF, { signer: carol.address, receiptHash: HE, writtenAt: "2026-12-12T10:06:00+00:00" }));
    const session = { authorization: `Bearer ${createSession(carol.address, KEY).session}` };
    const cfg = supabaseConfig()!;
    expect((await postTo(proofFile, "/api/proof/file", { proof: CAROL_PROOF }, session)).status).toBe(404);
    expect((await proofView(new Request(`http://localhost/api/proof/view?sig=${CAROL_PROOF}&k=${viewKey(CAROL_PROOF, KEY)}`))).status).toBe(404);
    expect((await proofsOf(cfg, carol.address))[0]).toMatchObject({ id: CAROL_PROOF, fileStored: false });
    expect(await buildExport(cfg, carol.address)).toMatchObject({ count: 1, files: 0 });
    expect(await sendProof(cfg, CHAT, db.rows("costsnap_proofs").find((r) => r.signature === CAROL_PROOF) as never)).toBe("message");
    expect(calls.some((c) => c.path.startsWith("/storage/") && c.path.endsWith(`/costsnap-receipts/${HE}`) && c.method === "GET")).toBe(false);

    // Carol signs the text herself: her holder row is confirmed, and her proofs show the file from then on.
    writeAttestation.mockResolvedValueOnce("CarolProof1111111111111111111111111111111111111111111111111111111111");
    const signature = Buffer.from(await signBytes(carol.keyPair.privateKey, new TextEncoder().encode(message))).toString("base64");
    expect((await postTo(attest, "/api/attest", { wallet: carol.address, message, token, signature })).status).toBe(200);
    expect(db.rows("costsnap_receipt_holders").find((r) => r.sha256 === HE)).toMatchObject({ confirmed: true });
    expect((await postTo(proofFile, "/api/proof/file", { proof: CAROL_PROOF }, session)).status).toBe(200);
    expect((await proofsOf(cfg, carol.address)).find((p) => p.id === CAROL_PROOF)).toMatchObject({ fileStored: true });
  });
});
