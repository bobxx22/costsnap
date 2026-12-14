/**
 * Export: every proof of a wallet, with the receipt files the wallet holds for them, in one ZIP built in memory.
 *
 *   proofs.csv    one row per proof, newest first: UTF-8 with a byte order mark, so spreadsheet apps read it as UTF-8;
 *                 a cell a spreadsheet would run as a formula starts with ' instead
 *   proofs.json   the proofs as the app shows them, each with the exact text the wallet signed
 *   receipts/     the files, named <receipt date>_<merchant>_<first 8 hex of the SHA-256>.<type>, at most 60 MiB
 *   README.txt    what each file is, and how to check a proof
 *
 * A wallet may export 10 times in 24 hours, one at a time, and an instance builds two at most at once (the files and
 * the archive are in memory). A ZIP for download is stored privately in costsnap-exports under
 * <wallet>/<UTC time>-<random>.zip for the hour its link works (never one without proofs); every export deletes the
 * older ones it finds, and the daily clean-up deletes any left.
 */

import { randomBytes } from "node:crypto";
import { strToU8, zipSync, type Zippable } from "fflate";
import { formatFiat, formatToken, isoSeconds, parseAttestationText, type ParsedAttestation } from "./attestation";
import { ADDRESS } from "./base58";
import type { Proof, UiError } from "./contract";
import { publicBaseUrl } from "./env";
import { DAY, HOUR, HttpError, MINUTE } from "./http";
import { MAX_EXPORT_PROOFS, proofCountOf, proofFromRow, proofRowsOf, type ProofRow } from "./proof-index";
import { heldFilesOf, MAX_RECEIPT_BYTES, RECEIPTS_BUCKET, receiptExtension, type HeldFile } from "./receipt-store";
import { SAMPLE } from "./sample";
import { download, listObjects, removeObjects, rest, signedUrl, uploadBytes, type SupabaseConfig } from "./supabase";

export const EXPORTS_BUCKET = "costsnap-exports";
export const EXPORTS_PER_DAY = 10;
/** How long a download link works, and how long the stored ZIP is kept for it. */
export const EXPORT_LINK_TTL_SEC = 60 * 60;
/** Receipt files in one archive at most, together; the others are listed in it but left out. */
export const MAX_EXPORT_FILE_BYTES = 60 * 1024 * 1024;
/** Exports one instance builds at once, whatever the wallets. */
export const EXPORTS_AT_ONCE = 2;
/** Files read from storage at once while an archive is built. */
const DOWNLOADS_AT_ONCE = 6;

export const EXPORT_LIMIT: UiError = {
  kind: "limit",
  message: "This wallet has made 10 exports in the last 24 hours. Try again later.",
  retryable: false,
};

export const EXPORT_BUSY: UiError = {
  kind: "limit",
  message: "An export is being made right now. Try again in a minute.",
  retryable: true,
};

/* ---------- One at a time ---------- */

/** Wallets whose export this instance is building. */
const building = new Set<string>();

/**
 * Takes this instance's place for one export of the wallet, or null while that wallet already has one being made or
 * EXPORTS_AT_ONCE are. Call the release it returns in a finally (a second call does nothing).
 */
export function startExport(wallet: string): (() => void) | null {
  if (building.has(wallet) || building.size >= EXPORTS_AT_ONCE) return null;
  building.add(wallet);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    building.delete(wallet);
  };
}

/* ---------- 10 a day ---------- */

/** Exports this instance started, per wallet: when (to count without the database)... */
const started = new Map<string, number[]>();
/** ...and how many of them have no row in the activity log yet. */
const unlogged = new Map<string, number>();

/**
 * Counts one export of the wallet when it has made fewer than 10 in the last 24 hours: the wallet's "export" rows in
 * the activity log, plus the exports this instance started whose row is not written yet. When the log cannot be read,
 * the exports this instance started in the last 24 hours. Call exportLogged once the export's row is written, or
 * refundExport when it failed.
 */
export async function takeExport(cfg: SupabaseConfig, wallet: string, now: number = Date.now()): Promise<boolean> {
  // Held from before the count, so two requests at once on this instance each see the other.
  unlogged.set(wallet, (unlogged.get(wallet) ?? 0) + 1);
  let made: number;
  try {
    const { count } = await rest(cfg, "select", "costsnap_audit", {
      query: { select: "id", kind: "eq.export", wallet: `eq.${wallet}`, at: `gte.${new Date(now - DAY).toISOString()}` },
      count: true,
      range: [0, 0],
    });
    made = (count ?? 0) + (unlogged.get(wallet) ?? 1) - 1;
  } catch (err) {
    console.warn(`Export: the log could not be counted, counting in memory (${err instanceof HttpError ? err.message : "error"})`);
    made = (started.get(wallet) ?? []).filter((t) => t > now - DAY).length;
  }
  if (started.size > 10_000) {
    for (const [key, times] of started) if (!times.some((t) => t > now - DAY)) started.delete(key);
  }
  const mine = (started.get(wallet) ?? []).filter((t) => t > now - DAY);
  if (made >= EXPORTS_PER_DAY) {
    started.set(wallet, mine);
    exportLogged(wallet);
    return false;
  }
  started.set(wallet, [...mine, now]);
  return true;
}

