/**
 * Request limits and the daily spend cap for reading receipts.
 *
 * With SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY set, the counters live in the database (supabase/schema.sql)
 * and every server instance shares them: each decision is one database function that checks and counts under
 * a lock. Without the database, or when it fails, this instance counts in its own memory.
 * Only salted hashes of device ids, IP networks and wallets are kept or sent, never the values themselves.
 */

import { createHmac } from "node:crypto";
import { DEVICE_HEADER } from "./api";
import type { UiError } from "./contract";
import { env, numberEnv } from "./env";
import { DAY, HOUR, HttpError, MINUTE, fetchJson } from "./http";

/**
 * Kinds counted in the database when there is one. The sample flow has kinds of its own, so that using it up
 * never blocks the searches and proofs of people's own receipts, and the other way round. "upload" counts the
 * upload links handed out, so nobody can fill the bucket.
 */
export type LimitKind = "read" | "match" | "sample_match" | "attest" | "sample_attest" | "upload";
/**
 * Kinds counted in this instance's memory only: cheap, frequent requests such as views of the proof page, calls to
 * the receipt upload, proof requests before anything is looked up for them, sign-ins, the signed-in account's own
 * requests and the Telegram bot's commands (per chat, passed as the device).
 */
export type LocalLimitKind = "proof" | "upload_call" | "attest_try" | "challenge" | "sign_in" | "account" | "bot";

export interface ClientKey {
  /** Random id the app makes once per install (DEVICE_HEADER), or null. */
  device: string | null;
  /** Caller IP from the platform headers, or null. */
  ip: string | null;
  /** Wallet, for match and attest limits. */
  wallet?: string;
}

export type LimitResult = { ok: true } | { ok: false; error: UiError };

/**
 * At most `max` requests of one kind from one device, IP network or wallet, or from everyone together
 * ("total"), within a rolling window in milliseconds or since 00:00 UTC.
 */
interface LimitRule {
  scope: "device" | "network" | "wallet" | "total";
  max: number;
  window: number | "utc_day";
  error: UiError;
}

const limitError = (message: string): UiError => ({ kind: "limit", message, retryable: false });

