/**
 * Receipt escrow: the receipt file a proof names, kept privately in the bucket costsnap-receipts under its SHA-256
 * (64 hex characters, no extension), so the picture behind a proof cannot be swapped afterwards.
 *
 * The phone PUTs the file straight to storage through a link from signUpload; then the server reads the object back
 * and checks it. A row in costsnap_receipt_files means exactly that: the stored object's SHA-256 is its name, its
 * size is within the limit and its first bytes are an allowed type. Anything else is deleted at once.
 *
 * Upload links are made without "upsert": a link cannot replace an object that is already stored, so once a file has
 * been checked nobody (not even the person who uploaded it, whose link stays valid for two hours) can overwrite it.
 * A bad object is deleted before a new link is handed out, so the phone can always upload again.
 */

import { createHash } from "node:crypto";
import { SAMPLE } from "./sample";
import {
  download,
  ObjectTooLargeError,
  removeObjects,
  rest,
  signedUrl,
  signUpload,
  type SupabaseConfig,
} from "./supabase";

export const RECEIPTS_BUCKET = "costsnap-receipts";
/** The bucket's own limit too. */
export const MAX_RECEIPT_BYTES = 25 * 1024 * 1024;
/** A receipt typed by hand is stored as the exact text the app hashed, which starts with this line. */
export const MANUAL_RECEIPT_PREFIX = "costsnap manual receipt v1\n";
export const MAX_MANUAL_RECEIPT_BYTES = 8 * 1024;

export type ReceiptContentType =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "image/heic"
  | "image/heif"
  | "application/pdf"
  | "text/plain";

const EXTENSIONS: Record<ReceiptContentType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "application/pdf": "pdf",
  "text/plain": "txt",
};

/** The file name extension for a receipt file of this type ("bin" for anything else). */
export function receiptExtension(contentType: string): string {
  return EXTENSIONS[contentType as ReceiptContentType] ?? "bin";
}

const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx"]);
const HEIF_BRANDS = new Set(["mif1", "msf1"]);

/** The type a receipt file's own bytes show, whatever the phone said; null for anything not allowed. */
export function sniffReceipt(bytes: Uint8Array): ReceiptContentType | null {
  const ascii = (from: number, to: number) => Buffer.from(bytes.subarray(from, to)).toString("latin1");
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= 8 && png.every((v, i) => bytes[i] === v)) return "image/png";
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  const heif = heifType(bytes);
  if (heif) return heif;
  // Before the PDF check: a typed receipt may mention "%PDF-" in its own text.
  if (ascii(0, MANUAL_RECEIPT_PREFIX.length) === MANUAL_RECEIPT_PREFIX) {
    if (bytes.length > MAX_MANUAL_RECEIPT_BYTES) return null;
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return "text/plain";
    } catch {
      return null;
    }
  }
  if (ascii(0, 1024).includes("%PDF-")) return "application/pdf";
  return null;
}

