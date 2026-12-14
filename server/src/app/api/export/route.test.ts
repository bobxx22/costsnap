import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleLater } from "@/lib/later";
import { createSession } from "@/lib/session";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { startFakeTelegram, type FakeTelegram } from "@/test/fake-telegram";
import { proofRowOf, signatureOf } from "@/test/proofs";
import { POST } from "./route";

// Every wallet here is made up and new to this file, so the in-memory export counts of other tests do not matter.
const SECRET = "made-up-sponsor-secret";
const HASH = "4d".repeat(32);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 3, 1, 4, 1, 5]);
let walletNo = 0;
/** Base58 letters only (no I, O or l), so each wallet is a valid address. */
const LAST = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const newWallet = () => `Exp${"1".repeat(39)}${LAST[walletNo++]}`;

function post(wallet: string | null, deliver: unknown) {
  return POST(
    new Request("http://localhost/api/export", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-costsnap-device": "export-device",
        ...(wallet ? { authorization: `Bearer ${createSession(wallet, SECRET).session}` } : {}),
      },
      body: JSON.stringify({ deliver }),
    }),
  );
}

let telegram: FakeTelegram;
let db: FakeTables;
let calls: FakeCall[];

function withProofs(wallet: string) {
  db.put("costsnap_proofs", proofRowOf(signatureOf(1), { signer: wallet, receiptHash: HASH, merchant: "Bakery" }), proofRowOf(signatureOf(2), { signer: wallet, sample: true }))
    .put("costsnap_receipt_files", { sha256: HASH, bytes: JPEG.length, content_type: "image/jpeg", first_wallet: wallet, stored_at: "2026-12-12T10:04:00Z" })
    .put("costsnap_receipt_holders", { sha256: HASH, wallet, verified_at: "2026-12-12T10:04:00Z", confirmed: true })
    .putObject("costsnap-receipts", HASH, JPEG, "image/jpeg");
}

beforeEach(async () => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
  telegram = await startFakeTelegram();
  db = new FakeTables();
  calls = fakeSupabase(db.handle).calls;
});

