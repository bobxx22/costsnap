import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, json, storageMissing, type FakeCall } from "@/test/fake-supabase";
import { MANUAL_RECEIPT_PREFIX, MAX_RECEIPT_BYTES, ensureReceipt, heldReceipts, sniffReceipt, verifyStoredReceipt } from "./receipt-store";
import { SAMPLE } from "./sample";
import { supabaseConfig } from "./supabase";

// Files below are a few made-up bytes with the right signatures; the wallet is made up.
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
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

/** Storage holding `objects` by path, an empty receipt_files table, and the calls made. */
function storage(objects: Record<string, Uint8Array | Response>, opts: { rows?: string[]; dbDown?: boolean } = {}) {
  const rows = new Set(opts.rows ?? []);
  return fakeSupabase((call: FakeCall) => {
    if (call.path.startsWith("/rest/v1/costsnap_receipt_files")) {
      if (opts.dbDown) return new Response("down", { status: 503 });
      if (call.method === "GET") {
        const wanted = call.url.searchParams.get("sha256")!.replace(/^eq\./, "");
        return json(rows.has(wanted) ? [{ sha256: wanted, bytes: 10, content_type: "image/jpeg", first_wallet: WALLET, stored_at: "2026-12-13T10:00:00Z" }] : []);
      }
      if (call.method === "POST") {
        rows.add((call.json as { sha256: string }).sha256);
        return new Response(null, { status: 201 });
      }
    }
    const download = /^\/storage\/v1\/object\/authenticated\/costsnap-receipts\/(\w+)$/.exec(call.path);
    if (download) {
      const object = objects[download[1]!];
      return object instanceof Response ? object : object ? new Response(new Uint8Array(object)) : storageMissing();
    }
    if (call.method === "DELETE" && call.path === "/storage/v1/object/costsnap-receipts") {
      const paths = (call.json as { prefixes: string[] }).prefixes;
      for (const p of paths) delete objects[p];
      return json(paths.map((name) => ({ name })));
    }
    const sign = /^\/storage\/v1\/object\/upload\/sign\/costsnap-receipts\/(\w+)$/.exec(call.path);
    if (sign) return json({ url: `/object/upload/sign/costsnap-receipts/${sign[1]}?token=made-up`, token: "made-up" });
    return undefined;
  });
}