/** HEIC or HEIF from the leading `ftyp` box: its major brand, or else one of its compatible brands. */
function heifType(bytes: Uint8Array): "image/heic" | "image/heif" | null {
  if (bytes.length < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (Buffer.from(bytes.subarray(4, 8)).toString("latin1") !== "ftyp") return null;
  const boxSize = Math.min(view.getUint32(0), bytes.length, 256);
  const brands = [Buffer.from(bytes.subarray(8, 12)).toString("latin1")];
  for (let at = 16; at + 4 <= boxSize; at += 4) brands.push(Buffer.from(bytes.subarray(at, at + 4)).toString("latin1"));
  for (const brand of brands) {
    if (HEIC_BRANDS.has(brand)) return "image/heic";
    if (HEIF_BRANDS.has(brand)) return "image/heif";
  }
  return null;
}

export interface ReceiptFileRow {
  sha256: string;
  bytes: number;
  content_type: string;
  first_wallet: string;
  stored_at: string;
}

/** The checked file with this SHA-256, or null when the server holds none. Throws SupabaseError. */
export async function receiptFile(cfg: SupabaseConfig, sha256: string): Promise<ReceiptFileRow | null> {
  const { rows } = await rest<ReceiptFileRow>(cfg, "select", "costsnap_receipt_files", {
    query: { select: "sha256,bytes,content_type,first_wallet,stored_at", sha256: `eq.${sha256}`, limit: 1 },
  });
  return rows[0] ?? null;
}

/** Which of these SHA-256 values the server holds a checked file for. Throws SupabaseError. */
export async function heldReceipts(cfg: SupabaseConfig, hashes: string[]): Promise<Set<string>> {
  return new Set((await receiptFilesOf(cfg, hashes, "sha256")).keys());
}

/** The checked files with these SHA-256 values, by hash. Throws SupabaseError. */
export async function receiptFiles(cfg: SupabaseConfig, hashes: string[]): Promise<Map<string, ReceiptFileRow>> {
  return receiptFilesOf(cfg, hashes, "sha256,bytes,content_type,first_wallet,stored_at");
}

async function receiptFilesOf(cfg: SupabaseConfig, hashes: string[], select: string): Promise<Map<string, ReceiptFileRow>> {
  const wanted = [...new Set(hashes.filter((h) => /^[0-9a-f]{64}$/.test(h)))];
  const held = new Map<string, ReceiptFileRow>();
  // Fifty at a time keeps each request line short.
  for (let i = 0; i < wanted.length; i += 50) {
    const { rows } = await rest<ReceiptFileRow>(cfg, "select", "costsnap_receipt_files", {
      query: { select, sha256: `in.(${wanted.slice(i, i + 50).join(",")})` },
    });
    for (const row of rows) held.set(row.sha256, row);
  }
  return held;
}

export type ReceiptRejection = "empty" | "too_large" | "wrong_hash" | "unsupported_type";

export type VerifyResult =
  | { ok: true; bytes: number; contentType: ReceiptContentType }
  | { ok: false; reason: "missing" }
  | { ok: false; reason: ReceiptRejection; removed: boolean };

/**
 * Reads the stored object back and checks it: its SHA-256 must be its name, its size at most 25 MiB, its first bytes
 * an allowed type. A good file gets its row (first_wallet: the wallet whose proof named it); a bad one is deleted.
 * Throws SupabaseError when storage or the database cannot be reached.
 */
export async function verifyStoredReceipt(cfg: SupabaseConfig, sha256: string, wallet: string): Promise<VerifyResult> {
  let bytes: Uint8Array | null;
  let rejection: ReceiptRejection | null = null;
  try {
    bytes = await download(cfg, RECEIPTS_BUCKET, sha256, { maxBytes: MAX_RECEIPT_BYTES });
  } catch (err) {
    if (!(err instanceof ObjectTooLargeError)) throw err;
    bytes = null;
    rejection = "too_large";
  }
  if (bytes === null && rejection === null) return { ok: false, reason: "missing" };
  let contentType: ReceiptContentType | null = null;
  if (bytes !== null) {
    contentType = sniffReceipt(bytes);
    if (bytes.length === 0) rejection = "empty";
    else if (createHash("sha256").update(bytes).digest("hex") !== sha256) rejection = "wrong_hash";
    else if (!contentType) rejection = "unsupported_type";
  }
  if (rejection !== null || bytes === null || contentType === null) {
    const removed = await removeObjects(cfg, RECEIPTS_BUCKET, [sha256]);
    return { ok: false, reason: rejection ?? "unsupported_type", removed: removed.includes(sha256) };
  }
  // Two checks of the same file at once both find it good; the first row stays.
  await rest(cfg, "insert", "costsnap_receipt_files", {
    body: { sha256, bytes: bytes.length, content_type: contentType, first_wallet: wallet },
    ignoreDuplicates: true,
  });
  return { ok: true, bytes: bytes.length, contentType };
}

export type EnsureResult =
  | { stored: true; via: "sample" | "held" | "verified"; bytes?: number; contentType?: ReceiptContentType }
  | { stored: false; uploadUrl: string; rejected: ReceiptRejection | null; removed: boolean };

/**
 * Makes sure the server holds the receipt file with this SHA-256 (steps 3, 5, 6 and 7 of /api/receipt/upload): the
 * bundled sample file needs nothing; a checked file is held; a stored but unchecked object is checked now; otherwise
 * (or after a bad object was deleted) the answer is a link to upload the file to. Throws SupabaseError.
 */
export async function ensureReceipt(cfg: SupabaseConfig, sha256: string, wallet: string): Promise<EnsureResult> {
  if (sha256 === SAMPLE.receiptHash) return { stored: true, via: "sample" };
  if (await receiptFile(cfg, sha256)) return { stored: true, via: "held" };
  const checked = await verifyStoredReceipt(cfg, sha256, wallet);
  if (checked.ok) return { stored: true, via: "verified", bytes: checked.bytes, contentType: checked.contentType };
  const link = await signUpload(cfg, RECEIPTS_BUCKET, sha256, { upsert: false });
  return checked.reason === "missing"
    ? { stored: false, uploadUrl: link.url, rejected: null, removed: false }
    : { stored: false, uploadUrl: link.url, rejected: checked.reason, removed: checked.removed };
}

/** A link to a held receipt file, valid `expiresInSec` seconds. Throws SupabaseError. */
export function receiptLink(cfg: SupabaseConfig, sha256: string, expiresInSec: number): Promise<string> {
  return signedUrl(cfg, RECEIPTS_BUCKET, sha256, expiresInSec);
}
