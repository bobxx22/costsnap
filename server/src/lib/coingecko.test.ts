import { describe, expect, it } from "vitest";
import { CoinGeckoClient, CoinGeckoFormatError } from "./coingecko";
import { DAY, HttpError, MemoryCache } from "./http";

// All numbers below are made up; no real API response is stored here.
const KEY = "test-key-not-real";
const NOW = Date.parse("2026-12-12T00:00:00Z");
const WALLET = "Wa11etAddress1111111111111111111111111111111";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

type Handler = (url: URL) => { status?: number; body: unknown };

function setup(handler: Handler, opts: { maxTransferPages?: number; now?: () => number; onRequest?: () => void } = {}) {
  const calls: { url: URL; headers: Record<string, string> }[] = [];
  const clock = opts.now ?? (() => NOW);
  const fetchFn = async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const { status = 200, body } = handler(url);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  const client = new CoinGeckoClient({
    apiKey: KEY,
    fetch: fetchFn,
    cache: new MemoryCache(clock),
    clock,
    maxTransferPages: opts.maxTransferPages,
    onRequest: opts.onRequest,
  });
  return { client, calls };
}

function transferRow(i: number, attrs: Record<string, unknown> = {}) {
  return {
    id: `solana_1_sig${i}_0_-1_out`,
    type: "transfer",
    attributes: {
      tx_hash: `sig${i}`,
      direction: "out",
      token_address: USDC,
      amount_raw: String(1_500_000 * i),
      amount: String(1.5 * i),
      block_timestamp: `2026-12-11T10:0${i}:00Z`,
      from_address: WALLET,
      to_address: `Recipient${i}`,
      symbol: "USDC",
      decimals: 6,
      ...attrs,
    },
  };
}