/** The export's row is in the activity log now (or will never be): the log counts it from here on. */
export function exportLogged(wallet: string): void {
  const n = unlogged.get(wallet) ?? 0;
  if (n <= 1) unlogged.delete(wallet);
  else unlogged.set(wallet, n - 1);
}

/** Gives back the latest export takeExport counted, when it failed before anything was made. */
export function refundExport(wallet: string): void {
  started.get(wallet)?.pop();
  exportLogged(wallet);
}

/* ---------- The table ---------- */

export const CSV_COLUMNS = [
  "proof",
  "verify_url",
  "written_at_utc",
  "sample",
  "merchant",
  "receipt_date",
  "receipt_time",
  "time_zone",
  "receipt_total",
  "currency",
  "payment",
  "token",
  "paid_amount",
  "paid_at_utc",
  "rate_fiat",
  "rate_usd",
  "rate_step",
  "rate_at_utc",
  "value",
  "gap",
  "receipt_sha256",
  "file",
] as const;

/**
 * One CSV cell. A cell that starts with = + - @ (or a tab or carriage return) gets a leading ' so a spreadsheet shows it
 * as text instead of running it as a formula; a plain negative number such as a gap stays a number. Cells with a
 * comma, a quote or a line break are quoted.
 */
export function csvCell(value: string): string {
  let cell = value;
  if (/^[=+\-@\t\r]/.test(cell) && !/^-\d+(\.\d+)?$/.test(cell)) cell = `'${cell}`;
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/** The whole table: a byte order mark, the header and one line per row, lines ending with CRLF. */
export function csvText(rows: string[][]): string {
  return `﻿${[[...CSV_COLUMNS], ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

/* ---------- Names ---------- */

/** A merchant name for a file name: lowercase ASCII letters and digits joined by dashes, at most 40 characters. */
export function slug(text: string | null | undefined): string {
  const plain = (text ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return plain || "receipt";
}

/** receipts/<receipt date>_<merchant>_<first 8 hex of the SHA-256>.<type> */
export function receiptPath(date: string, merchant: string | null, sha256: string, contentType: string): string {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "undated";
  return `receipts/${day}_${slug(merchant)}_${sha256.slice(0, 8)}.${receiptExtension(contentType)}`;
}

/** The name the ZIP is saved under: costsnap-proofs-<first 4 of the wallet>-<UTC date>.zip */
export function exportFileName(wallet: string, at: Date): string {
  return `costsnap-proofs-${wallet.slice(0, 4)}-${at.toISOString().slice(0, 10)}.zip`;
}

/* ---------- The archive ---------- */

export interface BuiltExport {
  zip: Uint8Array<ArrayBuffer>;
  /** Proofs in the archive. */
  count: number;
  /** Receipt files in it. */
  files: number;
  /** Receipt files CostSnap holds that are not in it (over the size limit, or unreadable just now). */
  leftOut: number;
  /** The wallet has more proofs than one archive holds; the newest are in it. */
  truncated: boolean;
}

interface Entry {
  row: ProofRow;
  parsed: ParsedAttestation;
  hash: string;
  merchant: string | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The merchant /api/match prepared for the proof, if any: the chain text has none. */
function merchantOf(row: ProofRow): string | null {
  const fields = isObject(row.fields) ? row.fields : null;
  const receipt = isObject(row.valuation) && isObject(row.valuation.receipt) ? row.valuation.receipt : null;
  const merchant = [fields?.merchant, receipt?.merchant].find((m): m is string => typeof m === "string" && m.trim() !== "");
  return merchant?.trim() ?? null;
}

/** Runs `task` over `items`, `limit` at a time. */
async function pool<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await task(items[next++]!);
  });
  await Promise.all(workers);
}

/**
 * Builds the wallet's archive: its newest 500 proofs and the receipt files the wallet holds for them (its own uploads
 * of them were checked), up to 60 MiB of files. Throws SupabaseError when the database or storage cannot be reached.
 */
export async function buildExport(cfg: SupabaseConfig, wallet: string, now: Date = new Date()): Promise<BuiltExport> {
  const rows = await proofRowsOf(cfg, [wallet], MAX_EXPORT_PROOFS);
  const truncated = rows.length >= MAX_EXPORT_PROOFS && (await proofCountOf(cfg, wallet)) > rows.length;
  const entries: Entry[] = [];
  for (const row of rows) {
    const parsed = parseAttestationText(row.text);
    if (parsed) entries.push({ row, parsed, hash: row.receipt_sha256 ?? parsed.receiptHash, merchant: merchantOf(row) });
  }

  // Which files to include: each file the wallet holds once, newest proofs first, while the size allows.
  const held = await heldFilesOf(
    cfg,
    wallet,
    entries.map((e) => e.hash).filter((h) => h !== SAMPLE.receiptHash),
  );
  const planned: Array<{ file: HeldFile; path: string }> = [];
  const pathOf = new Map<string, string>();
  const usedPaths = new Set<string>();
  let budget = MAX_EXPORT_FILE_BYTES;
  let leftOut = 0;
  for (const entry of entries) {
    const file = held.get(entry.hash);
    if (!file || pathOf.has(entry.hash)) continue;
    if (file.bytes > budget) {
      leftOut++;
      pathOf.set(entry.hash, "");
      continue;
    }
    budget -= file.bytes;
    let path = receiptPath(entry.parsed.receiptTime.date, entry.merchant, entry.hash, file.contentType);
    for (let n = 2; usedPaths.has(path); n++) path = path.replace(/(-\d+)?(\.\w+)$/, `-${n}$2`);
    usedPaths.add(path);
    pathOf.set(entry.hash, path);
    planned.push({ file, path });
  }

  const zip: Zippable = {};
  await pool(planned, DOWNLOADS_AT_ONCE, async ({ file, path }) => {
    const bytes = await download(cfg, RECEIPTS_BUCKET, file.sha256, { maxBytes: MAX_RECEIPT_BYTES }).catch((err: unknown) => {
      console.warn(`Export: a receipt file could not be read (${err instanceof HttpError ? err.message : "error"})`);
      return null;
    });
    if (bytes && bytes.length > 0) {
      // Photos and PDFs are compressed already: stored as they are.
      zip[path] = [bytes, { level: 0 }];
    } else {
      leftOut++;
      pathOf.set(file.sha256, "");
    }
  });

  const base = publicBaseUrl();
  const heldHashes = new Set(held.keys());
  const csvRows: string[][] = [];
  const proofs: Array<Proof & { text: string; file: string | null }> = [];
  for (const entry of entries) {
    const { row, parsed, hash } = entry;
    const file = pathOf.get(hash) || "";
    const currency = parsed.receiptTotal.currency;
    csvRows.push([
      row.signature,
      `${base}/p/${row.signature}`,
      isoSeconds(row.written_at),
      parsed.sample ? "yes" : "no",
      entry.merchant ?? "",
      parsed.receiptTime.date,
      parsed.receiptTime.time ?? "",
      parsed.receiptTime.timeZone,
      formatFiat(parsed.receiptTotal.amount, currency),
      currency,
      parsed.payment,
      parsed.paid.symbol,
      formatToken(parsed.paid.amount),
      isoSeconds(parsed.paid.time),
      String(parsed.rate.fiat),
      String(parsed.rate.usd),
      parsed.rate.granularity,
      isoSeconds(parsed.rate.at),
      formatFiat(parsed.value.amount, currency),
      formatFiat(parsed.receiptTotal.amount - parsed.value.amount, currency),
      hash,
      file,
    ]);
    const proof = proofFromRow(row, heldHashes);
    if (proof) proofs.push({ ...proof, text: row.text, file: file || null });
  }

  const files = Object.keys(zip).length;
  const archive: Zippable = {
    "README.txt": strToU8(readme({ wallet, at: now, count: entries.length, files, leftOut, truncated, sample: entries.some((e) => e.hash === SAMPLE.receiptHash) })),
    "proofs.csv": strToU8(csvText(csvRows)),
    "proofs.json": strToU8(`${JSON.stringify(proofs, null, 2)}\n`),
    ...zip,
  };
  return { zip: zipSync(archive, { level: 6, mtime: now }), count: entries.length, files, leftOut, truncated };
}

function readme(o: { wallet: string; at: Date; count: number; files: number; leftOut: number; truncated: boolean; sample: boolean }): string {
  const lines = [
    "CostSnap export",
    "",
    `Wallet: ${o.wallet}`,
    `Made: ${isoSeconds(o.at)}`,
    `Proofs: ${o.count}, newest first${o.truncated ? ` (the newest ${MAX_EXPORT_PROOFS}; the wallet has more)` : ""}`,
    `Receipt files: ${o.files}`,
    "",
    "What is in this archive",
    "- proofs.csv: one row per proof, as written on Solana: the receipt total, date and time, the payment, the rate and",
    "  its step, the value in the receipt currency and the gap to the receipt total. The verify_url column links each",
    "  proof's public page, and the file column names its receipt file in this archive.",
    "- proofs.json: the same proofs as the CostSnap app shows them. Each has \"text\", the exact text the wallet signed,",
    "  which is what Solana keeps.",
    "- receipts/: the receipt files CostSnap holds for these proofs, named <receipt date>_<merchant>_<first 8 characters",
    "  of the file's SHA-256>.<type>. One archive takes at most 60 MiB of receipt files, newest proofs first.",
    "",
    "How to check a proof",
    "1. Open its verify_url. The page reads the proof from Solana and checks the wallet's signature and the payment live.",
    "2. Drop the proof's receipt file on that page. Your browser computes the file's SHA-256 (the file is not sent",
    "   anywhere); it must be the receipt_sha256 in the proof.",
  ];
  if (o.leftOut > 0) {
    lines.push(
      "",
      `${o.leftOut} receipt file${o.leftOut === 1 ? " is" : "s are"} not in this archive, to keep it within 60 MiB of files or`,
      "because storage could not be read just then; their file cell is empty. Open those proofs in the CostSnap app to get",
      "them.",
    );
  }
  if (o.sample) {
    lines.push("", `Sample proofs name the bundled sample receipt: ${publicBaseUrl()}/sample-receipt.png`);
  }
  return `${lines.join("\n")}\n`;
}

/* ---------- Storage ---------- */

/**
 * Stores the archive under costsnap-exports/<wallet>/<UTC time>-<random>.zip and links it for an hour; the link
 * downloads it under its file name. Throws SupabaseError.
 */
export async function storeExport(
  cfg: SupabaseConfig,
  wallet: string,
  zip: Uint8Array<ArrayBuffer>,
  now: Date = new Date(),
): Promise<{ path: string; url: string; expiresAt: string }> {
  const stamp = isoSeconds(now).replace(/[-:]/g, "");
  const path = `${wallet}/${stamp}-${randomBytes(6).toString("hex")}.zip`;
  await uploadBytes(cfg, EXPORTS_BUCKET, path, zip, "application/zip");
  const link = await signedUrl(cfg, EXPORTS_BUCKET, path, EXPORT_LINK_TTL_SEC);
  return {
    path,
    url: `${link}${link.includes("?") ? "&" : "?"}download=${encodeURIComponent(exportFileName(wallet, now))}`,
    expiresAt: new Date(now.getTime() + EXPORT_LINK_TTL_SEC * 1000).toISOString(),
  };
}

/** Deletes the wallet's stored exports older than an hour; returns how many went. Throws SupabaseError. */
export async function removeOldExports(cfg: SupabaseConfig, wallet: string, now: number = Date.now()): Promise<number> {
  const objects = await listObjects(cfg, EXPORTS_BUCKET, wallet, { limit: 100 });
  const old = objects
    .filter((o) => o.createdAt !== null && Date.parse(o.createdAt) < now - HOUR)
    .map((o) => `${wallet}/${o.name}`);
  if (old.length > 0) await removeObjects(cfg, EXPORTS_BUCKET, old);
  return old.length;
}

let lastSweep = 0;

/**
 * Deletes every wallet's stored exports older than an hour, at most once every 10 minutes per instance (it runs after
 * each export's answer), in the first 100 wallets' folders. Throws SupabaseError.
 */
export async function sweepExports(cfg: SupabaseConfig, now: number = Date.now()): Promise<number> {
  if (now - lastSweep < 10 * MINUTE) return 0;
  lastSweep = now;
  return removeExpiredExports(cfg, now, { maxFolders: 100, deadline: Date.now() + 30_000 });
}

/**
 * Deletes the stored exports older than an hour in up to `maxFolders` wallets' folders (the daily clean-up passes
 * many); the folders are listed first, a hundred at a time. Past `deadline` (ms, by the clock) no further page or
 * folder is started: what is left goes next time. Returns how many exports went. Throws SupabaseError.
 */
export async function removeExpiredExports(
  cfg: SupabaseConfig,
  now: number = Date.now(),
  opts: { maxFolders?: number; deadline?: number } = {},
): Promise<number> {
  const maxFolders = opts.maxFolders ?? 5_000;
  const deadline = opts.deadline ?? Infinity;
  const wallets: string[] = [];
  for (let offset = 0; offset < maxFolders && Date.now() <= deadline; offset += 100) {
    const page = await listObjects(cfg, EXPORTS_BUCKET, "", { limit: Math.min(100, maxFolders - offset), offset });
    // Folders are listed without a creation time; each is a wallet.
    for (const o of page) if (o.createdAt === null && ADDRESS.test(o.name)) wallets.push(o.name);
    if (page.length < 100) break;
  }
  let removed = 0;
  for (const wallet of wallets) {
    if (Date.now() > deadline) break;
    removed += await removeOldExports(cfg, wallet, now);
  }
  return removed;
}
