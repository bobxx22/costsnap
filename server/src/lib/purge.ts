/**
 * The daily clean-up (GET /api/cron/purge, which Vercel's cron calls once a day): what the privacy page says is deleted
 * after a while is deleted here. Each step runs on its own (one that fails does not stop the others), is bounded
 * (rows per run, and a deadline for the whole run) and reports counts only.
 *
 *   events     limit counters and spend records older than 30 days (costsnap_purge_old_events)
 *   part2      Telegram link codes and sign-in nonces older than a day, prepared texts older than 30 days and the
 *              activity log older than five years (costsnap_purge_part2)
 *   staging    uploads three hours after their latest link (links work two): the objects, then their rows
 *   retention  proofs older than five years; holders older than five years whose wallet has no proof of the file left
 *   unused     files never tied to a proof: holders older than 7 days of a file no proof names, then a stored file
 *              older than 7 days that nobody holds and no proof names (its object, then its row)
 *   unchecked  objects at the top of the receipts bucket that no file row names, three hours after they were written
 *   exports    stored export ZIPs older than an hour; last, since anyone can make many, and it stops at the deadline
 *
 * So a receipt file stays while a proof of the last five years names it, and 7 days when none ever does. "Names" counts
 * a filed proof, an "attest" event and an "attest_sent" event (logged before a proof transaction goes out) in the log,
 * and an "attest_failed" event of a proof Solana had not confirmed yet: a proof that landed late, or whose filing
 * failed, still keeps its file.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { removeExpiredExports } from "./export";
import { DAY, HOUR, HttpError } from "./http";
import { isStagingPath, RECEIPTS_BUCKET } from "./receipt-store";
import { SAMPLE } from "./sample";
import { listObjects, removeObjects, rest, rpc, type SupabaseConfig } from "./supabase";

/** Upload links work two hours; their staging objects go an hour after that. */
export const STAGING_TTL_MS = 3 * HOUR;
/** A file no proof names is kept this long after it was checked. */
export const UNUSED_FILE_TTL_MS = 7 * DAY;
export const RETENTION_YEARS = 5;

/** Rows asked for at once, and at most per step and run. */
const PAGE = 100;
const MAX_ROWS = 5_000;
/**
 * Staging rows asked for at once: their paths go into the delete request's URL, and 50 keep it near 6 KB, within what
 * every Supabase gateway takes (a local stack refuses about 8 KB). Every checked upload leaves its row for this step.
 */
const STAGING_PAGE = 50;
/**
 * Rows a lookup asks for at most, well under Supabase's own cap of 1,000 rows an answer: an answer this full may have
 * been cut off, so it is asked again in parts.
 */
const SELECT_CAP = 200;

export type PurgeStep = "events" | "part2" | "staging" | "retention" | "unused" | "unchecked" | "exports";

export interface PurgeReport {
  /** Every step ran and none failed. */
  ok: boolean;
  /** What went, by kind: counts only. */
  counts: Record<string, number>;
  failed: PurgeStep[];
  /** Steps not started because the run's deadline had passed. */
  skipped: PurgeStep[];
}

