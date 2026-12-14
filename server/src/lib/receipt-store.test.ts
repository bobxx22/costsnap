import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import {
  confirmHolder,
  ensureReceipt,
  heldFile,
  heldFilesOf,
  isStagingPath,
  MANUAL_RECEIPT_PREFIX,
  MAX_RECEIPT_BYTES,
  RECEIPTS_BUCKET,
  sniffReceipt,
  stagingLink,
  stagingPath,
  uploadedFile,
} from "./receipt-store";
import { SAMPLE } from "./sample";
import { supabaseConfig } from "./supabase";

// Files below are a few made-up bytes with the right signatures; the wallets are made up.
const ALICE = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const BOB = "Bx7Wd9F4h2Kq8zLmN3pR5tV6yA1cE2gH4jK6mP8qS9u";
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const bytesOf = (...parts: Array<string | number[]>) =>
  new Uint8Array(Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p)))));

const JPEG = bytesOf([0xff, 0xd8, 0xff, 0xe0], "receipt photo");
const PNG = bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "png");
const WEBP = bytesOf("RIFF", [0, 0, 0, 0], "WEBPVP8 ");
/** An ISO box: size, "ftyp", major brand, minor version, compatible brands. */
const ftyp = (major: string, ...compatible: string[]) => {
  const size = 16 + 4 * compatible.length;
  return bytesOf([0, 0, 0, size], "ftyp", major, [0, 0, 0, 0], compatible.join(""), "rest of the file");
};
const PDF = bytesOf("\n\n%PDF-1.7\n1 0 obj");
const MANUAL = bytesOf(`${MANUAL_RECEIPT_PREFIX}merchant: Kavarnia\ntotal: 346.50 UAH\n`);
const HASH = sha(JPEG);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("receipt types, from the bytes", () => {
  it("knows JPEG, PNG, WebP, HEIC, HEIF, PDF and receipts typed by hand", () => {
    expect(sniffReceipt(JPEG)).toBe("image/jpeg");
    expect(sniffReceipt(PNG)).toBe("image/png");
    expect(sniffReceipt(WEBP)).toBe("image/webp");
    for (const brand of ["heic", "heix", "heim", "heis", "hevc", "hevx"]) expect(sniffReceipt(ftyp(brand))).toBe("image/heic");
    for (const brand of ["mif1", "msf1"]) expect(sniffReceipt(ftyp(brand))).toBe("image/heif");
    // A HEIC whose major brand is generic names heic among its compatible brands.
    expect(sniffReceipt(ftyp("isom", "mif1", "heic"))).toBe("image/heif");
    expect(sniffReceipt(ftyp("isom", "heic"))).toBe("image/heic");
    expect(sniffReceipt(PDF)).toBe("application/pdf");
    expect(sniffReceipt(MANUAL)).toBe("text/plain");
  });

  it("refuses everything else", () => {
    expect(sniffReceipt(bytesOf("GIF89a"))).toBeNull();
    expect(sniffReceipt(ftyp("isom", "mp42"))).toBeNull();
    expect(sniffReceipt(bytesOf("x".repeat(1100), "%PDF-1.7"))).toBeNull();
    expect(sniffReceipt(bytesOf("plain text without the line"))).toBeNull();
    // A typed receipt is small and is text.
    expect(sniffReceipt(bytesOf(MANUAL_RECEIPT_PREFIX, "x".repeat(9000)))).toBeNull();
    expect(sniffReceipt(bytesOf(MANUAL_RECEIPT_PREFIX, [0xff, 0xfe, 0x00]))).toBeNull();
    // Mentioning a PDF inside a typed receipt keeps it text.
    expect(sniffReceipt(bytesOf(MANUAL_RECEIPT_PREFIX, "merchant: %PDF-Shop\n"))).toBe("text/plain");
    expect(sniffReceipt(new Uint8Array(0))).toBeNull();
  });
});

