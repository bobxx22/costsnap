/**
 * Receipt escrow: the receipt file a proof names, kept privately in the bucket costsnap-receipts under its SHA-256
 * (64 hex characters, no extension), so the picture behind a proof cannot be swapped afterwards.
 *
 * Only the server writes those final paths. The phone PUTs the file to a staging path of its own,
 * incoming/<wallet>/<SHA-256>, through a link from signUpload; the server reads it back and checks it: its SHA-256 is
 * the name, its size is within the limit and its first bytes are an allowed type. When it holds no copy yet, the
 * server stores the bytes it checked under the final path itself, without upsert, so an object there is never
 * replaced. A staging object is deleted once it is checked, good or bad (a bad upload costs only its staging object:
 * a final path is never deleted here), and the daily clean-up deletes any left three hours after their link.
 *
 * Holding a file is per wallet. A row in costsnap_receipt_files means the checked bytes are stored under the final
 * path; a row in costsnap_receipt_holders (sha256, wallet) means that wallet's own upload of them was checked. The
 * file is served for a proof only when the proof's signer holds it: every proof makes its file's SHA-256 public, so
 * knowing the hash is never enough.
 */

import { createHash } from "node:crypto";
import { ADDRESS } from "./base58";
import { SAMPLE } from "./sample";
import {
  download,
  isConflict,
  ObjectTooLargeError,
  removeObjects,
  rest,
  signedUrl,
  signUpload,
  SupabaseError,
  uploadBytes,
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

const SHA256 = /^[0-9a-f]{64}$/;
const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/* ---------- Who holds what ---------- */

export interface ReceiptFileRow {
  sha256: string;
  bytes: number;
  content_type: string;
  first_wallet: string;
  stored_at: string;
}

export interface HolderRow {
  sha256: string;
  wallet: string;
  verified_at: string;
}

/** A checked file one wallet holds: its size and type, and when that wallet's own upload of it was checked. */
export interface HeldFile {
  sha256: string;
  bytes: number;
  contentType: string;
  /** When this wallet's upload was checked: "held by CostSnap since". */
  verifiedAt: string;
}

const FILE_COLUMNS = "sha256,bytes,content_type,first_wallet,stored_at";

/** The stored file with this SHA-256, whoever holds it, or null. Throws SupabaseError. */
export async function receiptFile(cfg: SupabaseConfig, sha256: string): Promise<ReceiptFileRow | null> {
  const { rows } = await rest<ReceiptFileRow>(cfg, "select", "costsnap_receipt_files", {
    query: { select: FILE_COLUMNS, sha256: `eq.${sha256}`, limit: 1 },
  });
  return rows[0] ?? null;
}

async function holderRow(cfg: SupabaseConfig, sha256: string, wallet: string): Promise<HolderRow | null> {
  const { rows } = await rest<HolderRow>(cfg, "select", "costsnap_receipt_holders", {
    query: { select: "sha256,wallet,verified_at", sha256: `eq.${sha256}`, wallet: `eq.${wallet}`, limit: 1 },
  });
  return rows[0] ?? null;
}

const heldOf = (file: ReceiptFileRow, holder: HolderRow): HeldFile => ({
  sha256: file.sha256,
  bytes: Number(file.bytes),
  contentType: file.content_type,
  verifiedAt: holder.verified_at,
});

/**
 * The file with this SHA-256 when `wallet` holds it (its own upload was checked and the file is stored), else null.
 * The sample file is not in storage: it is never held. Throws SupabaseError.
 */
export async function heldFile(cfg: SupabaseConfig, sha256: string, wallet: string): Promise<HeldFile | null> {
  if (!SHA256.test(sha256)) return null;
  const [holder, file] = await Promise.all([holderRow(cfg, sha256, wallet), receiptFile(cfg, sha256)]);
  return holder && file ? heldOf(file, holder) : null;
}

/** Which of these files `wallet` holds, by SHA-256, asked fifty at a time. Throws SupabaseError. */
export async function heldFilesOf(cfg: SupabaseConfig, wallet: string, hashes: string[]): Promise<Map<string, HeldFile>> {
  const wanted = [...new Set(hashes.filter((h) => SHA256.test(h)))];
  const held = new Map<string, HeldFile>();
  for (let i = 0; i < wanted.length; i += 50) {
    const list = `in.(${wanted.slice(i, i + 50).join(",")})`;
    const [holders, files] = await Promise.all([
      rest<HolderRow>(cfg, "select", "costsnap_receipt_holders", { query: { select: "sha256,wallet,verified_at", wallet: `eq.${wallet}`, sha256: list } }),
      rest<ReceiptFileRow>(cfg, "select", "costsnap_receipt_files", { query: { select: FILE_COLUMNS, sha256: list } }),
    ]);
    const fileOf = new Map(files.rows.map((f) => [f.sha256, f]));
    for (const holder of holders.rows) {
      const file = fileOf.get(holder.sha256);
      if (file) held.set(holder.sha256, heldOf(file, holder));
    }
  }
  return held;
}

/* ---------- Uploads ---------- */

/** Where the phone uploads a file for a wallet: never a final path. */
export function stagingPath(wallet: string, sha256: string): string {
  if (!ADDRESS.test(wallet) || !SHA256.test(sha256)) throw new Error("Receipt store: not a wallet or not a SHA-256");
  return `incoming/${wallet}/${sha256}`;
}

/** A path stagingPath makes: the only kind of path anything but the retention clean-up may delete. */
export function isStagingPath(path: string): boolean {
  return /^incoming\/[1-9A-HJ-NP-Za-km-z]{32,44}\/[0-9a-f]{64}$/.test(path);
}

export type ReceiptRejection = "empty" | "too_large" | "wrong_hash" | "unsupported_type";

export type EnsureResult =
  | { stored: true; via: "sample" | "held" | "verified"; bytes?: number; contentType?: ReceiptContentType }
  /** Not held: the phone must upload through stagingLink (after a bad upload, whose staging object is deleted). */
  | { stored: false; rejected: ReceiptRejection | null; removed: boolean };

/**
 * Makes sure `wallet` holds the receipt file with this SHA-256 (steps 3, 5 and 6 of /api/receipt/upload): the bundled
 * sample file needs nothing; a file this wallet holds is held; else the wallet's staging upload, if any, is checked
 * now. stored: false means the phone has to upload (again). Throws SupabaseError.
 */
export async function ensureReceipt(cfg: SupabaseConfig, sha256: string, wallet: string): Promise<EnsureResult> {
  if (sha256 === SAMPLE.receiptHash) return { stored: true, via: "sample" };
  const [holder, file] = await Promise.all([holderRow(cfg, sha256, wallet), receiptFile(cfg, sha256)]);
  if (holder && file) return { stored: true, via: "held" };
  return checkStaged(cfg, sha256, wallet, file !== null);
}

/**
 * Reads the wallet's staging upload and checks it. A good one is stored under the final path (unless the file is
 * stored already), the wallet becomes a holder, and the staging object goes. A bad one: only the staging object goes.
 */
async function checkStaged(cfg: SupabaseConfig, sha256: string, wallet: string, alreadyStored: boolean): Promise<EnsureResult> {
  const path = stagingPath(wallet, sha256);
  let bytes: Uint8Array<ArrayBuffer> | null = null;
  let rejection: ReceiptRejection | null = null;
  try {
    bytes = await download(cfg, RECEIPTS_BUCKET, path, { maxBytes: MAX_RECEIPT_BYTES });
  } catch (err) {
    if (!(err instanceof ObjectTooLargeError)) throw err;
    rejection = "too_large";
  }
  if (bytes === null && rejection === null) return { stored: false, rejected: null, removed: false };
  const contentType = bytes !== null ? sniffReceipt(bytes) : null;
  if (bytes !== null) {
    if (bytes.length === 0) rejection = "empty";
    else if (sha256Of(bytes) !== sha256) rejection = "wrong_hash";
    else if (!contentType) rejection = "unsupported_type";
  }
  if (rejection !== null || bytes === null || contentType === null) {
    // The bytes this request read are bad; whatever the phone uploads next is checked by the next request. Only the
    // staging object is deleted: never the final path, which only holds bytes the server checked itself.
    const removed = await removeObjects(cfg, RECEIPTS_BUCKET, [path]);
    return { stored: false, rejected: rejection ?? "unsupported_type", removed: removed.includes(path) };
  }
  if (!alreadyStored) {
    await storeChecked(cfg, sha256, bytes, contentType);
    // Two checks of the same file at once both store it; the first row stays.
    await rest(cfg, "insert", "costsnap_receipt_files", {
      body: { sha256, bytes: bytes.length, content_type: contentType, first_wallet: wallet },
      ignoreDuplicates: true,
    });
  }
  await rest(cfg, "insert", "costsnap_receipt_holders", { body: { sha256, wallet }, ignoreDuplicates: true });
  await dropStaging(cfg, [path]).catch((err: unknown) => {
    // The clean-up deletes it later; the file is held either way.
    console.warn(`Receipt store: a checked upload stays in staging for now (${err instanceof Error ? err.message : "error"})`);
  });
  return { stored: true, via: "verified", bytes: bytes.length, contentType };
}

/**
 * Stores checked bytes under the final path, without upsert: an object already there is never replaced. One is
 * normally the same file (only the server writes final paths, and only bytes it checked), but one left by an upload
 * link from before staging paths existed may not be: it is read back, and only the same bytes count as stored.
 */
async function storeChecked(cfg: SupabaseConfig, sha256: string, bytes: Uint8Array<ArrayBuffer>, contentType: string): Promise<void> {
  try {
    await uploadBytes(cfg, RECEIPTS_BUCKET, sha256, bytes, contentType);
    return;
  } catch (err) {
    if (!isConflict(err)) throw err;
  }
  let stored: Uint8Array | null;
  try {
    stored = await download(cfg, RECEIPTS_BUCKET, sha256, { maxBytes: MAX_RECEIPT_BYTES });
  } catch (err) {
    if (!(err instanceof ObjectTooLargeError)) throw err;
    stored = new Uint8Array(0);
  }
  // Gone again in between (the clean-up): stored now.
  if (stored === null) return uploadBytes(cfg, RECEIPTS_BUCKET, sha256, bytes, contentType);
  if (sha256Of(stored) === sha256) return;
  const host = new URL(cfg.url).host;
  throw new SupabaseError(409, host, "stored_copy_differs", `${host}: the stored copy is not the checked file`);
}

/** Deletes staging objects and their rows; anything else is refused. Throws SupabaseError. */
export async function dropStaging(cfg: SupabaseConfig, paths: string[]): Promise<void> {
  const staged = paths.filter(isStagingPath);
  if (staged.length === 0) return;
  await removeObjects(cfg, RECEIPTS_BUCKET, staged);
  await rest(cfg, "delete", "costsnap_staging", { query: { path: `in.(${staged.join(",")})` } });
}

/**
 * A link the phone can PUT the file to, valid two hours: for the wallet's staging path only. Recorded first, so the
 * clean-up finds whatever is uploaded through it; each new link restarts that path's three hours. Throws SupabaseError.
 */
export async function stagingLink(cfg: SupabaseConfig, sha256: string, wallet: string): Promise<string> {
  const path = stagingPath(wallet, sha256);
  await rest(cfg, "upsert", "costsnap_staging", {
    body: { path, wallet, sha256, created_at: new Date().toISOString() },
    onConflict: "path",
  });
  // With upsert, a PUT the phone repeats (its answer was lost) still works: the next check reads whatever is there.
  return (await signUpload(cfg, RECEIPTS_BUCKET, path, { upsert: true })).url;
}

/** A link to a stored receipt file, valid `expiresInSec` seconds. Throws SupabaseError. */
export function receiptLink(cfg: SupabaseConfig, sha256: string, expiresInSec: number): Promise<string> {
  return signedUrl(cfg, RECEIPTS_BUCKET, sha256, expiresInSec);
}
