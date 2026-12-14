import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientKey, LimitKind, LimitResult, LocalLimitKind } from "./limits";

// Device ids, addresses and wallets below are made up for the tests.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.parse("2026-12-12T08:00:00Z");
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

/** A fresh copy of the module, so each test starts with empty memory counters. */
async function limits() {
  vi.resetModules();
  return import("./limits");
}

beforeEach(() => {
  for (const name of [
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "ATTEST_DAILY_LIMIT",
    "SAMPLE_ATTEST_DAILY_LIMIT",
    "MATCH_DAILY_LIMIT",
    "AI_BUDGET_DAILY_USD",
    "SOLANA_SPONSOR_SECRET",
  ]) {
    vi.stubEnv(name, "");
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function takeMany(
  take: (kind: LimitKind, key: ClientKey, now?: number) => Promise<{ ok: boolean }>,
  kind: LimitKind,
  count: number,
  key: (i: number) => ClientKey,
  now: (i: number) => number,
) {
  for (let i = 0; i < count; i++) {
    const result = await take(kind, key(i), now(i));
    if (!result.ok) throw new Error(`request ${i + 1} was refused`);
  }
}

describe("read limits", () => {
  it("allows 30 reads per device in 24 hours", async () => {
    const { takeLimit } = await limits();
    const key = { device: "device-a", ip: "203.0.113.7" };
    await takeMany(takeLimit, "read", 30, () => key, (i) => T0 + i * 60_000);

    const refused = await takeLimit("read", key, T0 + 2 * HOUR);
    expect(refused).toMatchObject({ ok: false, error: { kind: "limit", retryable: false } });
    if (!refused.ok) expect(refused.error.message).toMatch(/30 receipts in the last 24 hours/);

    expect((await takeLimit("read", { device: "device-b", ip: "203.0.113.7" }, T0 + 2 * HOUR)).ok).toBe(true);
    // The first read leaves the window 24 hours after it was made.
    expect((await takeLimit("read", key, T0 + DAY + 1)).ok).toBe(true);
  });

  it("allows 60 reads per IPv4 address per hour, whatever the device", async () => {
    const { takeLimit } = await limits();
    await takeMany(takeLimit, "read", 60, (i) => ({ device: `device-${i}`, ip: "198.51.100.20" }), (i) => T0 + i * 1000);

    const refused = await takeLimit("read", { device: "device-new", ip: "198.51.100.20" }, T0 + 30 * 60_000);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toMatch(/your network/);

    expect((await takeLimit("read", { device: "device-new", ip: "198.51.100.21" }, T0 + 30 * 60_000)).ok).toBe(true);
    expect((await takeLimit("read", { device: "device-new", ip: "198.51.100.20" }, T0 + HOUR + 1000)).ok).toBe(true);
  });

  it("counts a whole IPv6 /64 as one network", async () => {
    const { takeLimit } = await limits();
    const sameNetwork = ["2001:db8:1:2::1", "2001:db8:1:2:ffff::9", "2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd", "[2001:db8:1:2::7]:443"];
    await takeMany(takeLimit, "read", 60, (i) => ({ device: `device-${i}`, ip: sameNetwork[i % sameNetwork.length]! }), (i) => T0 + i);

    expect((await takeLimit("read", { device: "device-x", ip: "2001:db8:1:2:1234::1" }, T0 + 100)).ok).toBe(false);
    expect((await takeLimit("read", { device: "device-x", ip: "2001:db8:1:3::1" }, T0 + 100)).ok).toBe(true);
  });

  it("lets the network stand in for a missing device id", async () => {
    const { takeLimit } = await limits();
    await takeMany(takeLimit, "read", 30, () => ({ device: null, ip: "192.0.2.5" }), (i) => T0 + i);
    expect((await takeLimit("read", { device: null, ip: "192.0.2.5" }, T0 + 100)).ok).toBe(false);
    expect((await takeLimit("read", { device: "device-a", ip: "192.0.2.5" }, T0 + 100)).ok).toBe(true);
  });
});

describe("match and attest limits", () => {
  it("allows 60 searches per device per hour", async () => {
    const { takeLimit } = await limits();
    const key = { device: "device-a", ip: "203.0.113.7" };
    await takeMany(takeLimit, "match", 60, () => key, (i) => T0 + i * 1000);
    expect((await takeLimit("match", key, T0 + 300_000)).ok).toBe(false);
    expect((await takeLimit("match", { device: "device-b", ip: "203.0.113.7" }, T0 + 300_000)).ok).toBe(true);
    expect((await takeLimit("match", key, T0 + HOUR + 1)).ok).toBe(true);
  });

  it("allows 30 searches of one wallet per hour, whatever the device and network", async () => {
    const { takeLimit } = await limits();
    await takeMany(takeLimit, "match", 30, (i) => ({ device: `device-${i}`, ip: `198.51.100.${i}`, wallet: WALLET }), (i) => T0 + i);
    const refused = await takeLimit("match", { device: "device-z", ip: "192.0.2.1", wallet: WALLET }, T0 + 100);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toMatch(/this wallet/);
    expect((await takeLimit("match", { device: "device-z", ip: "192.0.2.1", wallet: "another-wallet" }, T0 + 100)).ok).toBe(true);
  });

  it("stops all searches at MATCH_DAILY_LIMIT until 00:00 UTC, but not the sample", async () => {
    vi.stubEnv("MATCH_DAILY_LIMIT", "5");
    const { takeLimit } = await limits();
    const key = (i: number) => ({ device: `device-${i}`, ip: `198.51.100.${i}`, wallet: `wallet-${i}` });
    await takeMany(takeLimit, "match", 5, key, (i) => T0 + i);

    const refused = await takeLimit("match", key(99), T0 + HOUR);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toMatch(/00:00 UTC/);
    expect((await takeLimit("sample_match", key(99), T0 + HOUR)).ok).toBe(true);
    expect((await takeLimit("match", key(99), Date.parse("2026-12-13T00:00:00Z"))).ok).toBe(true);
  });

  it("keeps sample proofs to a small quota of their own", async () => {
    const { takeLimit } = await limits();
    await takeMany(takeLimit, "sample_attest", 5, () => ({ device: "device-a", ip: "203.0.113.7", wallet: WALLET }), (i) => T0 + i);
    // Five per phone and per wallet; a sixth from either is refused.
    const byDevice = await takeLimit("sample_attest", { device: "device-a", ip: "203.0.113.8", wallet: "wallet-new" }, T0 + 100);
    expect(byDevice.ok).toBe(false);
    if (!byDevice.ok) expect(byDevice.error.message).toMatch(/5 sample proofs/);
    // The phone can still write proofs of its own receipts.
    expect((await takeLimit("attest", { device: "device-a", ip: "203.0.113.7", wallet: WALLET }, T0 + 100)).ok).toBe(true);
  });

  it("stops sample proofs at SAMPLE_ATTEST_DAILY_LIMIT without touching the others", async () => {
    vi.stubEnv("SAMPLE_ATTEST_DAILY_LIMIT", "3");
    const { takeLimit } = await limits();
    const key = (i: number) => ({ device: `device-${i}`, ip: `198.51.100.${i}`, wallet: `wallet-${i}` });
    await takeMany(takeLimit, "sample_attest", 3, key, (i) => T0 + i);
    const refused = await takeLimit("sample_attest", key(99), T0 + 100);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toMatch(/sample proofs is reached/);
    expect((await takeLimit("attest", key(99), T0 + 100)).ok).toBe(true);
  });

  it("gives the sponsor a daily number of proofs for samples and one for people's own receipts", async () => {
    vi.stubEnv("ATTEST_DAILY_LIMIT", "40");
    vi.stubEnv("SAMPLE_ATTEST_DAILY_LIMIT", "2");
    const { proofsPerDay } = await limits();
    expect(proofsPerDay(false)).toBe(40);
    expect(proofsPerDay(true)).toBe(2);
  });

  it("gives back a counted request that ended without cost", async () => {
    const { takeLimit, refundLimit } = await limits();
    const key = { device: "device-r", ip: "203.0.113.9", wallet: "wallet-r" };
    await takeMany(takeLimit, "sample_attest", 5, () => key, (i) => T0 + i);
    expect((await takeLimit("sample_attest", key, T0 + 10)).ok).toBe(false);
    refundLimit("sample_attest", key, T0 + 11);
    expect((await takeLimit("sample_attest", key, T0 + 12)).ok).toBe(true);
    expect((await takeLimit("sample_attest", key, T0 + 13)).ok).toBe(false);
  });

  it("allows 20 proofs per device and 20 per wallet a day", async () => {
    const { takeLimit } = await limits();
    await takeMany(takeLimit, "attest", 20, (i) => ({ device: "device-a", ip: "203.0.113.7", wallet: `wallet-${i}` }), (i) => T0 + i);
    const byDevice = await takeLimit("attest", { device: "device-a", ip: "203.0.113.7", wallet: "wallet-new" }, T0 + 100);
    expect(byDevice.ok).toBe(false);
    if (!byDevice.ok) expect(byDevice.error.message).toMatch(/This phone/);

    await takeMany(takeLimit, "attest", 20, (i) => ({ device: `device-${i}`, ip: `198.51.100.${i}`, wallet: WALLET }), (i) => T0 + i);
    const byWallet = await takeLimit("attest", { device: "device-z", ip: "192.0.2.1", wallet: WALLET }, T0 + 100);
    expect(byWallet.ok).toBe(false);
    if (!byWallet.ok) expect(byWallet.error.message).toMatch(/This wallet/);
  });

  it("stops all proofs at ATTEST_DAILY_LIMIT until 00:00 UTC", async () => {
    vi.stubEnv("ATTEST_DAILY_LIMIT", "5");
    const { takeLimit } = await limits();
    const key = (i: number) => ({ device: `device-${i}`, ip: `198.51.100.${i}`, wallet: `wallet-${i}` });
    await takeMany(takeLimit, "attest", 5, key, (i) => T0 + i);

    const refused = await takeLimit("attest", key(99), T0 + HOUR);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toMatch(/00:00 UTC/);

    const midnight = Date.parse("2026-12-13T00:00:00Z");
    expect((await takeLimit("attest", key(99), midnight - 1)).ok).toBe(false);
    expect((await takeLimit("attest", key(99), midnight)).ok).toBe(true);
  });
});

describe("proof page views", () => {
  it("allows 120 new lookups per network per hour, counted in memory only", async () => {
    vi.stubEnv("SUPABASE_URL", "https://example-project.supabase.co/");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_made_up_for_tests");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { takeLocalLimit } = await limits();
    for (let i = 0; i < 120; i++) expect(takeLocalLimit("proof", { device: null, ip: "203.0.113.7" }, T0 + i).ok).toBe(true);
    const refused = takeLocalLimit("proof", { device: null, ip: "203.0.113.7" }, T0 + 500);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toMatch(/proof checks/);
    expect(takeLocalLimit("proof", { device: null, ip: "203.0.113.8" }, T0 + 500).ok).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("upload calls, proof requests, sign-ins and account requests", () => {
  const take = (
    takeLocalLimit: (kind: LocalLimitKind, key: ClientKey, now?: number) => { ok: boolean },
    kind: LocalLimitKind,
    key: (i: number) => ClientKey,
    count: number,
    at: (i: number) => number = (i) => T0 + i,
  ) => {
    for (let i = 0; i < count; i++) expect(takeLocalLimit(kind, key(i), at(i)).ok).toBe(true);
    return takeLocalLimit(kind, key(count), at(count)) as LimitResult;
  };

  it("are counted in memory only, per phone, wallet and network", async () => {
    vi.stubEnv("SUPABASE_URL", "https://example-project.supabase.co/");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_made_up_for_tests");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { takeLocalLimit } = await limits();
    expect(take(takeLocalLimit, "upload_call", () => ({ device: "device-u", ip: null }), 60).ok).toBe(false);
    expect(takeLocalLimit("upload_call", { device: "device-u", ip: null }, T0 + HOUR + 100).ok).toBe(true);
    const signIn = take(takeLocalLimit, "sign_in", () => ({ device: null, ip: null, wallet: WALLET }), 30);
    expect(signIn.ok).toBe(false);
    if (!signIn.ok) expect(signIn.error.message).toMatch(/sign-ins/);
    const account = take(takeLocalLimit, "account", () => ({ device: "device-z", ip: null, wallet: WALLET }), 300);
    expect(account.ok).toBe(false);
    if (!account.ok) expect(account.error.message).toMatch(/this wallet/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allow 600 account requests an hour from one network, whatever the wallets and phones (S4)", async () => {
    const { takeLocalLimit } = await limits();
    const key = (i: number) => ({ device: `device-${i}`, ip: "203.0.113.50", wallet: `wallet-${i}` });
    const refused = take(takeLocalLimit, "account", key, 600);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toMatch(/your network/);
    expect(takeLocalLimit("account", { device: "device-x", ip: "203.0.113.51", wallet: "wallet-x" }, T0 + 700).ok).toBe(true);
    expect(takeLocalLimit("account", { device: "device-x", ip: "203.0.113.50", wallet: "wallet-x" }, T0 + HOUR + 700).ok).toBe(true);
  });

  it("allow 30 proof requests a minute per phone, wallet and network (S4)", async () => {
    const { takeLocalLimit } = await limits();
    const byDevice = take(takeLocalLimit, "attest_try", (i) => ({ device: "device-a", ip: `198.51.100.${i}`, wallet: `wallet-${i}` }), 30);
    expect(byDevice.ok).toBe(false);
    if (!byDevice.ok) expect(byDevice.error).toMatchObject({ kind: "limit", message: expect.stringMatching(/from this phone in the last minute/) });
    // A minute later the phone may ask again.
    expect(takeLocalLimit("attest_try", { device: "device-a", ip: null }, T0 + 60_000 + 100).ok).toBe(true);

    const byWallet = take(takeLocalLimit, "attest_try", (i) => ({ device: `device-w${i}`, ip: `192.0.2.${i}`, wallet: WALLET }), 30);
    expect(byWallet.ok).toBe(false);
    if (!byWallet.ok) expect(byWallet.error.message).toMatch(/for this wallet in the last minute/);

    const byNetwork = take(takeLocalLimit, "attest_try", (i) => ({ device: `device-n${i}`, ip: "203.0.113.60", wallet: `wallet-n${i}` }), 30);
    expect(byNetwork.ok).toBe(false);
    if (!byNetwork.ok) expect(byNetwork.error.message).toMatch(/from your network in the last minute/);
  });
});

describe("daily reading budget", () => {
  it("closes once the day's spend reaches AI_BUDGET_DAILY_USD and opens the next UTC day", async () => {
    const { recordSpend, spendAvailable } = await limits();
    expect(await spendAvailable(T0)).toBe(true);
    await recordSpend(2.5, T0);
    expect(await spendAvailable(T0)).toBe(true);
    await recordSpend(0.5, T0 + 1000);
    expect(await spendAvailable(T0 + 2000)).toBe(false);
    expect(await spendAvailable(Date.parse("2026-12-13T00:00:00Z"))).toBe(true);
  });

  it("reads the budget from the environment and ignores bad amounts", async () => {
    vi.stubEnv("AI_BUDGET_DAILY_USD", "0.01");
    const { recordSpend, spendAvailable } = await limits();
    await recordSpend(Number.NaN, T0);
    await recordSpend(-5, T0);
    expect(await spendAvailable(T0)).toBe(true);
    await recordSpend(0.01, T0);
    expect(await spendAvailable(T0)).toBe(false);
  });
});

describe("daily CoinGecko calls", () => {
  it("stops new searches once this instance's calls reach COINGECKO_DAILY_CALLS, until the next UTC day", async () => {
    vi.stubEnv("COINGECKO_DAILY_CALLS", "3");
    const { coinGeckoCallsAvailable, countCoinGeckoCall } = await limits();
    expect(coinGeckoCallsAvailable(T0)).toBe(true);
    countCoinGeckoCall(T0);
    countCoinGeckoCall(T0 + 1);
    expect(coinGeckoCallsAvailable(T0 + 2)).toBe(true);
    countCoinGeckoCall(T0 + 3);
    expect(coinGeckoCallsAvailable(T0 + 4)).toBe(false);
    expect(coinGeckoCallsAvailable(Date.parse("2026-12-13T00:00:00Z"))).toBe(true);
  });

  it("allows 5000 calls a day by default", async () => {
    const { coinGeckoCallsAvailable, countCoinGeckoCall } = await limits();
    for (let i = 0; i < 4999; i++) countCoinGeckoCall(T0);
    expect(coinGeckoCallsAvailable(T0)).toBe(true);
    countCoinGeckoCall(T0);
    expect(coinGeckoCallsAvailable(T0)).toBe(false);
  });
});

describe("shared counters in Supabase", () => {
  function supabase(reply: (name: string, args: Record<string, unknown>) => unknown) {
    vi.stubEnv("SUPABASE_URL", "https://example-project.supabase.co/");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_made_up_for_tests");
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "made-up-sponsor-secret");
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const name = url.split("/rpc/")[1]!;
      const args = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const value = reply(name, args);
      if (value instanceof Response) return value;
      return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("sends only salted hashes and the rules, and follows the database's answer", async () => {
    const fetchMock = supabase((name) => (name === "costsnap_take_limit" ? { allowed: true } : 0));
    const { takeLimit } = await limits();
    const key = { device: "raw-device-id-123", ip: "203.0.113.77", wallet: WALLET };
    expect(await takeLimit("attest", key, T0)).toEqual({ ok: true });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://example-project.supabase.co/rest/v1/rpc/costsnap_take_limit");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("apikey")).toBe("sb_secret_made_up_for_tests");
    expect(new Headers(init?.headers).get("authorization")).toBeNull();
    const body = String(init?.body);
    for (const raw of ["raw-device-id-123", "203.0.113.77", WALLET]) expect(body).not.toContain(raw);
    const args = JSON.parse(body) as Record<string, unknown>;
    expect(args).toMatchObject({ p_kind: "attest" });
    for (const name of ["p_device", "p_network", "p_wallet"]) expect(args[name]).toMatch(/^[0-9a-f]{32}$/);
    expect(args.p_rules).toEqual([
      { scope: "total", max: 300, utc_day: true },
      { scope: "device", max: 20, window_s: 86_400 },
      { scope: "wallet", max: 20, window_s: 86_400 },
      { scope: "network", max: 40, window_s: 86_400 },
    ]);
  });

  it("counts upload links in the database: 3000 a day in all, 60 an hour per phone and per wallet, 120 per network", async () => {
    const fetchMock = supabase((name) => (name === "costsnap_take_limit" ? { allowed: true } : 0));
    const { takeLimit } = await limits();
    expect(await takeLimit("upload", { device: "device-a", ip: "203.0.113.7", wallet: WALLET }, T0)).toEqual({ ok: true });
    const args = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)) as Record<string, unknown>;
    expect(args).toMatchObject({ p_kind: "upload" });
    expect(args.p_rules).toEqual([
      { scope: "total", max: 3000, utc_day: true },
      { scope: "device", max: 60, window_s: 3600 },
      { scope: "wallet", max: 60, window_s: 3600 },
      { scope: "network", max: 120, window_s: 3600 },
    ]);
  });

  it("reports the rule the database says was reached", async () => {
    supabase((name) => (name === "costsnap_take_limit" ? { allowed: false, rule: 2 } : 0));
    const { takeLimit } = await limits();
    const result = await takeLimit("attest", { device: "device-a", ip: "203.0.113.7", wallet: WALLET }, T0);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/This wallet/);
  });

  it("checks and records the spend in the database", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    supabase((name, args) => {
      calls.push([name, args]);
      return name === "costsnap_spend_today" ? "2.999" : 3.0002;
    });
    const { recordSpend, spendAvailable } = await limits();
    expect(await spendAvailable(T0)).toBe(true);
    await recordSpend(0.0012345678, T0);
    expect(calls).toEqual([
      ["costsnap_spend_today", {}],
      ["costsnap_record_spend", { p_usd: 0.001235 }],
    ]);
  });

  it("falls back to memory when the database fails, without logging who asked", async () => {
    supabase(() => new Response("upstream trouble", { status: 503 }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { recordSpend, spendAvailable, takeLimit } = await limits();
    const key = { device: "raw-device-id-456", ip: "203.0.113.99" };
    await takeMany(takeLimit, "read", 30, () => key, (i) => T0 + i);
    expect((await takeLimit("read", key, T0 + 100)).ok).toBe(false);

    await recordSpend(3, T0);
    expect(await spendAvailable(T0)).toBe(false);

    expect(warn).toHaveBeenCalled();
    for (const [line] of warn.mock.calls) {
      expect(String(line)).toMatch(/^Limits: .* fell back to memory \(example-project\.supabase\.co: HTTP 503\)$/);
      expect(String(line)).not.toMatch(/raw-device-id|203\.0\.113/);
    }
  });

  it("falls back to memory on a network error or an odd answer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    supabase(() => ({ unexpected: true }));
    const { takeLimit } = await limits();
    expect((await takeLimit("match", { device: "device-a", ip: null }, T0)).ok).toBe(true);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    expect((await takeLimit("match", { device: "device-a", ip: null }, T0 + 1)).ok).toBe(true);
  });

  it("sends a legacy service_role key as a bearer token too", async () => {
    const fetchMock = supabase(() => ({ allowed: true }));
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "eyJmade.up.jwt");
    const { takeLimit } = await limits();
    await takeLimit("read", { device: "device-a", ip: "203.0.113.7" }, T0);
    const headers = new Headers(fetchMock.mock.calls[0]![1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer eyJmade.up.jwt");
  });
});

describe("identifiers", () => {
  it("hashes with a salt derived from the sponsor secret", async () => {
    const { hashSubject } = await limits();
    const dev = hashSubject("device", "device-a");
    expect(dev).toMatch(/^[0-9a-f]{32}$/);
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "made-up-secret-1");
    const one = hashSubject("device", "device-a");
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "made-up-secret-2");
    const two = hashSubject("device", "device-a");
    expect(new Set([dev, one, two]).size).toBe(3);
    expect(hashSubject("wallet", "device-a")).not.toBe(two);
  });

  it("finds the network of an address", async () => {
    const { networkOf } = await limits();
    expect(networkOf("203.0.113.7")).toBe("203.0.113.7");
    expect(networkOf("203.0.113.7:51234")).toBe("203.0.113.7");
    expect(networkOf("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(networkOf("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(networkOf("2001:0DB8:0000:0042:0000:8a2e:0370:7334")).toBe("2001:db8:0:42::/64");
    expect(networkOf("[2001:db8:1:2::1]:8080")).toBe("2001:db8:1:2::/64");
    expect(networkOf("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(networkOf("::1")).toBe("0:0:0:0::/64");
  });

  it("gives the activity log the limits' own hashes, without letting the network stand in for a device", async () => {
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "made-up-secret-1");
    const { clientHashes, hashSubject } = await limits();
    expect(clientHashes({ device: "device-a", ip: "2001:db8:1:2::7" })).toEqual({
      device: hashSubject("device", "id:device-a"),
      network: hashSubject("network", "2001:db8:1:2::/64"),
    });
    expect(clientHashes({ device: null, ip: "203.0.113.7" })).toEqual({ device: null, network: hashSubject("network", "203.0.113.7") });
    expect(clientHashes({ device: null, ip: null })).toEqual({ device: null, network: null });
  });

  it("reads the device id and the caller's address from the headers", async () => {
    const { clientKey } = await limits();
    const headers = new Headers({ "x-costsnap-device": "  device-a  ", "x-forwarded-for": "203.0.113.9, 10.0.0.1" });
    expect(clientKey(headers, WALLET)).toEqual({ device: "device-a", ip: "203.0.113.9", wallet: WALLET });
    expect(clientKey(new Headers({ "x-real-ip": "198.51.100.3" }))).toEqual({ device: null, ip: "198.51.100.3", wallet: undefined });
    expect(clientKey(new Headers())).toEqual({ device: null, ip: null, wallet: undefined });
  });
});
