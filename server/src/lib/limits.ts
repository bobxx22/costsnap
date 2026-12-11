/**
 * Request limits and the daily spend cap. Placeholder with the final signatures; the full version keeps
 * shared counters in Supabase with an in-memory fallback.
 */

import type { UiError } from "./contract";

export type LimitKind = "read" | "match" | "attest";

export interface ClientKey {
  /** Random id the app makes once per install (DEVICE_HEADER), or null. */
  device: string | null;
  /** Caller IP from the platform headers, or null. */
  ip: string | null;
  /** Wallet, for attest limits. */
  wallet?: string;
}

export type LimitResult = { ok: true } | { ok: false; error: UiError };

const LIMIT_ERROR: UiError = { kind: "limit", message: "Daily limit reached. Try again tomorrow.", retryable: false };

const memory = new Map<string, number[]>();

/** Counts one request of `kind` for the client when it is within the limits. */
export async function takeLimit(kind: LimitKind, key: ClientKey, now: number = Date.now()): Promise<LimitResult> {
  const id = `${kind}:${key.device ?? key.ip ?? "anon"}`;
  const day = 24 * 3600_000;
  const recent = (memory.get(id) ?? []).filter((t) => t > now - day);
  const max = kind === "read" ? 30 : kind === "attest" ? 20 : 200;
  if (recent.length >= max) return { ok: false, error: LIMIT_ERROR };
  recent.push(now);
  memory.set(id, recent);
  return { ok: true };
}

/** Whether the AI reading budget for today still has room. */
export async function spendAvailable(now: number = Date.now()): Promise<boolean> {
  void now;
  return true;
}

/** Records dollars spent on reading a receipt. */
export async function recordSpend(usd: number, now: number = Date.now()): Promise<void> {
  void usd;
  void now;
}

/** The client key from request headers: the app's device id and the caller's IP. */
export function clientKey(headers: Headers, wallet?: string): ClientKey {
  const device = headers.get("x-costsnap-device")?.trim().slice(0, 64) || null;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip")?.trim() || null;
  return { device, ip: forwarded, wallet };
}
