import { describe, expect, it } from "vitest";
import { CoinGeckoClient, type Candle, type PricePoint } from "./coingecko";
import { DAY, HOUR, MemoryCache, MINUTE } from "./http";
import {
  ORCA_SOL_USDC_POOL,
  POOL_SOURCE,
  RateUnavailableError,
  chartWindow,
  checkCurrency,
  ifBookedAt,
  pointGranularity,
  rateAt,
  type RatesClient,
} from "./rates";
import { SOL, USDC, USDT } from "./tokens";

// A made-up market: SOL drifts around 50 USD, stablecoins sit near 1, 1 USD = 41.5 UAH = 0.92 EUR.
const FX: Record<string, number> = { usd: 1, uah: 41.5, eur: 0.92 };
const solUsd = (ms: number) => 50 + ((ms / MINUTE) % 60) / 100; // 50.00 .. 50.59 within each hour
const stableUsd = (ms: number) => 0.9995 + ((ms / HOUR) % 5) / 10_000;
const NOW = Date.parse("2026-12-12T00:00:00Z");

interface FakeOptions {
  /** Minutes (UTC seconds) the pool had no trades. */
  emptyMinutes?: Set<number>;
  /** Chart spacing for a request: 5 minutes within the last day, hourly before (as CoinGecko does). */
  spacing?: (fromSec: number) => number;
  /** Points to drop from every chart, UTC ms. */
  dropPoints?: (t: number) => boolean;
  supported?: string[];
  simple?: Record<string, Record<string, number>>;
}

function fakeMarket(opts: FakeOptions = {}) {
  const calls: string[] = [];
  const client: RatesClient = {
    async marketChartRange(coinId, vs, fromSec, toSec): Promise<PricePoint[]> {
      calls.push(`chart:${coinId}:${vs}:${fromSec}:${toSec}`);
      const step = opts.spacing ? opts.spacing(fromSec) : fromSec * 1000 >= NOW - DAY ? 5 * MINUTE : HOUR;
      const points: PricePoint[] = [];
      for (let t = Math.ceil((fromSec * 1000) / step) * step; t <= toSec * 1000; t += step) {
        if (opts.dropPoints?.(t)) continue;
        const usd = coinId === "solana" ? solUsd(t) : stableUsd(t);
        points.push([t, usd * FX[vs.toLowerCase()]!]);
      }
      return points;
    },
    async poolMinuteCandles(pool, beforeSec, limit): Promise<Candle[]> {
      calls.push(`candles:${pool}:${beforeSec}:${limit}`);
      const candles: Candle[] = [];
      for (let i = limit - 1; i >= 0; i--) {
        const timeSec = beforeSec - i * 60;
        const close = solUsd(timeSec * 1000);
        candles.push({ timeSec, open: close, high: close, low: close, close, volume: opts.emptyMinutes?.has(timeSec) ? 0 : 1000 });
      }
      return candles;
    },
    async simplePrice(ids, vs) {
      calls.push(`simple:${ids.join(",")}:${vs.join(",")}`);
      return opts.simple ?? {};
    },
    async supportedVsCurrencies() {
      calls.push("supported");
      return opts.supported ?? ["usd", "uah", "eur", "pln", "btc"];
    },
  };
  return { deps: { coingecko: client }, calls };
}

const at = (iso: string) => Date.parse(iso);

