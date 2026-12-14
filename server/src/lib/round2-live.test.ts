import { createHash, randomBytes, randomUUID } from "node:crypto";
import { generateKeyPairSigner, getBase58Decoder } from "@solana/kit";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_BOT_TOKEN, startFakeTelegram, type FakeTelegram } from "@/test/fake-telegram";
import { proofTextOf } from "@/test/proofs";
import { parseAttestationText } from "./attestation";
import { auditNow } from "./audit";
import { buildExport, EXPORTS_BUCKET, removeOldExports, storeExport, takeExport, exportLogged } from "./export";
import { applyIdentityEvent, approvedIdentity, identityRow } from "./identity";
import { settleLater } from "./later";
import { proofRow, recordProof } from "./proof-index";
import { MANUAL_RECEIPT_PREFIX, RECEIPTS_BUCKET, receiptLink } from "./receipt-store";
import { listObjects, removeObjects, rest, supabaseConfig, uploadBytes, type SupabaseConfig } from "./supabase";
import { deliverNewProof, linkOf, linksOfChat, newLinkCode, saveLink, setAutoSend, takeLinkCode, unlinkChat } from "./telegram";

/**
 * Round-2 paths against a real Supabase stack (schema.sql applied): identity events, Telegram codes, links and
 * delivery, exports and links to stored files. Off by default; run with SUPABASE_TEST_URL and SUPABASE_TEST_KEY set to a
 * local development stack, never a production project. Every row and object is random and deleted again; Telegram is a
 * fake server on this machine.
 */
const TEST_URL = process.env.SUPABASE_TEST_URL;
const TEST_KEY = process.env.SUPABASE_TEST_KEY;

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const randomSignature = () => getBase58Decoder().decode(new Uint8Array(randomBytes(64)));
const fromNobody = { headers: new Headers() };