/** The limits of each kind of request, checked in this order; the first one reached is reported. */
function limitRules(kind: LimitKind | LocalLimitKind): LimitRule[] {
  switch (kind) {
    case "read":
      return [
        {
          scope: "device",
          max: 30,
          window: DAY,
          error: limitError("This phone has read 30 receipts in the last 24 hours. Enter the fields by hand, or try again later."),
        },
        {
          scope: "network",
          max: 60,
          window: HOUR,
          error: limitError("Too many receipts from your network in the last hour. Enter the fields by hand, or try again later."),
        },
      ];
    case "match":
      // Every search reads paid market and chain data, and the searched wallet need not be the caller's: the
      // daily total bounds what anyone can spend, whatever devices, networks and wallets they use.
      return [
        {
          scope: "total",
          max: numberEnv("MATCH_DAILY_LIMIT", 800),
          window: "utc_day",
          error: limitError("Today's limit of payment searches is reached. Try again after 00:00 UTC, or try the sample receipt."),
        },
        {
          scope: "device",
          max: 60,
          window: HOUR,
          error: limitError("Too many payment searches from this phone in the last hour. Try again later."),
        },
        {
          scope: "wallet",
          max: 30,
          window: HOUR,
          error: limitError("Too many payment searches for this wallet in the last hour. Try again later."),
        },
        {
          scope: "network",
          max: 120,
          window: HOUR,
          error: limitError("Too many payment searches from your network in the last hour. Try again later."),
        },
      ];
    case "sample_match":
      // The sample always searches the same past window, which the cache answers after the first time.
      return [
        {
          scope: "device",
          max: 30,
          window: HOUR,
          error: limitError("Too many sample searches from this phone in the last hour. Try again later."),
        },
        {
          scope: "network",
          max: 60,
          window: HOUR,
          error: limitError("Too many sample searches from your network in the last hour. Try again later."),
        },
      ];
    case "attest":
      return [
        {
          scope: "total",
          max: numberEnv("ATTEST_DAILY_LIMIT", 300),
          window: "utc_day",
          error: limitError("Today's limit of proofs is reached. Try again after 00:00 UTC."),
        },
        {
          scope: "device",
          max: 20,
          window: DAY,
          error: limitError("This phone has written 20 proofs in the last 24 hours. Try again later."),
        },
        {
          scope: "wallet",
          max: 20,
          window: DAY,
          error: limitError("This wallet has written 20 proofs in the last 24 hours. Try again later."),
        },
        {
          scope: "network",
          max: 40,
          window: DAY,
          error: limitError("Too many proofs from your network in the last 24 hours. Try again later."),
        },
      ];
    case "sample_attest":
      // Any new key pair can sign a sample proof, and the sponsor pays for each one: a small daily total of its
      // own, kept apart from the proofs of people's own receipts.
      return [
        {
          scope: "total",
          max: numberEnv("SAMPLE_ATTEST_DAILY_LIMIT", 150),
          window: "utc_day",
          error: limitError("Today's limit of sample proofs is reached. Try again after 00:00 UTC."),
        },
        {
          scope: "device",
          max: 5,
          window: DAY,
          error: limitError("This phone has written 5 sample proofs in the last 24 hours. Try again later."),
        },
        {
          scope: "wallet",
          max: 5,
          window: DAY,
          error: limitError("This wallet has written 5 sample proofs in the last 24 hours. Try again later."),
        },
        {
          scope: "network",
          max: 10,
          window: DAY,
          error: limitError("Too many sample proofs from your network in the last 24 hours. Try again later."),
        },
      ];
    case "proof":
      return [
        {
          scope: "network",
          max: 120,
          window: HOUR,
          error: limitError("Too many proof checks from your network in the last hour. Try again later."),
        },
      ];
    case "upload":
      // Each upload link lets the phone store up to 25 MiB for a few hours: counted for everyone, so the bucket
      // cannot be filled whatever devices, networks and wallets are used. A receipt needs one link, two after a bad
      // upload.
      return [
        {
          scope: "total",
          max: 3000,
          window: "utc_day",
          error: limitError("Today's limit of receipt uploads is reached. Try again after 00:00 UTC."),
        },
        {
          scope: "device",
          max: 60,
          window: HOUR,
          error: limitError("Too many receipt uploads from this phone in the last hour. Try again later."),
        },
        {
          scope: "wallet",
          max: 60,
          window: HOUR,
          error: limitError("Too many receipt uploads for this wallet in the last hour. Try again later."),
        },
        {
          scope: "network",
          max: 120,
          window: HOUR,
          error: limitError("Too many receipt uploads from your network in the last hour. Try again later."),
        },
      ];
    case "upload_call":
      // A receipt takes two or three calls (ask, upload, confirm); this only keeps the calls themselves cheap.
      return [
        {
          scope: "device",
          max: 60,
          window: HOUR,
          error: limitError("Too many receipt uploads from this phone in the last hour. Try again later."),
        },
        {
          scope: "network",
          max: 120,
          window: HOUR,
          error: limitError("Too many receipt uploads from your network in the last hour. Try again later."),
        },
      ];
    case "attest_try":
      // In front of everything a proof request looks up or logs: a replayed text costs nothing past this.
      return [
        {
          scope: "device",
          max: 30,
          window: MINUTE,
          error: limitError("Too many proof requests from this phone in the last minute. Try again in a minute."),
        },
        {
          scope: "wallet",
          max: 30,
          window: MINUTE,
          error: limitError("Too many proof requests for this wallet in the last minute. Try again in a minute."),
        },
        {
          scope: "network",
          max: 30,
          window: MINUTE,
          error: limitError("Too many proof requests from your network in the last minute. Try again in a minute."),
        },
      ];
    case "challenge":
      return [
        {
          scope: "device",
          max: 60,
          window: HOUR,
          error: limitError("Too many sign-in attempts from this phone in the last hour. Try again later."),
        },
        {
          scope: "network",
          max: 120,
          window: HOUR,
          error: limitError("Too many sign-in attempts from your network in the last hour. Try again later."),
        },
      ];
    case "sign_in":
      return [
        {
          scope: "device",
          max: 30,
          window: HOUR,
          error: limitError("Too many sign-ins from this phone in the last hour. Try again later."),
        },
        {
          scope: "wallet",
          max: 30,
          window: HOUR,
          error: limitError("Too many sign-ins with this wallet in the last hour. Try again later."),
        },
        {
          scope: "network",
          max: 60,
          window: HOUR,
          error: limitError("Too many sign-ins from your network in the last hour. Try again later."),
        },
      ];
    case "account":
      // A new wallet or device id is free to make: the network bounds what one place can write (Telegram link
      // codes, log rows) whatever wallets and devices it uses.
      return [
        {
          scope: "wallet",
          max: 300,
          window: HOUR,
          error: limitError("Too many requests for this wallet in the last hour. Try again later."),
        },
        {
          scope: "device",
          max: 300,
          window: HOUR,
          error: limitError("Too many requests from this phone in the last hour. Try again later."),
        },
        {
          scope: "network",
          max: 600,
          window: HOUR,
          error: limitError("Too many requests from your network in the last hour. Try again later."),
        },
      ];
    case "bot":
      return [
        {
          scope: "device",
          max: 60,
          window: HOUR,
          error: limitError("Too many commands in the last hour. Try again later."),
        },
      ];
  }
}

