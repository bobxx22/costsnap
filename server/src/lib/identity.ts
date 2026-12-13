/**
 * Passport or ID checks through Didit (optional for the person). CostSnap keeps only the result: Didit's session id,
 * its status, the environment it ran in and the dates, in costsnap_identity. Never a name, a document or an image:
 * the decision Didit's webhook carries is not read.
 *
 * The flow: /api/identity/start creates a Didit session for the signed-in wallet (vendor_data = the wallet) and hands
 * the app its link; Didit calls /api/identity/webhook as the status changes; the app reads the result through /api/me.
 * Signature headers, the age limit, the statuses and the environments follow Didit's documentation
 * (docs.didit.me: integration/webhooks, sessions-api/create-session).
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { ADDRESS } from "./base58";
import type { IdentityCheck } from "./contract";
import { env } from "./env";
import { HttpError } from "./http";
import { rest, type SupabaseConfig } from "./supabase";

export const DIDIT_API = "https://verification.didit.me";
/** Where Didit sends the person back to: the app's own link (the /identity/done page covers browsers without it). */
export const IDENTITY_CALLBACK = "costsnap://identity-done";
/** Didit: reject a webhook whose X-Timestamp is more than 300 seconds off. */
export const WEBHOOK_MAX_SKEW_SEC = 300;

export interface DiditConfig {
  apiKey: string;
  workflowId: string;
  webhookSecret: string;
}

/** The Didit settings, or null when any of the three is missing (the feature is off). */
export function diditConfig(): DiditConfig | null {
  const apiKey = env("DIDIT_API_KEY");
  const workflowId = env("DIDIT_WORKFLOW_ID");
  const webhookSecret = env("DIDIT_WEBHOOK_SECRET");
  return apiKey && workflowId && webhookSecret ? { apiKey, workflowId, webhookSecret } : null;
}

/* ---------- Statuses ---------- */

/** Didit's session statuses (exact, case-sensitive), as the app shows them. An unknown status claims nothing. */
export const IDENTITY_STATUS: Record<string, IdentityCheck["status"]> = {
  Approved: "approved",
  Declined: "declined",
  "In Review": "in_review",
  "Not Started": "pending",
  "In Progress": "pending",
  "Awaiting User": "pending",
  Resubmitted: "pending",
  Abandoned: "none",
  Expired: "none",
  "Kyc Expired": "none",
};

/**
 * How far along a session is, for two events Didit dated in the same second: the later stage wins. A result (or the
 * end of the session) comes after a review, which comes after the person's own steps.
 */
const STAGE: Record<string, number> = {
  "Not Started": 0,
  "In Progress": 1,
  "Awaiting User": 1,
  Resubmitted: 1,
  "In Review": 2,
  Approved: 3,
  Declined: 3,
  Abandoned: 3,
  Expired: 3,
  "Kyc Expired": 3,
};

/** Didit's environment of a check that is not a test. The other value it documents is "sandbox". */
export const LIVE_ENVIRONMENT = "live";

export interface IdentityRow {
  wallet: string;
  session_id: string;
  status: string;
  environment: string | null;
  updated_at: string;
  approved_at: string | null;
  event_at: string | null;
}

const NO_IDENTITY: IdentityCheck = { status: "none", testMode: false, updatedAt: null };

/**
 * The identity check from its row. Test mode unless the server is not in test mode and the check ran in Didit's live
 * environment: an environment not known yet (no webhook so far) counts as test mode.
 */