describe("SOL from the Orca pool's minute candles", () => {
  it("uses the close of the payment's minute, labelled 1m, and CoinGecko's USD rate for the receipt currency", async () => {
    const { deps, calls } = fakeMarket();
    const paidAt = at("2026-12-10T19:55:45Z");
    const q = await rateAt(SOL, paidAt, "UAH", NOW, deps);
    expect(q.usd).toBeCloseTo(solUsd(at("2026-12-10T19:55:00Z")), 10);
    expect(q.granularity).toBe("1m");
    expect(q.at).toBe("2026-12-10T19:55:00Z");
    expect(q.source).toBe(POOL_SOURCE);
    expect(q.currency).toBe("UAH");
    expect(q.token).toEqual({ symbol: "SOL", mint: null, logoUrl: null });
    // The fx point is CoinGecko's hourly point nearest to the payment, used for both prices.
    expect(q.fx).toEqual({ usdToFiat: expect.closeTo(41.5, 10), at: "2026-12-10T20:00:00Z", source: "CoinGecko" });
    expect(q.fiat).toBeCloseTo(q.usd * 41.5, 8);
    // One block of candles (6 h plus 5 min on each side) and the SOL chart in USD and UAH.
    const candleCall = calls.find((c) => c.startsWith("candles:"))!;
    expect(candleCall).toBe(`candles:${ORCA_SOL_USDC_POOL}:${at("2026-12-11T00:05:00Z") / 1000}:${6 * 60 + 11}`);
    expect(calls.filter((c) => c.startsWith("chart:solana:"))).toHaveLength(2);
  });

  it("takes the nearest traded minute within 5 minutes when the payment's minute had no trades", async () => {
    const minute = at("2026-12-10T19:55:00Z") / 1000;
    const { deps } = fakeMarket({ emptyMinutes: new Set([minute]) });
    const q = await rateAt(SOL, at("2026-12-10T19:55:45Z"), "USD", NOW, deps);
    expect(q.at).toBe("2026-12-10T19:56:00Z"); // 19:56's middle is closer to 19:55:45 than 19:54's
    expect(q.granularity).toBe("1m");
    expect(q.fx).toBeNull();
    expect(q.fiat).toBe(q.usd);
  });

  it("labels a traded minute farther away by its distance: 5m, not 1m", async () => {
    const base = at("2026-12-10T19:55:00Z") / 1000;
    // Quiet from 19:50 to 19:59: the nearest traded minute to 19:55:05 is 20:00, about 5 minutes away.
    const empty = new Set(Array.from({ length: 10 }, (_, i) => base + (i - 5) * 60));
    const { deps } = fakeMarket({ emptyMinutes: empty });
    const q = await rateAt(SOL, at("2026-12-10T19:55:05Z"), "USD", NOW, deps);
    expect(q.source).toBe(POOL_SOURCE);
    expect(q.at).toBe("2026-12-10T20:00:00Z");
    expect(q.granularity).toBe("5m");
  });

  it("falls back to CoinGecko's SOL chart, labelled by its real step, when no minute within 5 has trades", async () => {
    const base = at("2026-12-10T19:55:00Z") / 1000;
    const empty = new Set(Array.from({ length: 13 }, (_, i) => base + (i - 6) * 60));
    const { deps } = fakeMarket({ emptyMinutes: empty });
    const q = await rateAt(SOL, at("2026-12-10T19:55:45Z"), "EUR", NOW, deps);
    expect(q.granularity).toBe("hourly");
    expect(q.source).toBe("CoinGecko hourly price");
    expect(q.at).toBe("2026-12-10T20:00:00Z");
    expect(q.usd).toBeCloseTo(solUsd(at("2026-12-10T20:00:00Z")), 10);
    expect(q.fx?.usdToFiat).toBeCloseTo(0.92, 10);
  });

  it("falls back to the chart when the candle request fails", async () => {
    const { deps } = fakeMarket();
    deps.coingecko.poolMinuteCandles = async () => {
      throw new Error("candles down");
    };
    const q = await rateAt(SOL, at("2026-12-10T19:55:45Z"), "USD", NOW, deps);
    expect(q.granularity).toBe("hourly");
  });
});

