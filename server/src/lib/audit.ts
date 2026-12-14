/**
 * The activity log: one row in costsnap_audit per event, so that a dispute about a proof can be looked into later
 * (who read what, who changed what, which payment was offered and which one was signed).
 *
 * Rows are written after the answer through later(), and never hold a request up or make it fail; without
 * Supabase nothing is written. Who asked is kept as the salted hashes the limits use, the country as the platform
 * reports it and the app line as the phone describes itself. `data` holds what the event was about: never a key, a
 * session, a signature's bytes or a file.
 */

import { APP_HEADER } from "./api";
import { HttpError } from "./http";
import { later } from "./later";
import { clientHashes, clientKey } from "./limits";
import { rest, supabaseConfig, type SupabaseConfig } from "./supabase";

export type AuditKind =
  | "read"
  | "match"
  | "upload"
  | "attest"
  | "attest_sent"
  | "attest_failed"
  | "sign_in"
  | "export"
  | "telegram_link"
  | "telegram_unlink"
  | "telegram_send"
  | "identity_start"
  | "identity_update"
  | "proof_file";

export interface AuditEvent {
  kind: AuditKind;
  wallet?: string | null;
  receiptSha256?: string | null;
  proofSignature?: string | null;
  data?: Record<string, unknown>;
}

export interface AuditRow {
  kind: AuditKind;
  wallet: string | null;
  receipt_sha256: string | null;
  proof_signature: string | null;
  device_hash: string | null;
  network_hash: string | null;
  country: string | null;
  app: string | null;
  data: Record<string, unknown>;
}

/** Longest `data` kept, as JSON. Events carry far less; a larger one is replaced by a note of its size. */
const MAX_DATA_CHARS = 16_384;
const MAX_APP_CHARS = 200;

/** Who asked, from the request headers, as the log keeps it. */
function subjectOf(headers: Headers): Pick<AuditRow, "device_hash" | "network_hash" | "country" | "app"> {
  const hashes = clientHashes(clientKey(headers));
  const country = headers.get("x-vercel-ip-country")?.trim().toUpperCase() ?? "";
  const app = (headers.get(APP_HEADER) ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_APP_CHARS);
  return {
    device_hash: hashes.device,
    network_hash: hashes.network,
    country: /^[A-Z]{2}$/.test(country) ? country : null,
    app: app || null,
  };
}

function rowOf(subject: ReturnType<typeof subjectOf>, event: AuditEvent): AuditRow {
  let data = event.data ?? {};
  const size = JSON.stringify(data).length;
  if (size > MAX_DATA_CHARS) data = { truncated: true, chars: size };
  return {
    kind: event.kind,
    wallet: event.wallet ?? null,
    receipt_sha256: event.receiptSha256 ?? null,
    proof_signature: event.proofSignature ?? null,
    ...subject,
    data,
  };
}

/** The row an event becomes, without writing it. */
export function auditRow(headers: Headers, event: AuditEvent): AuditRow {
  return rowOf(subjectOf(headers), event);
}

/** Logs one event after the answer. Never throws. */
export function audit(req: { headers: Headers }, event: AuditEvent): void {
  auditWith(req, event.kind, async () => event);
}

/**
 * Logs one event now and waits until it is written, for an event that a later check counts (exports). Never throws:
 * a failure is logged with its short reason.
 */
export async function auditNow(req: { headers: Headers }, event: AuditEvent): Promise<void> {
  const cfg = supabaseConfig();
  if (!cfg) return;
  try {
    await rest(cfg, "insert", "costsnap_audit", { body: auditRow(req.headers, event) });
  } catch (err) {
    console.warn(`Audit: ${event.kind} could not be written (${err instanceof HttpError ? err.message : err instanceof Error ? err.name : "error"})`);
  }
}

/**
 * Logs one event now and throws when it cannot be written: for an event something depends on (a proof transaction is
 * sent only once its "attest_sent" row is in the log). Throws SupabaseError.
 */
export async function auditRequired(cfg: SupabaseConfig, req: { headers: Headers }, event: AuditEvent): Promise<void> {
  await rest(cfg, "insert", "costsnap_audit", { body: auditRow(req.headers, event) });
}

/**
 * Logs one event whose details need a lookup first (e.g. what changed since the reading): `build` runs after the
 * answer too. Who asked is taken from the request now. Never throws.
 */
export function auditWith(
  req: { headers: Headers },
  kind: AuditKind,
  build: (cfg: SupabaseConfig) => Promise<AuditEvent>,
): void {
  const cfg = supabaseConfig();
  if (!cfg) return;
  let subject: ReturnType<typeof subjectOf>;
  try {
    subject = subjectOf(req.headers);
  } catch {
    return;
  }
  later(async () => {
    const event = await build(cfg);
    await rest(cfg, "insert", "costsnap_audit", { body: rowOf(subject, event) });
  }, `audit ${kind}`);
}

/** A reading in the log: its row id and its data. */
export interface LoggedRead {
  id: number;
  data: Record<string, unknown>;
}

/**
 * The latest successful "read" event for a receipt file made from the same phone as `from` (its salted device hash),
 * or null. Another phone's reading of the same file is never used: what one person changed is compared with what was
 * read for that person. Without a device id the network stands in, but only for readings that had no device id
 * either; with neither, there is nothing to compare with.
 */
export async function latestRead(
  cfg: SupabaseConfig,
  receiptSha256: string,
  from: { device: string | null; network: string | null },
): Promise<LoggedRead | null> {
  const who: Record<string, string> | null = from.device
    ? { device_hash: `eq.${from.device}` }
    : from.network
      ? { device_hash: "is.null", network_hash: `eq.${from.network}` }
      : null;
  if (!who) return null;
  const { rows } = await rest<{ id: number | string; data: Record<string, unknown> | null }>(cfg, "select", "costsnap_audit", {
    query: {
      select: "id,data",
      kind: "eq.read",
      receipt_sha256: `eq.${receiptSha256}`,
      "data->>ok": "eq.true",
      ...who,
      order: "at.desc",
      limit: 1,
    },
  });
  const row = rows[0];
  return row ? { id: Number(row.id), data: row.data ?? {} } : null;
}
