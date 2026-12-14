import { createHash, randomBytes, randomUUID } from "node:crypto";
import { generateKeyPairSigner, getBase58Decoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchOption } from "./api";
import { attestationText, parseAttestationText } from "./attestation";
import { audit, latestRead } from "./audit";
import { settleLater } from "./later";
import { clientHashes, clientKey, hashSubject, takeLimit } from "./limits";
import { proofRow, proofsOf, recordProof, savePrepared, textSha256 } from "./proof-index";
import { purgeStaging, purgeUnchecked, runPurge } from "./purge";
import {
  MANUAL_RECEIPT_PREFIX,
  RECEIPTS_BUCKET,
  confirmHolder,
  ensureReceipt,
  heldFile,
  receiptFile,
  stagingLink,
  stagingPath,
  uploadedFile,
} from "./receipt-store";
import { consumeNonce } from "./session";
import {
  download,
  isConflict,
  listObjects,
  removeObjects,
  rest,
  rpc,
  signUpload,
  signedUrl,
  supabaseConfig,
  uploadBytes,
  type SupabaseConfig,
} from "./supabase";

/**
 * Runs against a real Supabase stack (schema.sql applied). Off by default; run with SUPABASE_TEST_URL and
 * SUPABASE_TEST_KEY set to a local development stack, never a production project: every row and object it makes is
 * random and is deleted again.
 */
const TEST_URL = process.env.SUPABASE_TEST_URL;
const TEST_KEY = process.env.SUPABASE_TEST_KEY;

// The Seeker lookup would leave the machine: it is not what these tests are about.
vi.mock("@solana-mobile/skr-genesis-token", () => ({ getSeekerGenesisTokens: vi.fn(async () => []) }));

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const randomSignature = () => getBase58Decoder().decode(new Uint8Array(randomBytes(64)));

/** PUTs bytes to an upload link the way the phone does. */
function putFile(url: string, bytes: Uint8Array, contentType: string) {
  return fetch(url, { method: "PUT", headers: { "content-type": contentType, "x-upsert": "true" }, body: new Uint8Array(bytes) });
}