describe("USDC and USDT from CoinGecko's market chart", () => {
  it("is 5m within the last 24 hours and hourly before, measured from the points", async () => {
    const recent = await rateAt(USDC, NOW - 3 * HOUR + 2 * MINUTE, "USD", NOW, fakeMarket().deps);
    expect(recent.granularity).toBe("5m");
    expect(recent.source).toBe("CoinGecko 5-minute price");
    expect(recent.at).toBe("2026-12-11T21:00:00Z");
    const older = await rateAt(USDT, at("2026-12-10T19:55:45Z"), "USD", NOW, fakeMarket().deps);
    expect(older.granularity).toBe("hourly");
    expect(older.source).toBe("CoinGecko hourly price");
    expect(older.token.symbol).toBe("USDT");
  });

  it("says daily when CoinGecko answers with daily points", async () => {
    const { deps } = fakeMarket({ spacing: () => DAY });
    const q = await rateAt(USDC, at("2026-08-01T02:00:00Z"), "USD", NOW, deps);
    expect(q.granularity).toBe("daily");
    expect(q.at).toBe("2026-08-01T00:00:00Z");
  });

  it("does not call a point 5m when the 5-minute series has a gap there", async () => {
    const paid = NOW - 3 * HOUR;
    const { deps } = fakeMarket({ dropPoints: (t) => Math.abs(t - paid) < 35 * MINUTE });
    const q = await rateAt(USDC, paid, "USD", NOW, deps);
    expect(q.granularity).toBe("hourly");
  });

  it("converts with CoinGecko's USD rate at the same timestamp as the price", async () => {
    const q = await rateAt(USDC, at("2026-12-08T11:02:00Z"), "EUR", NOW, fakeMarket().deps);
    expect(q.at).toBe("2026-12-08T11:00:00Z");
    expect(q.usd).toBeCloseTo(stableUsd(at("2026-12-08T11:00:00Z")), 12);
    expect(q.fx).toEqual({ usdToFiat: expect.closeTo(0.92, 10), at: "2026-12-08T11:00:00Z", source: "CoinGecko" });
    expect(q.fiat).toBeCloseTo(q.usd * 0.92, 12);
  });

  it("shares one request per series between payments of the same day, also when priced at once", async () => {
    // The real client over a fake HTTP layer: identical requests must reach the network once.
    const requests: string[] = [];
    const fetchFn = async (input: string) => {
      const url = new URL(input);
      requests.push(`${url.pathname}?${url.searchParams}`);
      if (url.pathname.endsWith("/simple/supported_vs_currencies")) return Response.json(["usd", "uah"]);
      const coin = /\/coins\/([^/]+)\/market_chart\/range$/.exec(url.pathname)?.[1];
      const vs = url.searchParams.get("vs_currency")!;
      const from = Number(url.searchParams.get("from")) * 1000;
      const to = Number(url.searchParams.get("to")) * 1000;
      const prices: PricePoint[] = [];
      for (let t = Math.ceil(from / HOUR) * HOUR; t <= to; t += HOUR) prices.push([t, (coin === "usd-coin" ? stableUsd(t) : 1) * FX[vs]!]);
      return Response.json({ prices, market_caps: [], total_volumes: [] });
    };
    const client = new CoinGeckoClient({ apiKey: "not-real", fetch: fetchFn, cache: new MemoryCache(() => NOW), clock: () => NOW });
    const times = ["2026-12-10T08:00:00Z", "2026-12-10T12:31:00Z", "2026-12-10T19:55:45Z", "2026-12-10T23:59:00Z"];
    const quotes = await Promise.all(times.map((iso) => rateAt(USDC, at(iso), "UAH", NOW, { coingecko: client })));
    await rateAt(USDC, at("2026-12-10T03:00:00Z"), "UAH", NOW, { coingecko: client });
    expect(quotes.map((q) => q.at)).toEqual(["2026-12-10T08:00:00Z", "2026-12-10T13:00:00Z", "2026-12-10T20:00:00Z", "2026-12-11T00:00:00Z"]);
    expect(requests).toHaveLength(3);
    expect(requests.filter((r) => r.includes("market_chart"))).toEqual([
      `/api/v3/coins/usd-coin/market_chart/range?vs_currency=usd&from=${at("2026-12-09T22:00:00Z") / 1000}&to=${at("2026-12-11T02:00:00Z") / 1000}&precision=full`,
      `/api/v3/coins/usd-coin/market_chart/range?vs_currency=uah&from=${at("2026-12-09T22:00:00Z") / 1000}&to=${at("2026-12-11T02:00:00Z") / 1000}&precision=full`,
    ]);
  });
});