export function identityFromRow(row: Pick<IdentityRow, "status" | "environment" | "updated_at"> | null): IdentityCheck {
  if (!row) return NO_IDENTITY;
  return {
    status: IDENTITY_STATUS[row.status] ?? "none",
    testMode: env("DIDIT_TEST_MODE") === "1" || row.environment !== LIVE_ENVIRONMENT,
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

const ROW_COLUMNS = "wallet,session_id,status,environment,updated_at,approved_at,event_at";

/** The wallet's identity row, or null. Throws SupabaseError. */
export async function identityRow(cfg: SupabaseConfig, wallet: string): Promise<IdentityRow | null> {
  const { rows } = await rest<IdentityRow>(cfg, "select", "costsnap_identity", {
    query: { select: ROW_COLUMNS, wallet: `eq.${wallet}`, limit: 1 },
  });
  return rows[0] ?? null;
}

/** An approved check of the wallet for the proof page: when, and whether it was a test. Throws SupabaseError. */
export async function approvedIdentity(cfg: SupabaseConfig, wallet: string): Promise<{ at: string; testMode: boolean } | null> {
  const row = await identityRow(cfg, wallet);
  const check = identityFromRow(row);
  if (!row || check.status !== "approved") return null;
  return { at: new Date(row.approved_at ?? row.updated_at).toISOString(), testMode: check.testMode };
}

/* ---------- Starting a check ---------- */

/** Didit refused or could not be reached. Carries only the status, never the key or the answer's text. */
export class DiditError extends HttpError {
  constructor(status: number, message: string) {
    super(status, new URL(DIDIT_API).host, message);
    this.name = "DiditError";
  }
}

const SESSION_TIMEOUT_MS = 15_000;

/** A new Didit session for the wallet (Didit may hand back the wallet's unfinished one instead). */
export async function createDiditSession(config: DiditConfig, wallet: string): Promise<{ sessionId: string; url: string; status: string }> {
  let res: Response;
  try {
    res = await fetch(`${DIDIT_API}/v3/session/`, {
      method: "POST",
      headers: { "x-api-key": config.apiKey, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        workflow_id: config.workflowId,
        vendor_data: wallet,
        callback: IDENTITY_CALLBACK,
        callback_method: "both",
        metadata: { wallet },
      }),
      signal: AbortSignal.timeout(SESSION_TIMEOUT_MS),
    });
  } catch (err) {
    throw new DiditError(0, `Didit: ${(err as Error).name === "TimeoutError" ? "timed out" : "network error"}`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new DiditError(res.status, `Didit: HTTP ${res.status}`);
  }
  const body = (await res.json().catch(() => null)) as { session_id?: unknown; url?: unknown; status?: unknown } | null;
  const sessionId = typeof body?.session_id === "string" ? body.session_id : "";
  const url = typeof body?.url === "string" ? body.url : "";
  if (!/^[A-Za-z0-9-]{8,64}$/.test(sessionId) || !isHttpsUrl(url)) throw new DiditError(502, "Didit: unexpected answer");
  const status = typeof body?.status === "string" && body.status in IDENTITY_STATUS ? body.status : "Not Started";
  return { sessionId, url, status };
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:" && value.length <= 2048;
  } catch {
    return false;
  }
}

export type StartResult =
  | { url: null; identity: IdentityCheck; started: false }
  | { url: string; identity: IdentityCheck; started: true; sessionId: string; status: string };

/**
 * Starts a check for the wallet: none when it is approved already; otherwise a Didit session, recorded as the wallet's
 * current one. When Didit hands back the session already on record (the person had not finished it), the row stays as
 * the webhooks left it. Throws DiditError or SupabaseError.
 */
export async function startIdentityCheck(cfg: SupabaseConfig, config: DiditConfig, wallet: string): Promise<StartResult> {
  const current = await identityRow(cfg, wallet);
  if (current && IDENTITY_STATUS[current.status] === "approved") {
    return { url: null, identity: identityFromRow(current), started: false };
  }
  const session = await createDiditSession(config, wallet);
  let row: IdentityRow;
  if (current && current.session_id === session.sessionId) {
    row = current;
  } else {
    const now = new Date().toISOString();
    row = {
      wallet,
      session_id: session.sessionId,
      status: session.status,
      environment: null,
      updated_at: now,
      approved_at: null,
      event_at: null,
    };
    await rest(cfg, "upsert", "costsnap_identity", { body: { ...row, provider: "didit" }, onConflict: "wallet" });
  }
  return { url: session.url, identity: identityFromRow(row), started: true, sessionId: session.sessionId, status: row.status };
}

/* ---------- The webhook ---------- */

/**
 * Didit's X-Signature-V2 input: the parsed body as compact JSON with the keys of every object sorted, whole floats
 * written as integers and other characters left unescaped. JSON.parse already makes 100.0 the number 100, and
 * JSON.stringify writes it as "100" and leaves non-ASCII text as it is.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    // Python's sort_keys orders by code point, as does comparing the strings directly.
    for (const key of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      sorted[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

const hmacHex = (secret: string, data: Uint8Array | string) => createHmac("sha256", secret).update(data).digest("hex");

function sameHex(expected: string, given: string | null): boolean {
  if (!given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given.trim().toLowerCase());
  return a.length === b.length && timingSafeEqual(a, b);
}

export type WebhookCheck = "ok" | "stale" | "bad_signature";

/**
 * Checks a webhook from Didit: X-Timestamp within 300 seconds of now, and X-Signature (hex HMAC-SHA256 of the raw
 * body) or X-Signature-V2 (hex HMAC-SHA256 of the canonical JSON) made with the webhook secret. The "-Previous" headers
 * Didit adds for a day after the secret is rotated count too. Every comparison takes constant time.
 */
export function checkWebhook(raw: Uint8Array, headers: Headers, secret: string, nowSec: number = Date.now() / 1000): WebhookCheck {
  const timestamp = Number(headers.get("x-timestamp"));
  if (!headers.get("x-timestamp") || !Number.isFinite(timestamp) || Math.abs(nowSec - timestamp) > WEBHOOK_MAX_SKEW_SEC) {
    return "stale";
  }
  const rawHex = hmacHex(secret, raw);
  if (sameHex(rawHex, headers.get("x-signature")) || sameHex(rawHex, headers.get("x-signature-previous"))) return "ok";
  let canonical: string;
  try {
    canonical = canonicalJson(JSON.parse(Buffer.from(raw).toString("utf8")));
  } catch {
    return "bad_signature";
  }
  const v2Hex = hmacHex(secret, canonical);
  if (sameHex(v2Hex, headers.get("x-signature-v2")) || sameHex(v2Hex, headers.get("x-signature-v2-previous"))) return "ok";
  return "bad_signature";
}

/** What the server takes from a webhook: nothing about the person beyond the wallet it was started for. */
export interface IdentityEvent {
  wallet: string;
  sessionId: string;
  status: string;
  environment: string | null;
  /** When Didit made the event, ms since the epoch. */
  createdAt: number;
}

/** Session events; others (transactions, users, businesses...) say nothing about a wallet's check. */
const SESSION_EVENTS = new Set(["status.updated", "data.updated"]);

/** The event a webhook body carries, or null when it is not a session status the server records. */
export function identityEvent(body: unknown): IdentityEvent | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.webhook_type === "string" && !SESSION_EVENTS.has(b.webhook_type)) return null;
  const metadata = b.metadata && typeof b.metadata === "object" ? (b.metadata as Record<string, unknown>) : {};
  const wallet = [b.vendor_data, metadata.wallet].find((v): v is string => typeof v === "string" && ADDRESS.test(v));
  const sessionId = typeof b.session_id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(b.session_id) ? b.session_id : null;
  const status = typeof b.status === "string" && b.status in IDENTITY_STATUS ? b.status : null;
  const createdAt = eventTime(b.created_at);
  if (!wallet || !sessionId || !status || createdAt === null) return null;
  const environment = typeof b.environment === "string" && /^[a-z_]{1,20}$/.test(b.environment) ? b.environment : null;
  return { wallet, sessionId, status, environment, createdAt };
}