describe("staging paths", () => {
  it("are per wallet and never a final path", () => {
    expect(stagingPath(ALICE, HASH)).toBe(`incoming/${ALICE}/${HASH}`);
    expect(isStagingPath(stagingPath(ALICE, HASH))).toBe(true);
    for (const path of [HASH, `incoming/${ALICE}`, `incoming/../${HASH}`, `incoming/${ALICE}/${HASH}/x`, `incoming/${ALICE}/${HASH.toUpperCase()}`]) {
      expect(isStagingPath(path)).toBe(false);
    }
    expect(() => stagingPath("../x", HASH)).toThrow();
    expect(() => stagingPath(ALICE, "not-a-hash")).toThrow();
  });
});

/** The fake project, its calls, and the config pointing at it. */
function project() {
  const db = new FakeTables();
  const { calls } = fakeSupabase(db.handle);
  return { db, calls, cfg: supabaseConfig()! };
}
const object = (db: FakeTables, path: string) => db.objects.get(`${RECEIPTS_BUCKET}/${path}`);
const uploadsTo = (calls: FakeCall[], path: string) => calls.filter((c) => c.method === "POST" && c.path === `/storage/v1/object/${RECEIPTS_BUCKET}/${path}`);
const deletes = (calls: FakeCall[]) =>
  calls.filter((c) => c.method === "DELETE" && c.path === `/storage/v1/object/${RECEIPTS_BUCKET}`).flatMap((c) => (c.json as { prefixes: string[] }).prefixes);