afterEach(async () => {
  await settleLater();
  await telegram.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const exportRows = () => db.rows("costsnap_audit").filter((r) => r.kind === "export");

describe("POST /api/export", () => {
  it("stores the ZIP privately and answers a download link valid an hour", async () => {
    const wallet = newWallet();
    withProofs(wallet);
    const before = Date.now();
    const res = await post(wallet, "download");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: true; count: number; url: string; expiresAt: string };
    expect(body.count).toBe(2);
    expect(body.url).toMatch(new RegExp(`^https://project\\.supabase\\.example/storage/v1/object/sign/costsnap-exports/${wallet}/\\d{8}T\\d{6}Z-[0-9a-f]{12}\\.zip\\?token=made-up-token&download=costsnap-proofs-Exp1-\\d{4}-\\d{2}-\\d{2}\\.zip$`));
    const ttl = Date.parse(body.expiresAt) - before;
    expect(ttl).toBeGreaterThan(3_590_000);
    expect(ttl).toBeLessThanOrEqual(3_601_000);
    const [stored] = [...db.objects].filter(([key]) => key.startsWith("costsnap-exports/"));
    expect(Object.keys(unzipSync(stored![1].bytes)).sort()).toEqual(["README.txt", "proofs.csv", "proofs.json", "receipts/2026-12-12_bakery_4d4d4d4d.jpg"]);
    // Logged before the answer, with the numbers and no file.
    expect(exportRows()).toEqual([expect.objectContaining({ wallet, data: { deliver: "download", count: 2, files: 1, leftOut: 0, bytes: stored![1].bytes.length } })]);
  });

  it("stores nothing for a wallet without proofs, and says there are none (E5)", async () => {
    const wallet = newWallet();
    const res = await post(wallet, "download");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, count: 0, url: null, expiresAt: null });
    expect([...db.objects.keys()].some((key) => key.startsWith("costsnap-exports/"))).toBe(false);
    expect(calls.some((c) => c.method === "POST" && c.path.startsWith("/storage/v1/object/costsnap-exports"))).toBe(false);
    // Still counted, like every export.
    expect(exportRows()).toEqual([expect.objectContaining({ wallet, data: { deliver: "download", count: 0, files: 0, leftOut: 0, stored: false } })]);
  });

  it("allows 10 exports a day per wallet", async () => {
    const wallet = newWallet();
    for (let i = 0; i < 10; i++) expect((await post(wallet, "download")).status).toBe(200);
    const refused = await post(wallet, "download");
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toEqual({ kind: "limit", message: "This wallet has made 10 exports in the last 24 hours. Try again later.", retryable: false });
    expect(exportRows()).toHaveLength(10);
    // Another wallet is not affected.
    expect((await post(newWallet(), "download")).status).toBe(200);
  });

  it("sends the ZIP to the linked chat after answering with the count", async () => {
    const wallet = newWallet();
    withProofs(wallet);
    db.put("costsnap_telegram_links", { wallet, chat_id: 8080, username: null, auto_send: true, linked_at: "2026-12-12T09:00:00Z" });
    const res = await post(wallet, "telegram");
    expect(await res.json()).toEqual({ ok: true, count: 2, url: null, expiresAt: null });
    await settleLater();
    const [doc] = telegram.of("sendDocument");
    expect(doc!.params.chat_id).toBe("8080");
    expect(Object.keys(unzipSync(doc!.files.document!.bytes))).toContain("receipts/2026-12-12_bakery_4d4d4d4d.jpg");
    // Sent straight from memory: nothing stored.
    expect([...db.objects.keys()].some((key) => key.startsWith("costsnap-exports/"))).toBe(false);
    expect(exportRows()).toEqual([expect.objectContaining({ wallet, data: expect.objectContaining({ deliver: "telegram", via: "app", count: 2, files: 1, sentAs: "document" }) })]);
  });

  it("makes one export of a wallet at a time, without counting the one refused (S6)", async () => {
    const wallet = newWallet();
    withProofs(wallet);
    const [a, b] = await Promise.all([post(wallet, "download"), post(wallet, "download")]);
    expect([a.status, b.status].sort()).toEqual([200, 429]);
    const refused = a.status === 429 ? a : b;
    expect((await refused.json()).error).toEqual({ kind: "limit", message: "An export is being made right now. Try again in a minute.", retryable: true });
    expect(exportRows()).toHaveLength(1);
    // Released once done: the next one is made.
    expect((await post(wallet, "download")).status).toBe(200);
  });

  it("keeps the wallet's place while its export goes to Telegram after the answer, and frees it after a failure too (S6)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const wallet = newWallet();
    withProofs(wallet);
    db.put("costsnap_telegram_links", { wallet, chat_id: 8082, username: null, auto_send: true, linked_at: "2026-12-12T09:00:00Z" });
    expect((await post(wallet, "telegram")).status).toBe(200);
    expect((await post(wallet, "download")).status).toBe(429);
    await settleLater();
    expect(telegram.of("sendDocument")).toHaveLength(1);
    db.down.add("costsnap_proofs");
    expect((await post(wallet, "download")).status).toBe(503);
    db.down.clear();
    expect((await post(wallet, "download")).status).toBe(200);
  });

  it("needs a linked chat and the bot for Telegram", async () => {
    const wallet = newWallet();
    const unlinked = await post(wallet, "telegram");
    expect(unlinked.status).toBe(409);
    expect((await unlinked.json()).error.message).toMatch(/Link it in Settings/);
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    expect((await post(wallet, "telegram")).status).toBe(503);
    expect(exportRows()).toEqual([]);
  });

  it("forgets the chat when the bot is blocked, and gives the export back", async () => {
    const wallet = newWallet();
    withProofs(wallet);
    db.put("costsnap_telegram_links", { wallet, chat_id: 8081, username: null, auto_send: true, linked_at: "2026-12-12T09:00:00Z" });
    telegram.fail("sendDocument", 403);
    expect((await post(wallet, "telegram")).status).toBe(200);
    await settleLater();
    expect(db.rows("costsnap_telegram_links")).toEqual([]);
    expect(exportRows()).toEqual([]);
  });

  it("answers 401 without a session, 400 for another delivery, 503 without storage or when it fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const wallet = newWallet();
    expect((await post(null, "download")).status).toBe(401);
    expect((await post(wallet, "email")).status).toBe(400);
    db.down.add("costsnap_proofs");
    expect((await post(wallet, "download")).status).toBe(503);
    vi.stubEnv("SUPABASE_URL", "");
    expect((await post(wallet, "download")).status).toBe(503);
    expect(calls.some((c) => c.path.startsWith("/storage/v1/object/costsnap-exports"))).toBe(false);
  });
});