describe.skipIf(!TEST_URL || !TEST_KEY)("round 2 on a local stack", () => {
  let cfg: SupabaseConfig;
  let wallet: string;

  beforeEach(async () => {
    vi.stubEnv("SUPABASE_URL", TEST_URL ?? "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", TEST_KEY ?? "");
    vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "made-up-sponsor-secret");
    cfg = supabaseConfig()!;
    wallet = (await generateKeyPairSigner()).address;
  });

  afterEach(async () => {
    await settleLater();
    await rest(cfg, "delete", "costsnap_audit", { query: { wallet: `eq.${wallet}` } });
    vi.unstubAllEnvs();
  });

  it("records identity events in Didit's order, statuses with spaces included", async () => {
    const session = randomUUID();
    const at = (s: number) => (Date.UTC(2026, 11, 16, 15, 0, 0) / 1000 + s) * 1000;
    try {
      await rest(cfg, "insert", "costsnap_identity", {
        body: { wallet, session_id: session, status: "Not Started", environment: null, updated_at: new Date(at(0)).toISOString() },
      });
      const event = (status: string, s: number) => ({ wallet, sessionId: session, status, environment: "sandbox", createdAt: at(s) });
      expect(await applyIdentityEvent(cfg, event("In Progress", 10))).toBe("applied");
      expect(await applyIdentityEvent(cfg, event("In Review", 20))).toBe("applied");
      expect(await applyIdentityEvent(cfg, event("Awaiting User", 15))).toBe("older");
      expect(await applyIdentityEvent(cfg, event("In Review", 25))).toBe("unchanged");
      expect(await applyIdentityEvent(cfg, event("Approved", 30))).toBe("applied");
      expect(await applyIdentityEvent(cfg, { ...event("Declined", 40), sessionId: randomUUID() })).toBe("unknown_session");
      expect(await identityRow(cfg, wallet)).toMatchObject({
        status: "Approved",
        environment: "sandbox",
        event_at: expect.stringMatching(/^2026-12-16T15:00:30/),
        approved_at: expect.stringMatching(/^2026-12-16T15:00:30/),
        updated_at: expect.stringMatching(/^2026-12-16T15:00:30/),
      });
      expect(await approvedIdentity(cfg, wallet)).toEqual({ at: "2026-12-16T15:00:30.000Z", testMode: true });
    } finally {
      await rest(cfg, "delete", "costsnap_identity", { query: { wallet: `eq.${wallet}` } });
    }
  });

  describe("with a fake Telegram", () => {
    let telegram: FakeTelegram;
    beforeAll(async () => {
      telegram = await startFakeTelegram();
    });
    afterAll(async () => {
      await telegram.close();
    });
    beforeEach(() => {
      // beforeAll's stubs are undone after each test: set them again.
      vi.stubEnv("TELEGRAM_API_URL", telegram.url);
      vi.stubEnv("TELEGRAM_BOT_TOKEN", FAKE_BOT_TOKEN);
    });

    it("links a chat with a one-time code, changes and removes the link", async () => {
      const chat = 900_000_000 + Math.floor(Math.random() * 1_000_000);
      try {
        const { code, expiresAt } = await newLinkCode(cfg, wallet);
        expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);
        expect(await takeLinkCode(cfg, code)).toBe(wallet);
        expect(await takeLinkCode(cfg, code)).toBeNull();
        await saveLink(cfg, wallet, chat, "ann_example");
        expect(await linkOf(cfg, wallet)).toEqual({ wallet, chat_id: chat, username: "ann_example", auto_send: true });
        expect(await setAutoSend(cfg, wallet, false)).toMatchObject({ auto_send: false });
        await saveLink(cfg, wallet, chat, null);
        expect(await linkOf(cfg, wallet)).toMatchObject({ username: null, auto_send: false });
        expect((await linksOfChat(cfg, chat)).map((l) => l.wallet)).toEqual([wallet]);
        expect(await unlinkChat(cfg, chat)).toEqual([wallet]);
        expect(await linkOf(cfg, wallet)).toBeNull();
      } finally {
        await rest(cfg, "delete", "costsnap_telegram_codes", { query: { wallet: `eq.${wallet}` } });
        await rest(cfg, "delete", "costsnap_telegram_links", { query: { wallet: `eq.${wallet}` } });
      }
    });

    it("delivers a new proof with its receipt file once, and builds, stores and links an export of it", async () => {
      const chat = 800_000_000 + Math.floor(Math.random() * 1_000_000);
      const file = new Uint8Array(Buffer.from(`${MANUAL_RECEIPT_PREFIX}merchant: Live Test Cafe\ntotal: 12.40 EUR\n${randomUUID()}\n`));
      const hash = sha256(file);
      const signature = randomSignature();
      const text = proofTextOf({ signer: wallet, receiptHash: hash });
      const paths: string[] = [];
      try {
        await uploadBytes(cfg, RECEIPTS_BUCKET, hash, file, "text/plain");
        await rest(cfg, "insert", "costsnap_receipt_files", { body: { sha256: hash, bytes: file.length, content_type: "text/plain", first_wallet: wallet } });
        // Confirmed: the wallet signed the proof (an unconfirmed holder is never served).
        await rest(cfg, "insert", "costsnap_receipt_holders", { body: { sha256: hash, wallet, confirmed: true } });
        await recordProof(cfg, { signature, text, parsed: parseAttestationText(text)!, network: "mainnet" });
        await saveLink(cfg, wallet, chat, null);

        const results = await Promise.all([deliverNewProof(cfg, signature, fromNobody), deliverNewProof(cfg, signature, fromNobody)]);
        expect(results.sort()).toEqual(["already_sent", "sent"]);
        expect((await proofRow(cfg, signature))!.telegram_sent_at).toEqual(expect.any(String));
        expect(telegram.of("sendMessage").filter((c) => c.params.chat_id === chat)).toHaveLength(1);

        const built = await buildExport(cfg, wallet);
        expect(built).toMatchObject({ count: 1, files: 1, leftOut: 0 });
        const files = unzipSync(built.zip);
        const receipt = Object.keys(files).find((f) => f.startsWith("receipts/"))!;
        expect(receipt).toBe(`receipts/2026-12-12_receipt_${hash.slice(0, 8)}.txt`);
        expect(files[receipt]).toEqual(file);
        expect(strFromU8(files["proofs.csv"]!)).toContain(signature);

        const stored = await storeExport(cfg, wallet, built.zip);
        paths.push(stored.path);
        const download = await fetch(stored.url);
        expect(download.status).toBe(200);
        expect(download.headers.get("content-disposition")).toMatch(/^attachment; filename=costsnap-proofs-/);
        expect(new Uint8Array(await download.arrayBuffer())).toEqual(built.zip);
        // Older than an hour an hour from now: deleted.
        expect(await removeOldExports(cfg, wallet, Date.now() + 61 * 60_000)).toBe(1);
        expect(await listObjects(cfg, EXPORTS_BUCKET, wallet)).toEqual([]);

        const view = await fetch(`${await receiptLink(cfg, hash, 60)}&download=receipt.txt`);
        expect(view.headers.get("content-disposition")).toMatch(/^attachment; filename=receipt\.txt/);
        expect(new Uint8Array(await view.arrayBuffer())).toEqual(file);
      } finally {
        await removeObjects(cfg, EXPORTS_BUCKET, paths);
        await removeObjects(cfg, RECEIPTS_BUCKET, [hash]);
        await rest(cfg, "delete", "costsnap_receipt_holders", { query: { sha256: `eq.${hash}` } });
        await rest(cfg, "delete", "costsnap_receipt_files", { query: { sha256: `eq.${hash}` } });
        await rest(cfg, "delete", "costsnap_proofs", { query: { signature: `eq.${signature}` } });
        await rest(cfg, "delete", "costsnap_telegram_links", { query: { wallet: `eq.${wallet}` } });
      }
    }, 30_000);
  });

  it("counts a wallet's exports of the last 24 hours from the activity log", async () => {
    const event = { kind: "export" as const, wallet, data: { deliver: "download", count: 0 } };
    for (let i = 0; i < 9; i++) await auditNow(fromNobody, event);
    await rest(cfg, "insert", "costsnap_audit", { body: { kind: "export", wallet, at: new Date(Date.now() - 25 * 3_600_000).toISOString(), data: {} } });
    expect(await takeExport(cfg, wallet)).toBe(true);
    await auditNow(fromNobody, event);
    exportLogged(wallet);
    expect(await takeExport(cfg, wallet)).toBe(false);
  });
});