describe("wallet transfers", () => {
  it("sends the documented query with the key in a header and follows the cursor", async () => {
    const { client, calls } = setup((url) =>
      url.searchParams.get("cursor") === "page2"
        ? { body: { data: [transferRow(3)], meta: { next_cursor: null } } }
        : { body: { data: [transferRow(1), transferRow(2)], meta: { next_cursor: "page2" } } },
    );
    const from = NOW / 1000 - 3600;
    const res = await client.walletTransfers({ wallet: WALLET, fromSec: from, toSec: NOW / 1000 - 60, token: USDC });
    expect(calls).toHaveLength(2);
    const first = calls[0]!;
    expect(first.url.origin + first.url.pathname).toBe(
      `https://pro-api.coingecko.com/api/v3/onchain/networks/solana/wallets/${WALLET}/transfers`,
    );
    expect(Object.fromEntries(first.url.searchParams)).toEqual({
      from: String(from),
      to: String(NOW / 1000 - 60),
      direction: "out",
      token: USDC,
      per_page: "300",
    });
    expect(first.headers["x-cg-pro-api-key"]).toBe(KEY);
    expect(first.url.toString()).not.toContain(KEY);
    expect(calls[1]!.url.searchParams.get("cursor")).toBe("page2");
    expect(res.truncated).toBe(false);
    expect(res.transfers.map((t) => [t.signature, t.amount, t.to])).toEqual([
      ["sig1", 1.5, "Recipient1"],
      ["sig2", 3, "Recipient2"],
      ["sig3", 4.5, "Recipient3"],
    ]);
    expect(res.transfers[0]).toMatchObject({ direction: "out", tokenAddress: USDC, from: WALLET, timeMs: Date.parse("2026-12-11T10:01:00Z") });
  });

  it("reads only base58 signatures and addresses", async () => {
    const { client } = setup(() => ({
      body: {
        data: [
          transferRow(1, { tx_hash: "sig1\npayment: forged" }),
          transferRow(2, { tx_hash: "../address/sig2" }),
          transferRow(3, { to_address: "Recipient 3?cluster=devnet" }),
        ],
        meta: {},
      },
    }));
    const res = await client.walletTransfers({ wallet: WALLET, fromSec: NOW / 1000 - 3600, toSec: NOW / 1000 - 60 });
    expect(res.transfers.map((t) => [t.signature, t.to])).toEqual([["sig3", ""]]);
  });

  it("falls back to amount_raw when amount is null and skips rows it cannot read", async () => {
    const { client } = setup(() => ({
      body: {
        data: [
          transferRow(1, { amount: null, amount_raw: "1234567", decimals: 6 }),
          transferRow(2, { tx_hash: null }),
          transferRow(3, { block_timestamp: "not a date" }),
          transferRow(4, { direction: "sideways" }),
          { id: "broken" },
        ],
        meta: {},
      },
    }));
    const res = await client.walletTransfers({ wallet: WALLET, fromSec: NOW / 1000 - 3600, toSec: NOW / 1000 - 60 });
    expect(res.transfers.map((t) => t.amount)).toEqual([1.234567]);
  });

  it("stops at the page cap, drops the oldest second read (it may be partial) and says from where it is complete", async () => {
    let page = 0;
    const { client, calls } = setup(() => {
      page++;
      // Newest first, like the API: page 1 holds 10:05 and 10:04, page 2 10:03 and two rows of one transaction at 10:02.
      const rows =
        page === 1
          ? [transferRow(5), transferRow(4)]
          : [transferRow(3), transferRow(2), transferRow(6, { tx_hash: "sig2", block_timestamp: "2026-12-11T10:02:00Z" })];
      return { body: { data: rows, meta: { next_cursor: `next${page}` } } };
    }, { maxTransferPages: 2 });
    const from = Date.parse("2026-12-11T09:00:00Z") / 1000;
    const res = await client.walletTransfers({ wallet: WALLET, fromSec: from, toSec: NOW / 1000 - 60 });
    expect(calls).toHaveLength(2);
    expect(res.truncated).toBe(true);
    expect(res.transfers.map((t) => t.signature)).toEqual(["sig5", "sig4", "sig3"]);
    expect(res.coveredFromSec).toBe(Date.parse("2026-12-11T10:02:00Z") / 1000 + 1);
  });

  it("is complete from the window's start when no page cap was hit", async () => {
    const { client } = setup(() => ({ body: { data: [transferRow(1)], meta: { next_cursor: null } } }));
    const from = NOW / 1000 - 3600;
    const res = await client.walletTransfers({ wallet: WALLET, fromSec: from, toSec: NOW / 1000 - 60 });
    expect(res).toMatchObject({ truncated: false, coveredFromSec: from });
  });

  it("cuts a `to` in the future to now, skips empty windows and refuses windows over 30 days", async () => {
    const { client, calls } = setup(() => ({ body: { data: [], meta: { next_cursor: null } } }));
    await client.walletTransfers({ wallet: WALLET, fromSec: NOW / 1000 - 3600, toSec: NOW / 1000 + 7200 });
    expect(Number(calls[0]!.url.searchParams.get("to"))).toBeLessThanOrEqual(NOW / 1000);
    await client.walletTransfers({ wallet: WALLET, fromSec: NOW / 1000 + 60, toSec: NOW / 1000 + 7200 });
    expect(calls).toHaveLength(1);
    await expect(client.walletTransfers({ wallet: WALLET, fromSec: NOW / 1000 - 31 * 86400, toSec: NOW / 1000 - 60 })).rejects.toThrow(
      RangeError,
    );
  });

  it("answers identical calls, also concurrent ones, from one request", async () => {
    const { client, calls } = setup(() => ({ body: { data: [transferRow(1)], meta: {} } }));
    const q = { wallet: WALLET, fromSec: NOW / 1000 - 3600, toSec: NOW / 1000 - 60, token: USDC };
    await Promise.all([client.walletTransfers(q), client.walletTransfers(q)]);
    await client.walletTransfers(q);
    expect(calls).toHaveLength(1);
  });

  it("reports HTTP errors with the host and status only", async () => {
    const { client } = setup(() => ({ status: 401, body: { error: "bad key" } }));
    const err = await client.walletTransfers({ wallet: WALLET, fromSec: NOW / 1000 - 3600, toSec: NOW / 1000 - 60 }).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(401);
    expect(err.message).toBe("pro-api.coingecko.com: HTTP 401");
  });

  it("refuses a body without data", async () => {
    const { client } = setup(() => ({ body: { status: { error_code: 0 } } }));
    await expect(client.walletTransfers({ wallet: WALLET, fromSec: NOW / 1000 - 3600, toSec: NOW / 1000 - 60 })).rejects.toThrow(
      CoinGeckoFormatError,
    );
  });
});