describe.skipIf(!TEST_URL || !TEST_KEY)("Supabase on a local stack", () => {
  let cfg: SupabaseConfig;
  let wallet: string;

  beforeEach(async () => {
    vi.stubEnv("SUPABASE_URL", TEST_URL ?? "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", TEST_KEY ?? "");
    vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
    cfg = supabaseConfig()!;
    wallet = (await generateKeyPairSigner()).address;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("stores, reads, links, lists and deletes objects; an upload link never replaces a stored object", async () => {
    const bytes = new Uint8Array(Buffer.from(`${MANUAL_RECEIPT_PREFIX}live test ${randomUUID()}\n`));
    const hash = sha256(bytes);
    try {
      const link = await signUpload(cfg, RECEIPTS_BUCKET, hash);
      expect((await putFile(link.url, bytes, "text/plain")).ok).toBe(true);
      expect(await download(cfg, RECEIPTS_BUCKET, hash)).toEqual(Buffer.from(bytes));
      // Asked to replace it, the same link is refused: the stored file stays as it was.
      expect((await putFile(link.url, new Uint8Array(Buffer.from(`${MANUAL_RECEIPT_PREFIX}swapped`)), "text/plain")).ok).toBe(false);
      expect(await download(cfg, RECEIPTS_BUCKET, hash)).toEqual(Buffer.from(bytes));
      // A type outside the bucket's list is refused by storage itself.
      const other = await signUpload(cfg, RECEIPTS_BUCKET, sha256(randomUUID()));
      expect((await putFile(other.url, new Uint8Array(Buffer.from("GIF89a")), "image/gif")).ok).toBe(false);

      const signed = await signedUrl(cfg, RECEIPTS_BUCKET, hash, 60);
      expect(new Uint8Array(await (await fetch(signed)).arrayBuffer())).toEqual(bytes);

      // The server's own write without upsert never replaces it either: storage answers a conflict.
      const again = await uploadBytes(cfg, RECEIPTS_BUCKET, hash, new Uint8Array(Buffer.from(`${MANUAL_RECEIPT_PREFIX}other`)), "text/plain").catch((e: unknown) => e);
      expect(isConflict(again)).toBe(true);
      expect(await download(cfg, RECEIPTS_BUCKET, hash)).toEqual(Buffer.from(bytes));
    } finally {
      expect(await removeObjects(cfg, RECEIPTS_BUCKET, [hash])).toEqual([hash]);
    }
    expect(await download(cfg, RECEIPTS_BUCKET, hash)).toBeNull();

    const folder = `live-test-${randomUUID()}`;
    await uploadBytes(cfg, "costsnap-exports", `${folder}/a.zip`, new Uint8Array([0x50, 0x4b, 3, 4]), "application/zip");
    const listed = await listObjects(cfg, "costsnap-exports", folder);
    expect(listed).toEqual([{ name: "a.zip", createdAt: expect.any(String), size: 4, mimetype: "application/zip" }]);
    expect(await removeObjects(cfg, "costsnap-exports", [`${folder}/a.zip`])).toEqual([`${folder}/a.zip`]);
  }, 30_000);

  it("holds a receipt for a wallet only after reading its own staging upload back, and stores it under the final path itself", async () => {
    const bytes = new Uint8Array(Buffer.from(`${MANUAL_RECEIPT_PREFIX}merchant: Live Test Cafe\ntotal: 12.00 EUR\n${randomUUID()}\n`));
    const hash = sha256(bytes);
    const badHash = sha256(`another file ${randomUUID()}`);
    const other = (await generateKeyPairSigner()).address;
    const staged = [stagingPath(wallet, hash), stagingPath(other, hash), stagingPath(wallet, badHash)];
    try {
      expect(await ensureReceipt(cfg, hash, wallet)).toEqual({ stored: false, rejected: null, removed: false });
      const link = await stagingLink(cfg, hash, wallet);
      expect(link).toContain(`/upload/sign/${RECEIPTS_BUCKET}/${stagingPath(wallet, hash)}?`);
      expect((await rest(cfg, "select", "costsnap_staging", { query: { select: "wallet,sha256", path: `eq.${stagingPath(wallet, hash)}` } })).rows).toEqual([{ wallet, sha256: hash }]);
      expect((await putFile(link, bytes, "text/plain")).ok).toBe(true);
      // A repeated PUT (its answer lost) still works on a staging link.
      expect((await putFile(link, bytes, "text/plain")).ok).toBe(true);
      expect(await receiptFile(cfg, hash)).toBeNull();

      expect(await ensureReceipt(cfg, hash, wallet)).toEqual({ stored: true, via: "verified", bytes: bytes.length, contentType: "text/plain" });
      expect(await receiptFile(cfg, hash)).toMatchObject({ sha256: hash, bytes: bytes.length, content_type: "text/plain", first_wallet: wallet });
      // A new holder starts unconfirmed (the column's default): not served until the wallet's signature confirms it.
      expect(await uploadedFile(cfg, hash, wallet)).toMatchObject({ sha256: hash, confirmed: false });
      expect(await heldFile(cfg, hash, wallet)).toBeNull();
      expect(await confirmHolder(cfg, hash, wallet)).toBe(true);
      expect(await heldFile(cfg, hash, wallet)).toMatchObject({ sha256: hash, contentType: "text/plain", verifiedAt: expect.any(String) });
      expect(await download(cfg, RECEIPTS_BUCKET, hash)).toEqual(Buffer.from(bytes));
      // The staging object is gone; its row stays for the clean-up (E1).
      expect(await download(cfg, RECEIPTS_BUCKET, stagingPath(wallet, hash))).toBeNull();
      expect((await rest(cfg, "select", "costsnap_staging", { query: { select: "path", path: `eq.${stagingPath(wallet, hash)}` } })).rows).toEqual([
        { path: stagingPath(wallet, hash) },
      ]);
      expect(await ensureReceipt(cfg, hash, wallet)).toEqual({ stored: true, via: "held" });

      // Another wallet that only knows the hash holds nothing until it uploads the bytes itself (S1). The stored copy
      // is not replaced: storage refuses the server's write without upsert, and the row vouches for it.
      expect(await ensureReceipt(cfg, hash, other)).toEqual({ stored: false, rejected: null, removed: false });
      expect(await heldFile(cfg, hash, other)).toBeNull();
      expect((await putFile(await stagingLink(cfg, hash, other), bytes, "text/plain")).ok).toBe(true);
      expect(await ensureReceipt(cfg, hash, other)).toMatchObject({ stored: true, via: "verified" });
      expect(await uploadedFile(cfg, hash, other)).toMatchObject({ confirmed: false });
      expect(await download(cfg, RECEIPTS_BUCKET, hash)).toEqual(Buffer.from(bytes));

      // A bad upload costs only its staging object (S2).
      expect((await putFile(await stagingLink(cfg, badHash, wallet), bytes, "text/plain")).ok).toBe(true);
      expect(await ensureReceipt(cfg, badHash, wallet)).toEqual({ stored: false, rejected: "wrong_hash", removed: true });
      expect(await download(cfg, RECEIPTS_BUCKET, stagingPath(wallet, badHash))).toBeNull();
      expect(await download(cfg, RECEIPTS_BUCKET, badHash)).toBeNull();
      expect(await receiptFile(cfg, badHash)).toBeNull();
      expect(await download(cfg, RECEIPTS_BUCKET, hash)).toEqual(Buffer.from(bytes));
    } finally {
      await rest(cfg, "delete", "costsnap_receipt_holders", { query: { sha256: `in.(${hash},${badHash})` } });
      await rest(cfg, "delete", "costsnap_receipt_files", { query: { sha256: `in.(${hash},${badHash})` } });
      await rest(cfg, "delete", "costsnap_staging", { query: { sha256: `in.(${hash},${badHash})` } });
      await removeObjects(cfg, RECEIPTS_BUCKET, [hash, badHash, ...staged]);
    }
  }, 30_000);

  it("counts upload checks and links in the database as their own kind, per phone and network", async () => {
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "made-up-sponsor-secret");
    const device = `live-test-${randomUUID()}`;
    const deviceHash = hashSubject("device", `id:${device}`);
    try {
      expect(await takeLimit("upload", { device, ip: null })).toEqual({ ok: true });
      const { rows } = await rest(cfg, "select", "costsnap_limit_events", { query: { select: "kind,wallet_hash", device_hash: `eq.${deviceHash}` } });
      expect(rows).toEqual([{ kind: "upload", wallet_hash: null }]);
    } finally {
      await rest(cfg, "delete", "costsnap_limit_events", { query: { device_hash: `eq.${deviceHash}` } });
    }
  });

  it("replaces never-checked bytes under a final path, and stores a file again whose object went (E6)", async () => {
    const bytes = new Uint8Array(Buffer.from(`${MANUAL_RECEIPT_PREFIX}merchant: Live Test Cafe\ntotal: 9.00 EUR\n${randomUUID()}\n`));
    const hash = sha256(bytes);
    const other = (await generateKeyPairSigner()).address;
    try {
      // Bytes that are not the file, left under its final path by a link from before staging paths, with no row.
      await uploadBytes(cfg, RECEIPTS_BUCKET, hash, new Uint8Array(Buffer.from(`${MANUAL_RECEIPT_PREFIX}junk ${randomUUID()}`)), "text/plain");
      expect((await putFile(await stagingLink(cfg, hash, wallet), bytes, "text/plain")).ok).toBe(true);
      expect(await ensureReceipt(cfg, hash, wallet)).toMatchObject({ stored: true, via: "verified" });
      expect(await download(cfg, RECEIPTS_BUCKET, hash)).toEqual(Buffer.from(bytes));

      // The object goes but its row stays (a clean-up whose row delete failed): the next check stores it again.
      await removeObjects(cfg, RECEIPTS_BUCKET, [hash]);
      expect((await putFile(await stagingLink(cfg, hash, other), bytes, "text/plain")).ok).toBe(true);
      expect(await ensureReceipt(cfg, hash, other)).toMatchObject({ stored: true, via: "verified" });
      expect(await download(cfg, RECEIPTS_BUCKET, hash)).toEqual(Buffer.from(bytes));
    } finally {
      await rest(cfg, "delete", "costsnap_receipt_holders", { query: { sha256: `eq.${hash}` } });
      await rest(cfg, "delete", "costsnap_receipt_files", { query: { sha256: `eq.${hash}` } });
      await rest(cfg, "delete", "costsnap_staging", { query: { sha256: `eq.${hash}` } });
      await removeObjects(cfg, RECEIPTS_BUCKET, [hash, stagingPath(wallet, hash), stagingPath(other, hash)]);
    }
  }, 30_000);

  it("runs the daily clean-up: old staging uploads, files no proof names, but never a file a proof names", async () => {
    const day = 86_400_000;
    const old = new Date(Date.now() - 8 * day).toISOString();
    const file = (name: string) => new Uint8Array(Buffer.from(`${MANUAL_RECEIPT_PREFIX}${name} ${randomUUID()}\n`));
    const unused = file("unused");
    const named = file("named");
    const sent = file("sent");
    const unconfirmed = file("unconfirmed");
    const stale = file("stale upload");
    const unchecked = file("never checked");
    const [unusedHash, namedHash, sentHash, unconfirmedHash, staleHash, uncheckedHash] = [unused, named, sent, unconfirmed, stale, unchecked].map((b) =>
      sha256(b),
    ) as [string, string, string, string, string, string];
    const signature = randomSignature();
    try {
      for (const [hash, bytes] of [
        [unusedHash, unused],
        [namedHash, named],
        [sentHash, sent],
        [unconfirmedHash, unconfirmed],
      ] as const) {
        await uploadBytes(cfg, RECEIPTS_BUCKET, hash, bytes, "text/plain");
        await rest(cfg, "insert", "costsnap_receipt_files", { body: { sha256: hash, bytes: bytes.length, content_type: "text/plain", first_wallet: wallet, stored_at: old } });
        await rest(cfg, "insert", "costsnap_receipt_holders", { body: { sha256: hash, wallet, verified_at: old, confirmed: true } });
      }
      // Proofs that went out but were never filed (E3): one logged as sent, one that Solana had not confirmed yet.
      await rest(cfg, "insert", "costsnap_audit", {
        body: [
          { kind: "attest_sent", wallet, receipt_sha256: sentHash, proof_signature: randomSignature(), at: old, data: { sample: false } },
          { kind: "attest_failed", wallet, receipt_sha256: unconfirmedHash, proof_signature: null, at: old, data: { reason: "unconfirmed" } },
          { kind: "attest_failed", wallet, receipt_sha256: unusedHash, proof_signature: null, at: old, data: { reason: "refused" } },
        ],
      });
      // An object under a final path with no row, as an upload link from before staging paths left it (E6).
      await uploadBytes(cfg, RECEIPTS_BUCKET, uncheckedHash, unchecked, "text/plain");
      const text = attestationText({
        signer: wallet,
        receiptHash: namedHash,
        receipt: { amount: 12, currency: "EUR", date: "2026-12-05", time: "10:00", timeZone: "Europe/Lisbon" },
        payment: { signature: randomSignature(), payer: wallet, amount: 13.3, symbol: "USDC", time: "2026-12-05T10:02:00Z" },
        rate: { fiat: 0.9, currency: "EUR", usd: 1, granularity: "hourly", at: "2026-12-05T10:00:00Z", source: "CoinGecko hourly price" },
        fx: null,
        value: 11.97,
        sample: false,
        issuedAt: "2026-12-05T10:05:00Z",
      });
      await recordProof(cfg, { signature, text, parsed: parseAttestationText(text)!, network: "mainnet" });
      const stalePath = stagingPath(wallet, staleHash);
      await uploadBytes(cfg, RECEIPTS_BUCKET, stalePath, stale, "text/plain");
      await rest(cfg, "insert", "costsnap_staging", { body: { path: stalePath, wallet, sha256: staleHash, created_at: new Date(Date.now() - 4 * 3_600_000).toISOString() } });

      const report = await runPurge(cfg);
      expect(report).toMatchObject({ ok: true, failed: [], skipped: [] });
      for (const n of Object.values(report.counts)) expect(Number.isInteger(n)).toBe(true);
      expect(report.counts.staging).toBeGreaterThanOrEqual(1);
      expect(report.counts.unusedFiles).toBeGreaterThanOrEqual(1);

      expect(await download(cfg, RECEIPTS_BUCKET, stalePath)).toBeNull();
      expect(await download(cfg, RECEIPTS_BUCKET, unusedHash)).toBeNull();
      expect(await receiptFile(cfg, unusedHash)).toBeNull();
      expect(await heldFile(cfg, unusedHash, wallet)).toBeNull();
      // The files a proof names stay, held by their wallet: a filed proof, a proof sent but never filed, and one that
      // Solana had not confirmed when the server stopped waiting.
      for (const [hash, bytes] of [
        [namedHash, named],
        [sentHash, sent],
        [unconfirmedHash, unconfirmed],
      ] as const) {
        expect(await download(cfg, RECEIPTS_BUCKET, hash)).toEqual(Buffer.from(bytes));
        expect(await heldFile(cfg, hash, wallet)).toMatchObject({ sha256: hash });
      }
      // Three hours after it was written, the object no row names goes; the stored files stay.
      expect(await download(cfg, RECEIPTS_BUCKET, uncheckedHash)).toEqual(Buffer.from(unchecked));
      expect(await purgeUnchecked(cfg, Date.now() + 4 * 3_600_000)).toBeGreaterThanOrEqual(1);
      expect(await download(cfg, RECEIPTS_BUCKET, uncheckedHash)).toBeNull();
      expect(await download(cfg, RECEIPTS_BUCKET, namedHash)).toEqual(Buffer.from(named));
    } finally {
      await rest(cfg, "delete", "costsnap_proofs", { query: { signature: `eq.${signature}` } });
      await rest(cfg, "delete", "costsnap_receipt_holders", { query: { wallet: `eq.${wallet}` } });
      await rest(cfg, "delete", "costsnap_receipt_files", {
        query: { sha256: `in.(${unusedHash},${namedHash},${sentHash},${unconfirmedHash},${staleHash},${uncheckedHash})` },
      });
      await rest(cfg, "delete", "costsnap_staging", { query: { wallet: `eq.${wallet}` } });
      await rest(cfg, "delete", "costsnap_audit", { query: { wallet: `eq.${wallet}` } });
      await removeObjects(cfg, RECEIPTS_BUCKET, [unusedHash, namedHash, sentHash, unconfirmedHash, uncheckedHash, stagingPath(wallet, staleHash)]);
    }
  }, 60_000);

  it("deletes many staging rows in one run, each request within what the gateway takes", async () => {
    // Every checked upload leaves its staging row for the clean-up now: 120 rows whose links ran out four hours ago.
    const old = new Date(Date.now() - 4 * 3_600_000).toISOString();
    const rows = Array.from({ length: 120 }, (_, i) => {
      const hash = sha256(`staging row ${i} ${randomUUID()}`);
      return { path: stagingPath(wallet, hash), wallet, sha256: hash, created_at: old };
    });
    try {
      await rest(cfg, "insert", "costsnap_staging", { body: rows });
      expect(await purgeStaging(cfg, Date.now())).toBeGreaterThanOrEqual(120);
      expect((await rest(cfg, "select", "costsnap_staging", { query: { select: "path", wallet: `eq.${wallet}` } })).rows).toEqual([]);
    } finally {
      await rest(cfg, "delete", "costsnap_staging", { query: { wallet: `eq.${wallet}` } });
    }
  }, 30_000);

  it("files a written proof with the fields prepared for its text, lists it, counts it and logs the reading", async () => {
    const { accountOf } = await import("./account");
    const receiptHash = sha256(randomUUID());
    const signature = randomSignature();
    const text = attestationText({
      signer: wallet,
      receiptHash,
      receipt: { amount: 12, currency: "EUR", date: "2026-12-12", time: "10:00", timeZone: "Europe/Lisbon" },
      payment: { signature: randomSignature(), payer: wallet, amount: 13.3, symbol: "USDC", time: "2026-12-12T10:02:00Z" },
      rate: { fiat: 0.9, currency: "EUR", usd: 1, granularity: "hourly", at: "2026-12-12T10:00:00Z", source: "CoinGecko hourly price" },
      fx: { usdToFiat: 0.9, at: "2026-12-12T10:00:00Z", source: "CoinGecko" },
      value: 11.97,
      sample: false,
      issuedAt: "2026-12-12T10:05:00Z",
    });
    const parsed = parseAttestationText(text)!;
    const fields = { date: "2026-12-12", time: "10:00", timeZone: "Europe/Lisbon", amount: 12, currency: "EUR", merchant: "Live Test Cafe", unsure: [] };
    const option = {
      candidate: { payment: {}, score: 1, reasons: [] },
      valuation: { receipt: fields, payment: {}, rate: {}, valueInReceiptCurrency: 11.97, gapToReceipt: 0.03, ifBookedAt: { dayAverage: null, today: null } },
      attestation: { message: text, token: "seal" },
    } as unknown as MatchOption;
    try {
      await savePrepared(cfg, wallet, [option]);
      await savePrepared(cfg, wallet, [option]);
      await recordProof(cfg, { signature, text, parsed, network: "mainnet" });
      await recordProof(cfg, { signature, text, parsed, network: "mainnet" });
      expect(await proofRow(cfg, signature)).toMatchObject({ signer: wallet, receipt_sha256: receiptHash, sample: false, text, fields });

      const proofs = await proofsOf(cfg, wallet);
      expect(proofs).toHaveLength(1);
      expect(proofs[0]).toMatchObject({ id: signature, signer: wallet, receiptHash, fileStored: false, verifyUrl: `https://proofs.example/p/${signature}` });
      expect(proofs[0]!.valuation.receipt.merchant).toBe("Live Test Cafe");

      const account = await accountOf(wallet);
      expect(account).toMatchObject({ proofCount: 1, features: { storage: true }, telegram: { linked: false }, identity: { status: "none" } });

      const reader = new Request("http://localhost/api/read", { headers: { "x-costsnap-device": "live-test-device" } });
      audit(reader, { kind: "read", receiptSha256: receiptHash, data: { ok: true, fields } });
      await settleLater();
      expect(await latestRead(cfg, receiptHash, clientHashes(clientKey(reader.headers)))).toEqual({ id: expect.any(Number), data: { ok: true, fields } });
      // Another phone's reading is not this one's.
      expect(await latestRead(cfg, receiptHash, clientHashes(clientKey(new Headers({ "x-costsnap-device": "another-device" }))))).toBeNull();
    } finally {
      await rest(cfg, "delete", "costsnap_proofs", { query: { signature: `eq.${signature}` } });
      await rest(cfg, "delete", "costsnap_prepared", { query: { text_sha256: `eq.${textSha256(text)}` } });
      await rest(cfg, "delete", "costsnap_audit", { query: { receipt_sha256: `eq.${receiptHash}` } });
    }
  }, 30_000);

  it("uses up a Telegram link code once, and never an expired one", async () => {
    const code = randomBytes(18).toString("base64url");
    const expired = randomBytes(18).toString("base64url");
    try {
      await rest(cfg, "insert", "costsnap_telegram_codes", {
        body: [
          { code, wallet, expires_at: new Date(Date.now() + 15 * 60_000).toISOString() },
          { code: expired, wallet, expires_at: new Date(Date.now() - 60_000).toISOString() },
        ],
      });
      expect(await rpc(cfg, "costsnap_take_telegram_code", { p_code: code })).toBe(wallet);
      expect(await rpc(cfg, "costsnap_take_telegram_code", { p_code: code })).toBeNull();
      expect(await rpc(cfg, "costsnap_take_telegram_code", { p_code: expired })).toBeNull();
      expect(await rpc(cfg, "costsnap_take_telegram_code", { p_code: "no-such-code" })).toBeNull();
    } finally {
      await rest(cfg, "delete", "costsnap_telegram_codes", { query: { wallet: `eq.${wallet}` } });
    }
  });

  it("lets a sign-in text be used once", async () => {
    const nonce = randomBytes(16).toString("base64url");
    try {
      expect(await consumeNonce(nonce, wallet)).toBe("fresh");
      expect(await consumeNonce(nonce, wallet)).toBe("replay");
    } finally {
      await rest(cfg, "delete", "costsnap_sign_in_nonces", { query: { nonce: `eq.${nonce}` } });
    }
  });
});