/** Didit's created_at: Unix seconds (an ISO time is read too). */
function eventTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value * 1000);
  if (typeof value === "string" && /^\d{9,11}(\.\d+)?$/.test(value)) return Math.round(Number(value) * 1000);
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

/** Whether an event should replace what the row holds: newer, or as new and a later stage. */
export function supersedes(event: Pick<IdentityEvent, "status" | "createdAt">, row: Pick<IdentityRow, "status" | "event_at">): boolean {
  if (!row.event_at) return true;
  const at = Date.parse(row.event_at);
  if (Number.isNaN(at) || event.createdAt > at) return true;
  return event.createdAt === at && (STAGE[event.status] ?? -1) > (STAGE[row.status] ?? -1);
}

export type ApplyResult = "applied" | "unchanged" | "older" | "unknown_session";

/**
 * Records an event on the wallet's row when it belongs to the wallet's current session and is newer than what the row
 * holds (Didit does not promise any order). The write is conditional on the row being as it was read, so two events
 * arriving together cannot overwrite each other out of order. Throws SupabaseError.
 */
export async function applyIdentityEvent(cfg: SupabaseConfig, event: IdentityEvent): Promise<ApplyResult> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await identityRow(cfg, event.wallet);
    if (!row || row.session_id !== event.sessionId) return "unknown_session";
    if (!supersedes(event, row)) return "older";
    const eventAt = new Date(event.createdAt).toISOString();
    const changed = row.status !== event.status;
    const update: Record<string, unknown> = { status: event.status, environment: event.environment ?? row.environment, event_at: eventAt };
    if (changed) update.updated_at = eventAt;
    if (event.status === "Approved" && (changed || !row.approved_at)) update.approved_at = eventAt;
    const { rows } = await rest(cfg, "update", "costsnap_identity", {
      query: {
        wallet: `eq.${row.wallet}`,
        session_id: `eq.${row.session_id}`,
        status: `eq.${row.status}`,
        event_at: row.event_at === null ? "is.null" : `eq.${row.event_at}`,
      },
      body: update,
      returning: true,
    });
    if (rows.length > 0) return changed ? "applied" : "unchanged";
    // Changed in between: read it again.
  }
  return "older";
}