/**
 * Proofs the sponsor may pay for in one UTC day: sample proofs and proofs of people's own receipts each have their
 * own number, so neither can use up the other's. Checked against the sponsor's own transactions on chain, which
 * every server instance sees, so it holds even without the database.
 */
export function proofsPerDay(sample: boolean): number {
  return sample ? numberEnv("SAMPLE_ATTEST_DAILY_LIMIT", 150) : numberEnv("ATTEST_DAILY_LIMIT", 300);
}

/** Dollars per UTC day for reading receipts (AI_BUDGET_DAILY_USD, default 3). */
function dailyBudgetUsd(): number {
  return numberEnv("AI_BUDGET_DAILY_USD", 3);
}

/**
 * CoinGecko calls one server instance may make per UTC day before it stops starting searches of people's own
 * receipts (COINGECKO_DAILY_CALLS, default 5000). A search of a busy wallet can take dozens of calls, so the
 * number of searches alone does not bound what the plan's credits are spent on.
 */
function dailyCoinGeckoCalls(): number {
  return numberEnv("COINGECKO_DAILY_CALLS", 5000);
}

/* ---------- Who is asking, as salted hashes ---------- */

const DEVELOPMENT_SALT = "costsnap development salt, used only when SOLANA_SPONSOR_SECRET is not set";

/** A salted hash of an identifier. The salt is derived from the sponsor secret, so the hashes stay private. */
export function hashSubject(scope: string, value: string): string {
  const salt = createHmac("sha256", env("SOLANA_SPONSOR_SECRET") ?? DEVELOPMENT_SALT)
    .update("costsnap limit subjects v1")
    .digest();
  return createHmac("sha256", salt).update(`${scope}\n${value}`).digest("hex").slice(0, 32);
}

/**
 * The network an address belongs to: an IPv4 address itself, and for IPv6 its /64 prefix, since one home line
 * or server holds a whole /64 and could otherwise take a fresh address for every request.
 */
export function networkOf(ip: string): string {
  let bare = ip.trim().toLowerCase();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(bare);
  if (bracketed) bare = bracketed[1]!;
  const v4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(bare);
  if (v4WithPort) bare = v4WithPort[1]!;
  bare = bare.replace(/%.*$/, "");
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(bare);
  if (mapped) return mapped[1]!;
  if (!bare.includes(":")) return bare;
  const [head = "", tail = ""] = bare.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = bare.includes("::")
    ? [...front, ...Array<string>(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back]
    : front;
  const prefix = groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, "") || "0")
    .join(":");
  return `${prefix}::/64`;
}

interface Subjects {
  device: string;
  network: string | null;
  wallet: string | null;
}

/** Without a device id, the network stands in for the device, so leaving the header out gains nothing. */
function subjectsOf(key: ClientKey): Subjects {
  const network = key.ip ? networkOf(key.ip) : null;
  return {
    device: hashSubject("device", key.device ? `id:${key.device}` : network ? `net:${network}` : "anonymous"),
    network: network ? hashSubject("network", network) : null,
    wallet: key.wallet ? hashSubject("wallet", key.wallet) : null,
  };
}

/**
 * Who is asking, as the activity log keeps it: the same salted hashes the limits use for the device id and the
 * network. Without a device id the device is null: unlike the limits, the log never lets the network stand in for a
 * device, so two requests never look like one phone's when only their network matched.
 */
export function clientHashes(key: ClientKey): { device: string | null; network: string | null } {
  const network = key.ip ? networkOf(key.ip) : null;
  return {
    device: key.device ? hashSubject("device", `id:${key.device}`) : null,
    network: network ? hashSubject("network", network) : null,
  };
}