/** Whether an Authorization header carries the cron secret, compared in constant time; never without a secret. */
export function cronAuthorized(header: string | null, secret: string | undefined): boolean {
  if (!secret || !header) return false;
  const digest = (text: string) => createHash("sha256").update(text, "utf8").digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

/**
 * Runs every step. `now` sets what counts as old; past `deadline` (ms, by the clock) no new batch or step starts.
 * Never throws: a step that fails is reported (and logged with its short reason).
 */
export async function runPurge(cfg: SupabaseConfig, now: number = Date.now(), opts: { deadline?: number } = {}): Promise<PurgeReport> {
  const deadline = opts.deadline ?? Date.now() + 240_000;
  const steps: Array<[PurgeStep, () => Promise<Record<string, number>>]> = [
    ["events", async () => ({ events: countOf(await rpc(cfg, "costsnap_purge_old_events", {})) })],
    ["part2", async () => ({ part2: countOf(await rpc(cfg, "costsnap_purge_part2", {})) })],
    ["staging", async () => ({ staging: await purgeStaging(cfg, now, deadline) })],
    // Before "unused": a file whose last proof just went is deleted in the same run.
    ["retention", () => purgeRetention(cfg, now, deadline)],
    ["unused", () => purgeUnused(cfg, now, deadline)],
    ["unchecked", async () => ({ unchecked: await purgeUnchecked(cfg, now, deadline) })],
    // Last: anyone can make export folders, and they must never keep the steps above from running.
    ["exports", async () => ({ exports: await removeExpiredExports(cfg, now, { deadline }) })],
  ];
  const report: PurgeReport = { ok: true, counts: {}, failed: [], skipped: [] };
  for (const [step, run] of steps) {
    if (Date.now() > deadline) {
      report.skipped.push(step);
      continue;
    }
    try {
      Object.assign(report.counts, await run());
    } catch (err) {
      report.failed.push(step);
      console.warn(`Purge: ${step} failed (${err instanceof HttpError ? err.message : err instanceof Error ? err.name : "error"})`);
    }
  }
  report.ok = report.failed.length === 0 && report.skipped.length === 0;
  return report;
}

function countOf(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new Error("unexpected answer");
  return n;
}

const isoBefore = (now: number, ms: number) => new Date(now - ms).toISOString();

/** The same date and time `years` years earlier, UTC. */
function yearsBefore(now: number, years: number): string {
  const at = new Date(now);
  at.setUTCFullYear(at.getUTCFullYear() - years);
  return at.toISOString();
}

const inList = (values: string[]) => `in.(${values.join(",")})`;
const SHA256 = /^[0-9a-f]{64}$/;

/**
 * Which of `values` have at least one row in `table` whose `column` is that value (and that match `filters`). An
 * answer that may be cut off is asked again in halves, so a value with rows is never missed. Throws SupabaseError.
 */
async function present(cfg: SupabaseConfig, table: string, column: string, values: string[], filters: Record<string, string> = {}): Promise<Set<string>> {
  const found = new Set<string>();
  if (values.length === 0) return found;
  const { rows } = await rest<Record<string, unknown>>(cfg, "select", table, {
    query: { select: column, ...filters, [column]: inList(values), limit: SELECT_CAP },
  });
  if (rows.length >= SELECT_CAP && values.length > 1) {
    const half = Math.ceil(values.length / 2);
    for (const part of [values.slice(0, half), values.slice(half)]) {
      for (const value of await present(cfg, table, column, part, filters)) found.add(value);
    }
    return found;
  }
  for (const row of rows) if (typeof row[column] === "string") found.add(row[column] as string);
  return found;
}

/**
 * Files a proof names: a filed proof; an "attest" event (a proof whose filing failed); an "attest_sent" event (a proof
 * transaction went out, and may have landed after the answer); or an "attest_failed" event of a proof Solana had not
 * confirmed yet (one sent before "attest_sent" was logged).
 */
async function namedFiles(cfg: SupabaseConfig, hashes: string[]): Promise<Set<string>> {
  const [proofs, events, unconfirmed] = await Promise.all([
    present(cfg, "costsnap_proofs", "receipt_sha256", hashes),
    present(cfg, "costsnap_audit", "receipt_sha256", hashes, { kind: "in.(attest,attest_sent)" }),
    present(cfg, "costsnap_audit", "receipt_sha256", hashes, { kind: "eq.attest_failed", "data->>reason": "eq.unconfirmed" }),
  ]);
  return new Set([...proofs, ...events, ...unconfirmed]);
}

/* ---------- Steps ---------- */

/**
 * Deletes uploads whose latest link is more than three hours old: the staging objects, then their rows (a row whose
 * link was handed out again meanwhile stays). Only staging paths are ever deleted here. Returns how many rows went.
 */
export async function purgeStaging(cfg: SupabaseConfig, now: number, deadline = Infinity): Promise<number> {
  const cutoff = isoBefore(now, STAGING_TTL_MS);
  let removed = 0;
  while (removed < MAX_ROWS && Date.now() <= deadline) {
    const { rows } = await rest<{ path: string }>(cfg, "select", "costsnap_staging", {
      query: { select: "path", created_at: `lt.${cutoff}`, order: "created_at.asc,path.asc", limit: STAGING_PAGE },
    });
    if (rows.length === 0) break;
    const paths = rows.map((r) => r.path);
    const staged = paths.filter(isStagingPath);
    if (staged.length > 0) await removeObjects(cfg, RECEIPTS_BUCKET, staged);
    await rest(cfg, "delete", "costsnap_staging", { query: { path: inList(paths), created_at: `lt.${cutoff}` } });
    removed += rows.length;
    if (rows.length < STAGING_PAGE) break;
  }
  return removed;
}

/**
 * Five years: deletes proofs written more than five years ago, then holders checked more than five years ago unless
 * their wallet still has a proof of that file (whose file stays with it). Stored files go through purgeUnused once
 * nothing needs them.
 */
export async function purgeRetention(cfg: SupabaseConfig, now: number, deadline = Infinity): Promise<{ oldProofs: number; oldHolders: number }> {
  const cutoff = yearsBefore(now, RETENTION_YEARS);
  let oldProofs = 0;
  while (oldProofs < MAX_ROWS && Date.now() <= deadline) {
    const { rows } = await rest<{ signature: string }>(cfg, "select", "costsnap_proofs", {
      query: { select: "signature", written_at: `lt.${cutoff}`, order: "written_at.asc,signature.asc", limit: PAGE },
    });
    if (rows.length === 0) break;
    await rest(cfg, "delete", "costsnap_proofs", { query: { signature: inList(rows.map((r) => r.signature)), written_at: `lt.${cutoff}` } });
    oldProofs += rows.length;
    if (rows.length < PAGE) break;
  }

  let oldHolders = 0;
  // Holders kept so far stay ahead in the order: the next page starts after them.
  let kept = 0;
  for (let seen = 0; seen < MAX_ROWS && Date.now() <= deadline; ) {
    const { rows } = await rest<{ sha256: string; wallet: string }>(cfg, "select", "costsnap_receipt_holders", {
      query: { select: "sha256,wallet", verified_at: `lt.${cutoff}`, order: "verified_at.asc,sha256.asc,wallet.asc", limit: PAGE, offset: kept },
    });
    if (rows.length === 0) break;
    seen += rows.length;
    const byWallet = new Map<string, string[]>();
    for (const row of rows) byWallet.set(row.wallet, [...(byWallet.get(row.wallet) ?? []), row.sha256]);
    for (const [wallet, hashes] of byWallet) {
      const proven = await present(cfg, "costsnap_proofs", "receipt_sha256", hashes, { signer: `eq.${wallet}` });
      const gone = hashes.filter((h) => !proven.has(h));
      kept += hashes.length - gone.length;
      if (gone.length === 0) continue;
      const { rows: deleted } = await rest(cfg, "delete", "costsnap_receipt_holders", {
        query: { wallet: `eq.${wallet}`, sha256: inList(gone), verified_at: `lt.${cutoff}`, select: "sha256" },
        returning: true,
      });
      oldHolders += deleted.length;
    }
    if (rows.length < PAGE) break;
  }
  return { oldProofs, oldHolders };
}

/**
 * Files never tied to a proof. First the holders checked more than 7 days ago of files no proof names; then each
 * stored file older than 7 days that no holder and no proof is left for: its object, then its row. (The row goes last:
 * a check of the same file in between still finds the row, and its wallet is not served the file until the next
 * upload stores it again, since being served needs the row.) Only final paths of 64 hex characters are deleted.
 */
export async function purgeUnused(cfg: SupabaseConfig, now: number, deadline = Infinity): Promise<{ unusedHolders: number; unusedFiles: number }> {
  const cutoff = isoBefore(now, UNUSED_FILE_TTL_MS);

  let unusedHolders = 0;
  let kept = 0;
  for (let seen = 0; seen < MAX_ROWS && Date.now() <= deadline; ) {
    const { rows } = await rest<{ sha256: string }>(cfg, "select", "costsnap_receipt_holders", {
      query: { select: "sha256", verified_at: `lt.${cutoff}`, order: "verified_at.asc,sha256.asc,wallet.asc", limit: PAGE, offset: kept },
    });
    if (rows.length === 0) break;
    seen += rows.length;
    const hashes = [...new Set(rows.map((r) => r.sha256))];
    const named = await namedFiles(cfg, hashes);
    kept += rows.filter((r) => named.has(r.sha256)).length;
    const unnamed = hashes.filter((h) => !named.has(h));
    if (unnamed.length > 0) {
      const { rows: deleted } = await rest(cfg, "delete", "costsnap_receipt_holders", {
        query: { sha256: inList(unnamed), verified_at: `lt.${cutoff}`, select: "sha256" },
        returning: true,
      });
      unusedHolders += deleted.length;
    }
    if (rows.length < PAGE) break;
  }

  let unusedFiles = 0;
  kept = 0;
  for (let seen = 0; seen < MAX_ROWS && Date.now() <= deadline; ) {
    const { rows } = await rest<{ sha256: string }>(cfg, "select", "costsnap_receipt_files", {
      query: { select: "sha256", stored_at: `lt.${cutoff}`, order: "stored_at.asc,sha256.asc", limit: PAGE, offset: kept },
    });
    if (rows.length === 0) break;
    seen += rows.length;
    const hashes = rows.map((r) => r.sha256);
    const [named, held] = await Promise.all([namedFiles(cfg, hashes), present(cfg, "costsnap_receipt_holders", "sha256", hashes)]);
    const unused = hashes.filter((h) => !named.has(h) && !held.has(h) && h !== SAMPLE.receiptHash && SHA256.test(h));
    kept += hashes.length - unused.length;
    if (unused.length > 0) {
      await removeObjects(cfg, RECEIPTS_BUCKET, unused);
      const { rows: deleted } = await rest(cfg, "delete", "costsnap_receipt_files", {
        query: { sha256: inList(unused), stored_at: `lt.${cutoff}`, select: "sha256" },
        returning: true,
      });
      unusedFiles += deleted.length;
    }
    if (rows.length < PAGE) break;
  }
  return { unusedHolders, unusedFiles };
}

/**
 * Objects at the top of the receipts bucket that no file row names, written more than three hours ago: uploads through
 * links from before staging paths, which nobody checked, or checked bytes whose row was never written (a check stores
 * the object first). A checked file always has its row, so it is never touched; the next upload of a file whose
 * object went stores it again. At most MAX_ROWS objects are looked at per run, oldest first; safe to run every day.
 * Returns how many went.
 */
export async function purgeUnchecked(cfg: SupabaseConfig, now: number, deadline = Infinity): Promise<number> {
  const cutoff = now - STAGING_TTL_MS;
  let removed = 0;
  // Objects kept so far stay ahead in the listing: the next page starts after them.
  let kept = 0;
  for (let seen = 0; seen < MAX_ROWS && Date.now() <= deadline; ) {
    const page = await listObjects(cfg, RECEIPTS_BUCKET, "", { limit: PAGE, offset: kept });
    if (page.length === 0) break;
    seen += page.length;
    // Folders (incoming/) have no creation time; anything not named by a SHA-256 is not a final path.
    const old = page
      .filter((o) => o.createdAt !== null && Date.parse(o.createdAt) < cutoff && SHA256.test(o.name) && o.name !== SAMPLE.receiptHash)
      .map((o) => o.name);
    const filed = await present(cfg, "costsnap_receipt_files", "sha256", old);
    const unchecked = old.filter((h) => !filed.has(h));
    if (unchecked.length > 0) removed += (await removeObjects(cfg, RECEIPTS_BUCKET, unchecked)).length;
    kept += page.length - unchecked.length;
    if (page.length < PAGE) break;
  }
  return removed;
}