describe("making sure a wallet holds a receipt file", () => {
  it("needs nothing for the bundled sample file", async () => {
    const { calls, cfg } = project();
    expect(await ensureReceipt(cfg, SAMPLE.receiptHash, ALICE)).toEqual({ stored: true, via: "sample" });
    expect(calls).toHaveLength(0);
  });

  it("asks for an upload when nothing was uploaded, and links only the wallet's staging path", async () => {
    const { db, calls, cfg } = project();
    expect(await ensureReceipt(cfg, HASH, ALICE)).toEqual({ stored: false, rejected: null, removed: false });
    const before = Date.now();
    const url = await stagingLink(cfg, HASH, ALICE);
    expect(url).toBe(`https://project.supabase.example/storage/v1/object/upload/sign/${RECEIPTS_BUCKET}/incoming/${ALICE}/${HASH}?token=made-up-upload-token`);
    // Recorded before the link is made, so the clean-up finds whatever comes through it.
    const signIndex = calls.findIndex((c) => c.path.startsWith("/storage/v1/object/upload/sign/"));
    const recordIndex = calls.findIndex((c) => c.path === "/rest/v1/costsnap_staging");
    expect(recordIndex).toBeLessThan(signIndex);
    expect(calls[recordIndex]!.url.searchParams.get("on_conflict")).toBe("path");
    expect(db.rows("costsnap_staging")).toEqual([
      expect.objectContaining({ path: `incoming/${ALICE}/${HASH}`, wallet: ALICE, sha256: HASH, created_at: expect.any(String) }),
    ]);
    expect(Date.parse(String(db.rows("costsnap_staging")[0]!.created_at))).toBeGreaterThanOrEqual(before - 1000);
    // A repeated PUT (its answer lost) still works: the next check reads whatever is there.
    expect(calls[signIndex]!.headers.get("x-upsert")).toBe("true");
    // A new link restarts the path's three hours, without a second row.
    await stagingLink(cfg, HASH, ALICE);
    expect(db.rows("costsnap_staging")).toHaveLength(1);
  });

  it("checks the upload, stores the checked bytes under the final path itself, and holds the file for that wallet", async () => {
    const { db, calls, cfg } = project();
    const staged = stagingPath(ALICE, HASH);
    await stagingLink(cfg, HASH, ALICE);
    db.putObject(RECEIPTS_BUCKET, staged, JPEG, "image/jpeg");

    expect(await ensureReceipt(cfg, HASH, ALICE)).toEqual({ stored: true, via: "verified", bytes: JPEG.length, contentType: "image/jpeg" });
    // The server wrote the final path, without upsert, with the bytes it checked.
    const [upload] = uploadsTo(calls, HASH);
    expect(upload!.headers.get("x-upsert")).toBeNull();
    expect(upload!.headers.get("content-type")).toBe("image/jpeg");
    expect(object(db, HASH)!.bytes).toEqual(JPEG);
    expect(db.rows("costsnap_receipt_files")).toEqual([
      expect.objectContaining({ sha256: HASH, bytes: JPEG.length, content_type: "image/jpeg", first_wallet: ALICE }),
    ]);
    // Held for that wallet, unconfirmed: whoever had the text could have uploaded it.
    expect(db.rows("costsnap_receipt_holders")).toEqual([
      expect.objectContaining({ sha256: HASH, wallet: ALICE, verified_at: expect.any(String), confirmed: false }),
    ]);
    // The staging object is gone; its row stays for the clean-up, which deletes whatever is PUT through the link later (E1).
    expect(object(db, staged)).toBeUndefined();
    expect(db.rows("costsnap_staging")).toEqual([expect.objectContaining({ path: staged })]);

    // From now on: held, answered from the rows without reading anything.
    const before = calls.length;
    expect(await ensureReceipt(cfg, HASH, ALICE)).toEqual({ stored: true, via: "held" });
    expect(calls.slice(before).every((c) => c.path.startsWith("/rest/v1/"))).toBe(true);
  });

  it("never counts another wallet's file: knowing the hash only gets a staging link (S1)", async () => {
    const { db, calls, cfg } = project();
    db.put("costsnap_receipt_files", { sha256: HASH, bytes: JPEG.length, content_type: "image/jpeg", first_wallet: ALICE, stored_at: "2026-12-01T10:00:00Z" })
      .put("costsnap_receipt_holders", { sha256: HASH, wallet: ALICE, verified_at: "2026-12-01T10:00:00Z" })
      .putObject(RECEIPTS_BUCKET, HASH, JPEG, "image/jpeg");

    expect(await ensureReceipt(cfg, HASH, BOB)).toEqual({ stored: false, rejected: null, removed: false });
    expect(await heldFile(cfg, HASH, BOB)).toBeNull();

    // Bob uploads the same bytes himself: now he holds it too, once his wallet confirms it. The stored file is not
    // replaced, nor read back: storage refuses the write without upsert, and the row says it holds checked bytes (E2).
    db.putObject(RECEIPTS_BUCKET, stagingPath(BOB, HASH), JPEG, "image/jpeg");
    expect(await ensureReceipt(cfg, HASH, BOB)).toMatchObject({ stored: true, via: "verified" });
    expect(uploadsTo(calls, HASH).map((c) => c.headers.get("x-upsert"))).toEqual([null]);
    expect(calls.some((c) => c.method === "GET" && c.path === `/storage/v1/object/authenticated/${RECEIPTS_BUCKET}/${HASH}`)).toBe(false);
    expect(db.rows("costsnap_receipt_files")).toEqual([expect.objectContaining({ first_wallet: ALICE })]);
    expect(db.rows("costsnap_receipt_holders").map((r) => r.wallet).sort()).toEqual([ALICE, BOB].sort());
    expect(await heldFile(cfg, HASH, BOB)).toBeNull();
    expect(await uploadedFile(cfg, HASH, BOB)).toMatchObject({ sha256: HASH, contentType: "image/jpeg", confirmed: false });
    expect(await confirmHolder(cfg, HASH, BOB)).toBe(true);
    expect(await heldFile(cfg, HASH, BOB)).toMatchObject({ sha256: HASH, contentType: "image/jpeg" });
  });

  it("deletes only the staging object of a bad upload, never the final path (S2)", async () => {
    const { db, calls, cfg } = project();
    db.put("costsnap_receipt_files", { sha256: HASH, bytes: JPEG.length, content_type: "image/jpeg", first_wallet: ALICE, stored_at: "2026-12-01T10:00:00Z" })
      .putObject(RECEIPTS_BUCKET, HASH, JPEG, "image/jpeg");
    for (const [bytes, rejected] of [
      [PNG, "wrong_hash"],
      [new Uint8Array(0), "empty"],
    ] as const) {
      db.putObject(RECEIPTS_BUCKET, stagingPath(BOB, HASH), bytes, "image/jpeg");
      expect(await ensureReceipt(cfg, HASH, BOB)).toEqual({ stored: false, rejected, removed: true });
      expect(object(db, stagingPath(BOB, HASH))).toBeUndefined();
    }
    const gif = bytesOf("GIF89a", "pixels");
    db.putObject(RECEIPTS_BUCKET, stagingPath(BOB, sha(gif)), gif, "image/gif");
    expect(await ensureReceipt(cfg, sha(gif), BOB)).toMatchObject({ stored: false, rejected: "unsupported_type", removed: true });
    expect(deletes(calls).every(isStagingPath)).toBe(true);
    expect(object(db, HASH)!.bytes).toEqual(JPEG);
    expect(db.rows("costsnap_receipt_holders")).toEqual([]);
  });

  it("deletes a staging upload over 25 MiB without reading it", async () => {
    const db = new FakeTables();
    const staged = stagingPath(ALICE, HASH);
    db.putObject(RECEIPTS_BUCKET, staged, JPEG, "image/jpeg");
    fakeSupabase((call) =>
      call.method === "GET" && call.path.endsWith(staged)
        ? new Response(new Uint8Array(16), { headers: { "content-length": String(MAX_RECEIPT_BYTES + 1) } })
        : db.handle(call),
    );
    expect(await ensureReceipt(supabaseConfig()!, HASH, ALICE)).toEqual({ stored: false, rejected: "too_large", removed: true });
    expect(object(db, staged)).toBeUndefined();
  });

  it("lets a stale check that read a bad upload delete nothing but the staging object, while another stores the file (S2 race)", async () => {
    const db = new FakeTables();
    const staged = stagingPath(BOB, HASH);
    db.putObject(RECEIPTS_BUCKET, staged, PNG, "image/jpeg");
    let downloads = 0;
    let release!: () => void;
    const stalled = new Promise<void>((resolve) => (release = resolve));
    const { calls } = fakeSupabase(async (call) => {
      if (call.method === "GET" && call.path === `/storage/v1/object/authenticated/${RECEIPTS_BUCKET}/${staged}` && ++downloads === 1) {
        // The first check reads the junk, then is slow to finish.
        const junk = db.handle(call) as Response;
        await stalled;
        return junk;
      }
      return db.handle(call);
    });
    const cfg = supabaseConfig()!;
    const stale = ensureReceipt(cfg, HASH, BOB);
    await vi.waitFor(() => expect(downloads).toBe(1));
    // Meanwhile the real file replaces the junk, and a second check stores it.
    db.putObject(RECEIPTS_BUCKET, staged, JPEG, "image/jpeg");
    expect(await ensureReceipt(cfg, HASH, BOB)).toMatchObject({ stored: true, via: "verified" });
    release();
    expect(await stale).toMatchObject({ stored: false, rejected: "wrong_hash" });

    // The final path still holds the checked bytes: the stale check only deleted the staging path.
    expect(object(db, HASH)!.bytes).toEqual(JPEG);
    expect(deletes(calls).every(isStagingPath)).toBe(true);
    // Nothing the phone uploads later reaches the final path: once held, staging is not even read.
    db.putObject(RECEIPTS_BUCKET, staged, PNG, "image/jpeg");
    expect(await ensureReceipt(cfg, HASH, BOB)).toEqual({ stored: true, via: "held" });
    expect(object(db, HASH)!.bytes).toEqual(JPEG);
  });

  it("keeps an object already at the final path without a row when it is the same file, and replaces one that is not (E6)", async () => {
    // Left by an upload link from before staging paths, without a row: read back once.
    const { db, calls, cfg } = project();
    db.putObject(RECEIPTS_BUCKET, HASH, JPEG, "image/jpeg").putObject(RECEIPTS_BUCKET, stagingPath(ALICE, HASH), JPEG, "image/jpeg");
    expect(await ensureReceipt(cfg, HASH, ALICE)).toMatchObject({ stored: true, via: "verified" });
    expect(db.rows("costsnap_receipt_files")).toHaveLength(1);
    expect(deletes(calls).filter((p) => !isStagingPath(p))).toEqual([]);

    // Other bytes under a final path that no row names were never checked: an honest upload of the real file replaces
    // them, instead of failing on them for good.
    const other = sha(MANUAL);
    db.putObject(RECEIPTS_BUCKET, other, PNG, "image/png").putObject(RECEIPTS_BUCKET, stagingPath(ALICE, other), MANUAL, "text/plain");
    expect(await ensureReceipt(cfg, other, ALICE)).toMatchObject({ stored: true, via: "verified", contentType: "text/plain" });
    expect(object(db, other)!.bytes).toEqual(MANUAL);
    expect(db.rows("costsnap_receipt_files").map((r) => r.sha256).sort()).toEqual([HASH, other].sort());
    expect(deletes(calls).filter((p) => !isStagingPath(p))).toEqual([other]);
    // The checked file itself is never replaced by a write: no upload of a final path ever asks for upsert.
    expect(calls.filter((c) => c.method === "POST" && /^\/storage\/v1\/object\/costsnap-receipts\/[0-9a-f]{64}$/.test(c.path)).every((c) => c.headers.get("x-upsert") === null)).toBe(true);
  });

  it("stores the checked bytes again when a file row is left without its object (E6)", async () => {
    // The clean-up deleted the object, then failed to delete the row.
    const { db, cfg } = project();
    db.put("costsnap_receipt_files", { sha256: HASH, bytes: JPEG.length, content_type: "image/jpeg", first_wallet: BOB, stored_at: "2026-12-01T10:00:00Z" });
    db.putObject(RECEIPTS_BUCKET, stagingPath(ALICE, HASH), JPEG, "image/jpeg");
    expect(await ensureReceipt(cfg, HASH, ALICE)).toMatchObject({ stored: true, via: "verified" });
    expect(object(db, HASH)!.bytes).toEqual(JPEG);
    expect(db.rows("costsnap_receipt_files")).toEqual([expect.objectContaining({ first_wallet: BOB })]);
    expect(await uploadedFile(cfg, HASH, ALICE)).toMatchObject({ confirmed: false });
  });

  it("gives up rather than serve other bytes when a final path keeps changing under it", async () => {
    // A store that is refused every time, and a stored copy that is never the checked file: nothing is filed.
    const db = new FakeTables();
    db.putObject(RECEIPTS_BUCKET, stagingPath(ALICE, HASH), JPEG, "image/jpeg");
    fakeSupabase((call) => {
      if (call.method === "POST" && call.path === `/storage/v1/object/${RECEIPTS_BUCKET}/${HASH}`) {
        return new Response(JSON.stringify({ statusCode: "409", error: "Duplicate" }), { status: 400 });
      }
      if (call.method === "GET" && call.path === `/storage/v1/object/authenticated/${RECEIPTS_BUCKET}/${HASH}`) return new Response(PNG);
      return db.handle(call);
    });
    await expect(ensureReceipt(supabaseConfig()!, HASH, ALICE)).rejects.toMatchObject({ status: 409, code: "stored_copy_differs" });
    expect(db.rows("costsnap_receipt_files")).toEqual([]);
    expect(db.rows("costsnap_receipt_holders")).toEqual([]);
  });

  it("checks a held wallet's file row too, and stores the file again when only the holder is left", async () => {
    const { db, cfg } = project();
    db.put("costsnap_receipt_holders", { sha256: HASH, wallet: ALICE, verified_at: "2026-12-01T10:00:00Z", confirmed: true });
    expect(await ensureReceipt(cfg, HASH, ALICE)).toMatchObject({ stored: false });
    db.putObject(RECEIPTS_BUCKET, stagingPath(ALICE, HASH), JPEG, "image/jpeg");
    expect(await ensureReceipt(cfg, HASH, ALICE)).toMatchObject({ stored: true, via: "verified" });
    expect(object(db, HASH)!.bytes).toEqual(JPEG);
    // The wallet's first check stays its "since".
    expect(await heldFile(cfg, HASH, ALICE)).toMatchObject({ verifiedAt: "2026-12-01T10:00:00Z" });
  });

  it("throws when the database cannot be reached", async () => {
    const { db, cfg } = project();
    db.down.add("costsnap_receipt_holders");
    db.downStatus = 400;
    await expect(ensureReceipt(cfg, HASH, ALICE)).rejects.toMatchObject({ status: 400 });
  });
});