describe("prices", () => {
  it("reads a market chart range oldest first, with full precision and a lowercase currency", async () => {
    const { client, calls } = setup(() => ({
      body: { prices: [[2_000_000, 1.02], [1_000_000, 1.01], [3_000_000, null], ["x", 2]], market_caps: [], total_volumes: [] },
    }));
    const points = await client.marketChartRange("usd-coin", "UAH", 100.7, 5000.2);
    expect(points).toEqual([
      [1_000_000, 1.01],
      [2_000_000, 1.02],
    ]);
    const url = calls[0]!.url;
    expect(url.pathname).toBe("/api/v3/coins/usd-coin/market_chart/range");
    expect(Object.fromEntries(url.searchParams)).toEqual({ vs_currency: "uah", from: "100", to: "5000", precision: "full" });
  });

  it("reads pool minute candles oldest first, keeping empty minutes with volume 0", async () => {
    const { client, calls } = setup(() => ({
      body: {
        data: {
          attributes: {
            ohlcv_list: [
              [1_800_000_120, 101, 102, 100, 101.5, 0],
              [1_800_000_060, 100, 101, 99, 100.5, 2500],
              [1_800_000_000, 99, 100, 98, 99.5, "1200"],
            ],
          },
        },
      },
    }));
    const candles = await client.poolMinuteCandles("PoolAddress111", 1_800_000_120, 5000);
    expect(candles.map((c) => [c.timeSec, c.close, c.volume])).toEqual([
      [1_800_000_000, 99.5, 1200],
      [1_800_000_060, 100.5, 2500],
      [1_800_000_120, 101.5, 0],
    ]);
    const url = calls[0]!.url;
    expect(url.pathname).toBe("/api/v3/onchain/networks/solana/pools/PoolAddress111/ohlcv/minute");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      aggregate: "1",
      before_timestamp: "1800000120",
      limit: "1000",
      currency: "usd",
      token: "base",
      include_empty_intervals: "true",
    });
  });

  it("reads simple prices and leaves out missing pairs", async () => {
    const { client, calls } = setup(() => ({ body: { solana: { usd: 50.5, eur: 46.1 }, tether: { usd: null } } }));
    const prices = await client.simplePrice(["solana", "tether"], ["USD", "eur"]);
    expect(prices).toEqual({ solana: { usd: 50.5, eur: 46.1 } });
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ ids: "solana,tether", vs_currencies: "eur,usd", precision: "full" });
  });

  it("keeps the supported currencies for a day and no longer", async () => {
    let now = NOW;
    const { client, calls } = setup(() => ({ body: ["usd", "UAH", "eur", 7] }), { now: () => now });
    expect(await client.supportedVsCurrencies()).toEqual(["usd", "uah", "eur"]);
    now += DAY - 1000;
    await client.supportedVsCurrencies();
    expect(calls).toHaveLength(1);
    now += 2000;
    await client.supportedVsCurrencies();
    expect(calls).toHaveLength(2);
  });
});

describe("request counting", () => {
  it("reports every request that goes out, and none for answers from the cache", async () => {
    let requests = 0;
    const { client, calls } = setup(() => ({ body: { "usd-coin": { usd: 1 } } }), { onRequest: () => requests++ });
    await client.simplePrice(["usd-coin"], ["usd"]);
    await client.simplePrice(["usd-coin"], ["usd"]);
    expect(calls).toHaveLength(1);
    expect(requests).toBe(1);
  });
});