/** The client key from request headers: the app's device id and the caller's IP. */
export function clientKey(headers: Headers, wallet?: string): ClientKey {
  const device = headers.get(DEVICE_HEADER)?.trim().slice(0, 64) || null;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip")?.trim() || null;
  return { device, ip: forwarded ? forwarded.slice(0, 64) : null, wallet };
}

/* ---------- Counting in memory ---------- */

const utcDayStart = (now: number) => now - (now % DAY);

class MemoryCounters {
  private readonly hits = new Map<string, number[]>();
  private spend = { day: -1, usd: 0 };
  private calls = { day: -1, count: 0 };

  /** Index of the first rule the request would break, or -1 after counting it. */
  take(kind: LimitKind | LocalLimitKind, subjects: Subjects, rules: LimitRule[], now: number): number {
    for (const [i, rule] of rules.entries()) {
      const key = this.key(kind, rule.scope, subjects);
      if (key === null) continue;
      const since = rule.window === "utc_day" ? utcDayStart(now) : now - rule.window;
      const count = (this.hits.get(key) ?? []).filter((t) => (rule.window === "utc_day" ? t >= since : t > since)).length;
      if (count >= rule.max) return i;
    }
    this.add(kind, subjects, now);
    return -1;
  }

  /** Counts a request without checking it (the database already did). */
  add(kind: LimitKind | LocalLimitKind, subjects: Subjects, now: number): void {
    for (const scope of ["device", "network", "wallet", "total"] as const) {
      const key = this.key(kind, scope, subjects);
      if (key === null) continue;
      const recent = (this.hits.get(key) ?? []).filter((t) => t > now - DAY);
      recent.push(now);
      this.hits.set(key, recent);
    }
    // Forget idle clients now and then, so the map does not grow without end.
    if (this.hits.size > 20_000) {
      for (const [key, times] of this.hits) if (!times.some((t) => t > now - DAY)) this.hits.delete(key);
    }
  }

  /** Takes back the latest count of a request, for every scope it was counted in. */
  remove(kind: LimitKind | LocalLimitKind, subjects: Subjects, now: number): void {
    for (const scope of ["device", "network", "wallet", "total"] as const) {
      const key = this.key(kind, scope, subjects);
      const times = key === null ? undefined : this.hits.get(key);
      if (!times) continue;
      let i = times.length - 1;
      while (i >= 0 && times[i]! > now) i--;
      if (i >= 0) times.splice(i, 1);
    }
  }

  spentToday(now: number): number {
    return this.spend.day === utcDayStart(now) ? this.spend.usd : 0;
  }

  addSpend(usd: number, now: number): void {
    const day = utcDayStart(now);
    this.spend = { day, usd: (this.spend.day === day ? this.spend.usd : 0) + usd };
  }

  callsToday(now: number): number {
    return this.calls.day === utcDayStart(now) ? this.calls.count : 0;
  }

  addCall(now: number): void {
    const day = utcDayStart(now);
    this.calls = { day, count: (this.calls.day === day ? this.calls.count : 0) + 1 };
  }

  private key(kind: LimitKind | LocalLimitKind, scope: LimitRule["scope"], subjects: Subjects): string | null {
    if (scope === "total") return `${kind}|total`;
    const subject = subjects[scope];
    return subject ? `${kind}|${scope}|${subject}` : null;
  }
}

const memory = new MemoryCounters();

/* ---------- Counting in the database ---------- */

class SharedCounters {
  constructor(
    private readonly url: string,
    private readonly key: string,
  ) {}