describe("which files a wallet holds", () => {
  it("needs the wallet's holder row, confirmed by the wallet, and the stored file (E4)", async () => {
    const { db, calls, cfg } = project();
    db.put("costsnap_receipt_files", { sha256: HASH, bytes: 9, content_type: "image/jpeg", first_wallet: ALICE, stored_at: "2026-12-01T10:00:00Z" });
    expect(await heldFile(cfg, HASH, ALICE)).toBeNull();
    db.put("costsnap_receipt_holders", { sha256: HASH, wallet: ALICE, verified_at: "2026-12-02T10:00:00Z", confirmed: false });
    // Uploaded for the wallet, but its signature has not confirmed it: what attest accepts, never what is served.
    expect(await heldFile(cfg, HASH, ALICE)).toBeNull();
    expect(await uploadedFile(cfg, HASH, ALICE)).toEqual({ sha256: HASH, bytes: 9, contentType: "image/jpeg", verifiedAt: "2026-12-02T10:00:00Z", confirmed: false });
    expect(await confirmHolder(cfg, HASH, ALICE)).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", json: { confirmed: true } });
    expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toMatchObject({ sha256: `eq.${HASH}`, wallet: `eq.${ALICE}` });
    expect(await heldFile(cfg, HASH, ALICE)).toEqual({ sha256: HASH, bytes: 9, contentType: "image/jpeg", verifiedAt: "2026-12-02T10:00:00Z" });
    expect(await uploadedFile(cfg, HASH, ALICE)).toMatchObject({ confirmed: true });
    // No row to confirm: false.
    expect(await confirmHolder(cfg, HASH, BOB)).toBe(false);
    expect(await heldFile(cfg, HASH, BOB)).toBeNull();
    expect(await heldFile(cfg, SAMPLE.receiptHash, ALICE)).toBeNull();
    expect(await heldFile(cfg, "not-a-hash", ALICE)).toBeNull();
  });

  it("asks fifty at a time, for valid hashes and this wallet only", async () => {
    const { db, calls, cfg } = project();
    const hashes = Array.from({ length: 60 }, (_, i) => createHash("sha256").update(String(i)).digest("hex"));
    for (const [i, h] of hashes.entries()) {
      db.put("costsnap_receipt_files", { sha256: h, bytes: 1, content_type: "application/pdf", first_wallet: ALICE, stored_at: "2026-12-01T10:00:00Z" });
      // Alice confirmed every other file but the last of hers; Bob holds the rest.
      if (i % 2 === 0) db.put("costsnap_receipt_holders", { sha256: h, wallet: ALICE, verified_at: "2026-12-01T10:00:00Z", confirmed: i !== 58 });
      else db.put("costsnap_receipt_holders", { sha256: h, wallet: BOB, verified_at: "2026-12-01T10:00:00Z", confirmed: true });
    }
    const held = await heldFilesOf(cfg, ALICE, [...hashes, "not-a-hash", hashes[0]!]);
    expect([...held.keys()].sort()).toEqual(hashes.filter((_, i) => i % 2 === 0 && i !== 58).sort());
    // Two batches, each one request per table; only confirmed holders are asked for.
    expect(calls.filter((c) => c.path === "/rest/v1/costsnap_receipt_holders")).toHaveLength(2);
    expect(calls.filter((c) => c.path === "/rest/v1/costsnap_receipt_holders").every((c) => c.url.searchParams.get("confirmed") === "is.true")).toBe(true);
    expect(calls.filter((c) => c.path === "/rest/v1/costsnap_receipt_files")).toHaveLength(2);
    expect(await heldFilesOf(cfg, ALICE, [])).toEqual(new Map());
    expect(calls).toHaveLength(4);
  });
});