describe("checking a stored receipt", () => {
  it("files a good object once its hash, size and type check out", async () => {
    const hash = sha(JPEG);
    const { calls } = storage({ [hash]: JPEG });
    expect(await verifyStoredReceipt(supabaseConfig()!, hash, WALLET)).toEqual({ ok: true, bytes: JPEG.length, contentType: "image/jpeg" });
    const insert = calls.find((c) => c.method === "POST" && c.path === "/rest/v1/costsnap_receipt_files")!;
    expect(insert.json).toEqual({ sha256: hash, bytes: JPEG.length, content_type: "image/jpeg", first_wallet: WALLET });
    expect(insert.headers.get("prefer")).toContain("resolution=ignore-duplicates");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("deletes an object whose bytes are not the file its name says", async () => {
    const hash = sha(JPEG);
    const objects: Record<string, Uint8Array> = { [hash]: PNG };
    const { calls } = storage(objects);
    expect(await verifyStoredReceipt(supabaseConfig()!, hash, WALLET)).toEqual({ ok: false, reason: "wrong_hash", removed: true });
    expect(objects[hash]).toBeUndefined();
    expect(calls.some((c) => c.path === "/rest/v1/costsnap_receipt_files" && c.method === "POST")).toBe(false);
  });

  it("deletes an object of a type that is not allowed", async () => {
    const gif = bytesOf("GIF89a", "pixels");
    const hash = sha(gif);
    const objects: Record<string, Uint8Array> = { [hash]: gif };
    storage(objects);
    expect(await verifyStoredReceipt(supabaseConfig()!, hash, WALLET)).toEqual({ ok: false, reason: "unsupported_type", removed: true });
    expect(objects[hash]).toBeUndefined();
  });

  it("deletes an object over 25 MiB without reading it", async () => {
    const hash = "ef".repeat(32);
    const objects: Record<string, Response> = {
      [hash]: new Response(new Uint8Array(16), { headers: { "content-length": String(MAX_RECEIPT_BYTES + 1) } }),
    };
    storage(objects);
    expect(await verifyStoredReceipt(supabaseConfig()!, hash, WALLET)).toEqual({ ok: false, reason: "too_large", removed: true });
    expect(objects[hash]).toBeUndefined();
  });

  it("says when nothing was stored yet", async () => {
    const { calls } = storage({});
    expect(await verifyStoredReceipt(supabaseConfig()!, "ab".repeat(32), WALLET)).toEqual({ ok: false, reason: "missing" });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });
});

describe("making sure a receipt is held", () => {
  it("needs nothing for the bundled sample file", async () => {
    const { calls } = storage({});
    expect(await ensureReceipt(supabaseConfig()!, SAMPLE.receiptHash, WALLET)).toEqual({ stored: true, via: "sample" });
    expect(calls).toHaveLength(0);
  });

  it("answers from the row without reading the file again", async () => {
    const hash = sha(JPEG);
    const { calls } = storage({}, { rows: [hash] });
    expect(await ensureReceipt(supabaseConfig()!, hash, WALLET)).toEqual({ stored: true, via: "held" });
    expect(calls).toHaveLength(1);
  });

  it("hands out an absolute upload link that cannot replace a stored file", async () => {
    const hash = sha(JPEG);
    const { calls } = storage({});
    const result = await ensureReceipt(supabaseConfig()!, hash, WALLET);
    expect(result).toEqual({
      stored: false,
      uploadUrl: `https://project.supabase.example/storage/v1/object/upload/sign/costsnap-receipts/${hash}?token=made-up`,
      rejected: null,
      removed: false,
    });
    const sign = calls.find((c) => c.path.startsWith("/storage/v1/object/upload/sign/"))!;
    expect(sign.headers.get("x-upsert")).toBeNull();
  });

  it("checks an uploaded file, then answers from its row", async () => {
    const hash = sha(MANUAL);
    storage({ [hash]: MANUAL });
    const cfg = supabaseConfig()!;
    expect(await ensureReceipt(cfg, hash, WALLET)).toEqual({ stored: true, via: "verified", bytes: MANUAL.length, contentType: "text/plain" });
    expect(await ensureReceipt(cfg, hash, WALLET)).toEqual({ stored: true, via: "held" });
  });

  it("deletes a bad upload and hands out a new link", async () => {
    const hash = sha(JPEG);
    const objects: Record<string, Uint8Array> = { [hash]: bytesOf("not the receipt") };
    storage(objects);
    const result = await ensureReceipt(supabaseConfig()!, hash, WALLET);
    expect(result).toMatchObject({ stored: false, rejected: "wrong_hash", removed: true });
    expect(objects[hash]).toBeUndefined();
  });

  it("throws when the database cannot be reached", async () => {
    storage({}, { dbDown: true });
    await expect(ensureReceipt(supabaseConfig()!, sha(JPEG), WALLET)).rejects.toMatchObject({ status: 503 });
  });
});

describe("which receipts are held", () => {
  it("asks fifty at a time, for valid hashes only", async () => {
    const hashes = Array.from({ length: 60 }, (_, i) => createHash("sha256").update(String(i)).digest("hex"));
    const { calls } = fakeSupabase((call) => {
      const list = call.url.searchParams.get("sha256")!.replace(/^in\.\(|\)$/g, "").split(",");
      return json(list.filter((h) => h.endsWith("a") || h.endsWith("b")).map((sha256) => ({ sha256 })));
    });
    const held = await heldReceipts(supabaseConfig()!, [...hashes, "not-a-hash", hashes[0]!]);
    expect(calls).toHaveLength(2);
    expect([...held].sort()).toEqual(hashes.filter((h) => h.endsWith("a") || h.endsWith("b")).sort());
    expect(await heldReceipts(supabaseConfig()!, [])).toEqual(new Set());
    expect(calls).toHaveLength(2);
  });
});