describe("currencies and missing data", () => {
  it("accepts USD without a lookup and other codes only when CoinGecko prices in them", async () => {
    const { deps, calls } = fakeMarket();
    expect(await checkCurrency("USD", deps)).toBe("usd");
    expect(calls).toHaveLength(0);
    expect(await checkCurrency("uah", deps)).toBe("uah");
    await expect(checkCurrency("XYZ", deps)).rejects.toMatchObject({ reason: "unsupported_currency" });
    await expect(checkCurrency("BTC", deps)).rejects.toMatchObject({ reason: "unsupported_currency" });
    await expect(checkCurrency("EURO", deps)).rejects.toBeInstanceOf(RateUnavailableError);
    await expect(rateAt(USDC, NOW - HOUR, "GBP", NOW, deps)).rejects.toMatchObject({ reason: "unsupported_currency" });
  });

  it("refuses when there is no point near the moment", async () => {
    const { deps } = fakeMarket({ dropPoints: () => true });
    await expect(rateAt(USDC, at("2026-12-10T19:55:45Z"), "UAH", NOW, deps)).rejects.toMatchObject({ reason: "no_data" });
    await expect(rateAt(USDC, at("2026-12-10T19:55:45Z"), "USD", NOW, deps)).rejects.toMatchObject({ reason: "no_data" });
  });
});

describe("if booked at a cruder rate", () => {
  it("averages the receipt's local day in its currency and prices the amount at today's rate", async () => {
    const { deps } = fakeMarket({ simple: { "usd-coin": { uah: 41.2 } } });
    const res = await ifBookedAt(USDC, 49.02, { date: "2026-12-10", timeZone: "Europe/Kyiv", currency: "UAH" }, NOW, deps);
    // Kyiv's 10 Dec is 2026-12-09T22:00Z..2026-12-10T22:00Z: 24 hourly points.
    let sum = 0;
    for (let h = 0; h < 24; h++) sum += stableUsd(at("2026-12-09T22:00:00Z") + h * HOUR) * 41.5;
    expect(res.dayAverage).toBe(Math.round(49.02 * (sum / 24) * 100) / 100);
    expect(res.today).toBe(Math.round(49.02 * 41.2 * 100) / 100);
  });

  it("has no day average before the local day is over, and no today price when there is none", async () => {
    const { deps } = fakeMarket();
    const res = await ifBookedAt(SOL, 1, { date: "2026-12-11", timeZone: "America/New_York", currency: "USD" }, NOW, deps);
    expect(res).toEqual({ dayAverage: null, today: null });
  });
});

describe("granularity of a chart point", () => {
  it("is the wider of the spacing and the distance to the moment; a lone point is daily", () => {
    const five: PricePoint[] = [0, 1, 2, 3].map((i) => [i * 5 * MINUTE, 1]);
    expect(pointGranularity(five, 1, 5 * MINUTE + 2 * MINUTE)).toBe("5m");
    expect(pointGranularity(five, 3, 15 * MINUTE + 40 * MINUTE)).toBe("hourly");
    expect(pointGranularity([[0, 1]], 0, 0)).toBe("daily");
    const hourly: PricePoint[] = [0, 1, 2].map((i) => [i * HOUR, 1]);
    expect(pointGranularity(hourly, 1, HOUR + 29 * MINUTE)).toBe("hourly");
  });

  it("asks for the six-hour block while 5-minute points exist, else the UTC day", () => {
    const recent = chartWindow(NOW - 3 * HOUR, NOW);
    expect(recent).toEqual({ fromSec: at("2026-12-11T17:30:00Z") / 1000, toSec: NOW / 1000 });
    const old = chartWindow(at("2026-12-10T19:55:45Z"), NOW);
    expect(old).toEqual({ fromSec: at("2026-12-09T22:00:00Z") / 1000, toSec: at("2026-12-11T02:00:00Z") / 1000 });
    // The window never starts more than a day back while it claims 5-minute data.
    const edge = chartWindow(NOW - DAY + 45 * MINUTE, NOW);
    expect(edge.fromSec * 1000).toBeGreaterThanOrEqual(NOW - DAY);
    // Whole minutes: searches within the same minute ask for the same window and share it.
    expect(chartWindow(NOW - 3 * HOUR, NOW + 17_000)).toEqual(chartWindow(NOW - 3 * HOUR, NOW + 59_000));
    expect(chartWindow(NOW - 3 * HOUR, NOW + 59_000)).toEqual(recent);
  });
});
