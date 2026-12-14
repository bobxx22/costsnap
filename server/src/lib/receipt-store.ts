/**
 * Receipt escrow: the receipt file a proof names, kept privately in the bucket costsnap-receipts under its SHA-256
 * (64 hex characters, no extension), so the picture behind a proof cannot be swapped afterwards.
 *
 * Only the server writes those final paths. The phone PUTs the file to a staging path of its own,
 * incoming/<wallet>/<SHA-256>, through a link from signUpload; the server reads it back and checks it: its SHA-256 is
 * the name, its size is within the limit and its first bytes are an allowed type. The server then stores the bytes it
 * checked under the final path itself, without upsert, so an object there is never replaced by a write. A staging
 * object is deleted once it is checked, good or bad (a bad upload costs only its staging object). Its row stays: the
 * daily clean-up deletes the path, and whatever was PUT there since, three hours after its latest link (links work two).
 *
 * Holding a file is per wallet. A row in costsnap_receipt_files means the checked bytes are stored under the final
 * path; a row in costsnap_receipt_holders (sha256, wallet) means an upload of them for that wallet was checked. Anyone
 * with a text prepared for a wallet can upload for it, so the row starts unconfirmed: the wallet's own signature on a
 * proof text naming the file confirms it (/api/attest). The file is served for a proof only when the proof's signer is
 * a confirmed holder: every proof makes its file's SHA-256 public, so knowing the hash is never enough.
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
  /** The wallet itself signed a proof text naming the file; an upload made for a wallet proves nothing about who made it. */
  confirmed: boolean;
}

/** A checked file one wallet holds: its size and type, and when the upload of it for that wallet was checked. */
export interface HeldFile {
  sha256: string;
  bytes: number;
  contentType: string;
  /** When the upload for this wallet was checked: "held by CostSnap since". */
  verifiedAt: string;
}

/** A checked upload of a file for one wallet, and whether the wallet has confirmed it with its signature yet. */
export interface UploadedFile extends HeldFile {
  confirmed: boolean;
}

const FILE_COLUMNS = "sha256,bytes,content_type,first_wallet,stored_at";
const HOLDER_COLUMNS = "sha256,wallet,verified_at,confirmed";

/** The stored file with this SHA-256, whoever holds it, or null. Throws SupabaseError. */
export async function receiptFile(cfg: SupabaseConfig, sha256: string): Promise<ReceiptFileRow | null> {
  const { rows } = await rest<ReceiptFileRow>(cfg, "select", "costsnap_receipt_files", {
    query: { select: FILE_COLUMNS, sha256: `eq.${sha256}`, limit: 1 },
  });
  return rows[0] ?? null;
}