  private rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const headers: Record<string, string> = { apikey: this.key };
    // A legacy service_role key is a JWT and also goes in Authorization; a new secret key goes in apikey only.
    if (this.key.startsWith("eyJ")) headers.authorization = `Bearer ${this.key}`;
    return fetchJson<T>((input, init) => fetch(input, init), `${this.url.replace(/\/+$/, "")}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers,
      body: args,
      timeoutMs: 2_500,
      retries: 0,
    });
  }

  async take(kind: LimitKind, subjects: Subjects, rules: LimitRule[]): Promise<number> {
    const answer = await this.rpc<{ allowed?: unknown; rule?: unknown }>("costsnap_take_limit", {
      p_kind: kind,
      p_device: subjects.device,
      p_network: subjects.network,
      p_wallet: subjects.wallet,
      p_rules: rules.map((r) => ({
        scope: r.scope,
        max: r.max,
        ...(r.window === "utc_day" ? { utc_day: true } : { window_s: Math.round(r.window / 1000) }),
      })),
    });
    if (answer?.allowed === true) return -1;
    if (answer?.allowed === false && typeof answer.rule === "number" && rules[answer.rule]) return answer.rule;
    throw new Error("unexpected answer");
  }

  async spentToday(): Promise<number> {
    return checkedNumber(await this.rpc<unknown>("costsnap_spend_today", {}));
  }

  async recordSpend(usd: number): Promise<void> {
    // The column keeps millionths of a dollar: round up, so the budget never undercounts.
    const p_usd = Math.ceil(usd * 1e6 - 1e-6) / 1e6;
    checkedNumber(await this.rpc<unknown>("costsnap_record_spend", { p_usd }));
  }
}

function checkedNumber(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new Error("unexpected answer");
  return n;
}

function sharedCounters(): SharedCounters | null {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  return url && key ? new SharedCounters(url, key) : null;
}

function warnFallback(what: string, err: unknown): void {
  // Only what failed: never an identifier, a key or a request.
  const reason = err instanceof HttpError ? err.message : err instanceof Error ? err.name : "error";
  console.warn(`Limits: ${what} fell back to memory (${reason})`);
}

/* ---------- The API ---------- */

function result(rules: LimitRule[], broken: number): LimitResult {
  const rule = rules[broken];
  return rule ? { ok: false, error: rule.error } : { ok: true };
}

/**
 * Counts one request of `kind` for the client when it is within the limits. A refused request counts nowhere.
 * `now` drives the memory counters; the database uses its own clock.
 */
export async function takeLimit(kind: LimitKind, key: ClientKey, now: number = Date.now()): Promise<LimitResult> {
  const rules = limitRules(kind);
  const subjects = subjectsOf(key);
  const shared = sharedCounters();
  if (shared) {
    try {
      const broken = await shared.take(kind, subjects, rules);
      // Memory keeps counting too, so a later fallback starts from this instance's recent requests.
      if (broken < 0) memory.add(kind, subjects, now);
      return result(rules, broken);
    } catch (err) {
      warnFallback("limit check", err);
    }
  }
  return result(rules, memory.take(kind, subjects, rules, now));
}

/**
 * Gives back one request that takeLimit counted but that ended without spending anything (a proof already on chain,
 * or one Solana refused before it was sent). In this instance's memory only: a count in the database stays.
 */
export function refundLimit(kind: LimitKind, key: ClientKey, now: number = Date.now()): void {
  memory.remove(kind, subjectsOf(key), now);
}

/** Counts one request of a local kind in this instance's memory when it is within the limits. */
export function takeLocalLimit(kind: LocalLimitKind, key: ClientKey, now: number = Date.now()): LimitResult {
  const rules = limitRules(kind);
  return result(rules, memory.take(kind, subjectsOf(key), rules, now));
}

/** Whether the daily reading budget still has room (spent today, UTC, is below AI_BUDGET_DAILY_USD). */
export async function spendAvailable(now: number = Date.now()): Promise<boolean> {
  const budget = dailyBudgetUsd();
  const shared = sharedCounters();
  if (shared) {
    try {
      return (await shared.spentToday()) < budget;
    } catch (err) {
      warnFallback("budget check", err);
    }
  }
  return memory.spentToday(now) < budget;
}

/** Counts one CoinGecko call made by this instance, sample searches included. */
export function countCoinGeckoCall(now: number = Date.now()): void {
  memory.addCall(now);
}

/**
 * Whether this instance may start another search of a person's own receipt today: its CoinGecko calls so far are
 * below COINGECKO_DAILY_CALLS. Counted in this instance's memory only; the sample is never refused by it.
 */
export function coinGeckoCallsAvailable(now: number = Date.now()): boolean {
  return memory.callsToday(now) < dailyCoinGeckoCalls();
}

/** Records dollars spent on reading a receipt. */
export async function recordSpend(usd: number, now: number = Date.now()): Promise<void> {
  if (!Number.isFinite(usd) || usd <= 0) return;
  memory.addSpend(usd, now);
  const shared = sharedCounters();
  if (!shared) return;
  try {
    await shared.recordSpend(usd);
  } catch (err) {
    warnFallback("spend record", err);
  }
}