/** The wallet's holder row for the file, confirmed or not (or only a confirmed one), or null. Throws SupabaseError. */
async function holderRow(cfg: SupabaseConfig, sha256: string, wallet: string, confirmedOnly = false): Promise<HolderRow | null> {
  const { rows } = await rest<HolderRow>(cfg, "select", "costsnap_receipt_holders", {
    query: {
      select: HOLDER_COLUMNS,
      sha256: `eq.${sha256}`,
      wallet: `eq.${wallet}`,
      ...(confirmedOnly ? { confirmed: "is.true" } : {}),
      limit: 1,
    },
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
 * The file with this SHA-256 when `wallet` holds it (an upload of it for that wallet was checked, the wallet confirmed
 * it with its signature, and the file is stored), else null: what every route that serves or shows a file asks. The
 * sample file is not in storage: it is never held. Throws SupabaseError.
 */
export async function heldFile(cfg: SupabaseConfig, sha256: string, wallet: string): Promise<HeldFile | null> {
  if (!SHA256.test(sha256)) return null;
  const [holder, file] = await Promise.all([holderRow(cfg, sha256, wallet, true), receiptFile(cfg, sha256)]);
  return holder && file ? heldOf(file, holder) : null;
}

/**
 * The file with this SHA-256 when an upload of it for `wallet` was checked and the file is stored, confirmed by the
 * wallet or not yet, else null: what /api/attest asks before the wallet's signature confirms it. Throws SupabaseError.
 */
export async function uploadedFile(cfg: SupabaseConfig, sha256: string, wallet: string): Promise<UploadedFile | null> {
  if (!SHA256.test(sha256)) return null;
  const [holder, file] = await Promise.all([holderRow(cfg, sha256, wallet), receiptFile(cfg, sha256)]);
  return holder && file ? { ...heldOf(file, holder), confirmed: holder.confirmed === true } : null;
}

/**
 * Confirms the wallet's holder row for the file, once the wallet's signature on a proof text naming it has been
 * checked. False when there is no row (the clean-up deleted it meanwhile). Throws SupabaseError.
 */
export async function confirmHolder(cfg: SupabaseConfig, sha256: string, wallet: string): Promise<boolean> {
  const { rows } = await rest(cfg, "update", "costsnap_receipt_holders", {
    query: { sha256: `eq.${sha256}`, wallet: `eq.${wallet}`, select: "sha256" },
    body: { confirmed: true },
    returning: true,
  });
  return rows.length > 0;
}

/** Which of these files `wallet` holds (confirmed, as heldFile), by SHA-256, asked fifty at a time. Throws SupabaseError. */
export async function heldFilesOf(cfg: SupabaseConfig, wallet: string, hashes: string[]): Promise<Map<string, HeldFile>> {
  const wanted = [...new Set(hashes.filter((h) => SHA256.test(h)))];
  const held = new Map<string, HeldFile>();
  for (let i = 0; i < wanted.length; i += 50) {
    const list = `in.(${wanted.slice(i, i + 50).join(",")})`;
    const [holders, files] = await Promise.all([
      rest<HolderRow>(cfg, "select", "costsnap_receipt_holders", {
        query: { select: HOLDER_COLUMNS, wallet: `eq.${wallet}`, sha256: list, confirmed: "is.true" },
      }),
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

/** A path stagingPath makes: the clean-up's staging step deletes nothing else. */
export function isStagingPath(path: string): boolean {
  return /^incoming\/[1-9A-HJ-NP-Za-km-z]{32,44}\/[0-9a-f]{64}$/.test(path);
}

export type ReceiptRejection = "empty" | "too_large" | "wrong_hash" | "unsupported_type";

export type EnsureResult =
  | { stored: true; via: "sample" | "held" | "verified"; bytes?: number; contentType?: ReceiptContentType }
  /** Not held: the phone must upload through stagingLink (after a bad upload, whose staging object is deleted). */
  | { stored: false; rejected: ReceiptRejection | null; removed: boolean };

/** What the rows say about a wallet and a file, before anything is read from storage. */
export interface ReceiptState {
  /** The wallet holds the file already (confirmed or not), or it is the bundled sample file, which needs nothing. */
  held: "sample" | "held" | null;
  /** The stored file's row, whoever holds it. */
  file: ReceiptFileRow | null;
}

/** Whether `wallet` holds the file with this SHA-256, from the rows alone. Throws SupabaseError. */
export async function receiptState(cfg: SupabaseConfig, sha256: string, wallet: string): Promise<ReceiptState> {
  if (sha256 === SAMPLE.receiptHash) return { held: "sample", file: null };
  const [holder, file] = await Promise.all([holderRow(cfg, sha256, wallet), receiptFile(cfg, sha256)]);
  return { held: holder && file ? "held" : null, file };
}

/**
 * Makes sure `wallet` holds the receipt file with this SHA-256 (steps 3, 5 and 6 of /api/receipt/upload): the bundled
 * sample file needs nothing; a file this wallet holds is held; else the wallet's staging upload, if any, is checked
 * now. stored: false means the phone has to upload (again). Throws SupabaseError.
 */
export async function ensureReceipt(cfg: SupabaseConfig, sha256: string, wallet: string): Promise<EnsureResult> {
  const state = await receiptState(cfg, sha256, wallet);
  if (state.held) return { stored: true, via: state.held };
  return checkUpload(cfg, sha256, wallet, state.file);
}

/**
 * Reads the wallet's staging upload and checks it. A good one is stored under the final path (when no object is there
 * yet), the wallet becomes a holder (unconfirmed), and the staging object goes. A bad one: only the staging object
 * goes. Either way the staging row stays for the clean-up. `file` is the stored file's row as read just before.
 * Throws SupabaseError.
 */
export async function checkUpload(
  cfg: SupabaseConfig,
  sha256: string,
  wallet: string,
  file: ReceiptFileRow | null,
): Promise<EnsureResult> {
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
    // staging object is deleted: never a final path, which only holds bytes the server checked itself.
    const removed = await removeObjects(cfg, RECEIPTS_BUCKET, [path]);
    return { stored: false, rejected: rejection ?? "unsupported_type", removed: removed.includes(path) };
  }
  await storeChecked(cfg, sha256, bytes, contentType, file !== null);
  // Two checks of the same file at once both store it; the first row stays.
  if (!file) {
    await rest(cfg, "insert", "costsnap_receipt_files", {
      body: { sha256, bytes: bytes.length, content_type: contentType, first_wallet: wallet },
      ignoreDuplicates: true,
    });
  }
  // Unconfirmed until the wallet signs a proof text naming the file; a row already there stays as it is.
  await rest(cfg, "insert", "costsnap_receipt_holders", { body: { sha256, wallet }, ignoreDuplicates: true });
  // Only the object goes: the staging row stays, so the clean-up also deletes whatever is PUT through a link that still
  // works, three hours after the latest one.
  await removeObjects(cfg, RECEIPTS_BUCKET, [path]).catch((err: unknown) => {
    // The clean-up deletes it later; the file is held either way.
    console.warn(`Receipt store: a checked upload stays in staging for now (${err instanceof Error ? err.message : "error"})`);
  });
  return { stored: true, via: "verified", bytes: bytes.length, contentType };
}

/** Stores bytes under the final path without upsert: false when an object is there already. Throws SupabaseError. */
async function storeNew(cfg: SupabaseConfig, sha256: string, bytes: Uint8Array<ArrayBuffer>, contentType: string): Promise<boolean> {
  try {
    await uploadBytes(cfg, RECEIPTS_BUCKET, sha256, bytes, contentType);
    return true;
  } catch (err) {
    if (isConflict(err)) return false;
    throw err;
  }
}

/**
 * Stores checked bytes under the final path, without upsert: an object there is never replaced by a write, and one
 * that went missing (its row left behind) is stored again. An object already there is the checked file when a file
 * row names it (only the server writes final paths, and only bytes it checked): it is not read again. Without a row
 * it was left by an upload link from before staging paths and nobody checked it: it is read back once; the same bytes
 * count as stored, other bytes are deleted and replaced with the checked ones. Throws SupabaseError.
 */
async function storeChecked(
  cfg: SupabaseConfig,
  sha256: string,
  bytes: Uint8Array<ArrayBuffer>,
  contentType: string,
  fileRow: boolean,
): Promise<void> {
  if (await storeNew(cfg, sha256, bytes, contentType)) return;
  // Stored by another check of the same file meanwhile (its row comes right after): nothing to read.
  if (fileRow || (await receiptFile(cfg, sha256)) !== null) return;
  for (let tries = 0; tries < 2; tries++) {
    let present = true;
    try {
      const stored = await download(cfg, RECEIPTS_BUCKET, sha256, { maxBytes: MAX_RECEIPT_BYTES });
      if (stored !== null && sha256Of(stored) === sha256) return;
      present = stored !== null;
    } catch (err) {
      // Larger than any receipt: not the checked file.
      if (!(err instanceof ObjectTooLargeError)) throw err;
    }
    // Not its name's bytes and no row: never checked. Only an object like that is ever deleted from a final path here.
    if (present) await removeObjects(cfg, RECEIPTS_BUCKET, [sha256]);
    if (await storeNew(cfg, sha256, bytes, contentType)) return;
  }
  const host = new URL(cfg.url).host;
  throw new SupabaseError(409, host, "stored_copy_differs", `${host}: the stored copy is not the checked file`);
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
