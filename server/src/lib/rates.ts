/**
 * What a token was worth at a moment, in USD and in the receipt currency, from CoinGecko data, labelled
 * with the real step of the data point used. Never claims more precision than the data has.
 *
 * - SOL: the GeckoTerminal one-minute candle of the Orca SOL/USDC pool (the most liquid real pool): the
 *   close of the payment's minute, or of the nearest traded minute within 5 minutes (then labelled by that
 *   distance: two minutes or more away is 5-minute data, not 1-minute). Without one, CoinGecko's
 *   market chart of SOL. Token-level candles are not used: their "top pool" is often a fake-liquidity pool.
 * - USDC, USDT: CoinGecko's market chart, nearest point (5-minute points within the last 24 hours, hourly
 *   before that); the step is measured from the points themselves.
 * - Receipt currency other than USD: CoinGecko's own USD rate, the ratio of the coin's price in that currency
 *   to its USD price at the same CoinGecko timestamp. It changes a few times a day, never per minute.
 *
 * Requests are aligned to fixed windows (an hour, a UTC day, six hours of candles) so that payments close in
 * time share one request through the client's cache.
 */

import type { CoinGeckoClient, PricePoint } from "./coingecko";
import type { FiatCode, Granularity, RateQuote } from "./contract";
import { DAY, HOUR, MINUTE } from "./http";
import { roundFiat } from "./attestation";
import { localDayBoundsMs } from "./time";
import { tokenRef, type SupportedToken } from "./tokens";

export const ORCA_SOL_USDC_POOL = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
export const POOL_SOURCE = "GeckoTerminal 1-minute candle, Orca SOL/USDC pool";
export const FX_SOURCE = "CoinGecko";

/** How far the nearest traded minute may be from the payment's minute. */
const CANDLE_REACH_MIN = 5;
/** Candles are read in blocks of this length, plus the reach on both sides. */
const CANDLE_BLOCK = 6 * HOUR;
/** Recent market charts (5-minute points) are read in blocks of this length. */
const RECENT_BLOCK = 6 * HOUR;
/** A chart point farther than this from the moment is not a price of that moment. */
const MAX_POINT_DISTANCE = 12 * HOUR;

/** Codes CoinGecko prices in that are not a currency a receipt is printed in (crypto, metals, SDR). */
const NOT_RECEIPT_CURRENCIES = new Set(["btc", "eth", "ltc", "bch", "bnb", "eos", "xrp", "xlm", "dot", "yfi", "sol", "xag", "xau", "xdr"]);

export type RatesClient = Pick<CoinGeckoClient, "marketChartRange" | "poolMinuteCandles" | "simplePrice" | "supportedVsCurrencies">;

export interface RateDeps {
  coingecko: RatesClient;
}

/** No usable price: the service shows it as rate_unavailable. */
export class RateUnavailableError extends Error {
  constructor(
    readonly reason: "unsupported_currency" | "no_data",
    message: string,
  ) {
    super(message);
    this.name = "RateUnavailableError";
  }
}

/** The receipt currency as CoinGecko's lowercase code, or RateUnavailableError when it cannot be priced. */
export async function checkCurrency(currency: FiatCode, deps: RateDeps): Promise<string> {
  const code = currency.trim().toLowerCase();
  if (code === "usd") return code;
  if (!/^[a-z]{3}$/.test(code) || NOT_RECEIPT_CURRENCIES.has(code)) {
    throw new RateUnavailableError("unsupported_currency", "Not a currency code CoinGecko prices in");
  }
  const supported = await deps.coingecko.supportedVsCurrencies();
  if (!supported.includes(code)) throw new RateUnavailableError("unsupported_currency", "CoinGecko has no prices in this currency");
  return code;
}

/** Price of one `token` at `atMs` (UTC ms) in USD and in `currency`. `now` bounds the data windows. */
export async function rateAt(token: SupportedToken, atMs: number, currency: FiatCode, now: number, deps: RateDeps): Promise<RateQuote> {
  const cur = await checkCurrency(currency, deps);
  const ref = tokenRef(token);
  const code = currency.trim().toUpperCase();

  if (token.symbol === "SOL") {
    // A failed candle read falls back to the market chart below, which reports a real outage itself.
    const candle = await solCandle(atMs, now, deps).catch(() => null);
    if (candle) {
      const fx = cur === "usd" ? null : await fxAt(token.coingeckoId, atMs, cur, now, deps);
      return {
        token: ref,
        usd: candle.close,
        fiat: fx ? candle.close * fx.usdToFiat : candle.close,
        currency: code,
        at: iso(candle.timeSec * 1000),
        // The payment's own minute or a neighbouring one is 1-minute data; a quiet stretch that leaves the nearest
        // traded minute two or more minutes away is 5-minute data at best.
        granularity: Math.abs(candle.timeSec - Math.floor(atMs / MINUTE) * 60) >= 120 ? "5m" : "1m",
        source: POOL_SOURCE,
        fx: fx ? { usdToFiat: fx.usdToFiat, at: iso(fx.t), source: FX_SOURCE } : null,
      };
    }
  }

  const window = chartWindow(atMs, now);
  const usdPoints = await chart(token.coingeckoId, "usd", window, deps);
  if (cur === "usd") {
    const i = nearestIndex(usdPoints, atMs);
    if (i < 0) throw noData();
    const [t, usd] = usdPoints[i]!;
    const granularity = pointGranularity(usdPoints, i, atMs);
    return { token: ref, usd, fiat: usd, currency: code, at: iso(t), granularity, source: chartSource(granularity), fx: null };
  }
  const fx = await fxAt(token.coingeckoId, atMs, cur, now, deps, usdPoints);
  const granularity = pointGranularity(usdPoints, fx.usdIndex, atMs);
  return {
    token: ref,
    usd: fx.usd,
    fiat: fx.usd * fx.usdToFiat,
    currency: code,
    at: iso(fx.t),
    granularity,
    source: chartSource(granularity),
    fx: { usdToFiat: fx.usdToFiat, at: iso(fx.t), source: FX_SOURCE },
  };
}

/**
 * What the same payment would be booked at with cruder rates, in the receipt currency: the mean price over
 * the receipt's local calendar day (null until that day is over), and the current price. Null when unknown.
 */
export async function ifBookedAt(
  token: SupportedToken,
  amount: number,
  receipt: { date: string; timeZone: string; currency: FiatCode },
  now: number,
  deps: RateDeps,
): Promise<{ dayAverage: number | null; today: number | null }> {
  const cur = receipt.currency.trim().toLowerCase();
  const [dayAverage, today] = await Promise.all([
    dayAveragePrice(token, receipt, cur, now, deps).catch(() => null),
    deps.coingecko
      .simplePrice([token.coingeckoId], [cur])
      .then((prices) => prices[token.coingeckoId]?.[cur] ?? null)
      .catch(() => null),
  ]);
  return {
    dayAverage: dayAverage === null ? null : roundFiat(amount * dayAverage, receipt.currency),
    today: today === null ? null : roundFiat(amount * today, receipt.currency),
  };
}

async function dayAveragePrice(
  token: SupportedToken,
  receipt: { date: string; timeZone: string },
  cur: string,
  now: number,
  deps: RateDeps,
): Promise<number | null> {
  const { startMs, endMs } = localDayBoundsMs(receipt.date, receipt.timeZone);
  if (endMs > now) return null;
  const points = await deps.coingecko.marketChartRange(token.coingeckoId, cur, startMs / 1000, endMs / 1000);
  const prices = points.filter(([t]) => t >= startMs && t < endMs).map(([, p]) => p);
  if (prices.length < 12) return null;
  return prices.reduce((sum, p) => sum + p, 0) / prices.length;
}

/* ---------- SOL minute candles ---------- */

async function solCandle(atMs: number, now: number, deps: RateDeps) {
  const minuteSec = Math.floor(atMs / MINUTE) * 60;
  const blockStart = Math.floor(atMs / CANDLE_BLOCK) * CANDLE_BLOCK;
  const first = blockStart - CANDLE_REACH_MIN * MINUTE;
  const last = Math.min(blockStart + CANDLE_BLOCK + CANDLE_REACH_MIN * MINUTE, Math.floor(now / MINUTE) * MINUTE);
  if (last < first) return null;
  const limit = Math.round((last - first) / MINUTE) + 1;
  const candles = await deps.coingecko.poolMinuteCandles(ORCA_SOL_USDC_POOL, last / 1000, limit);
  let best: (typeof candles)[number] | null = null;
  let bestDistance = Infinity;
  for (const c of candles) {
    if (!(c.volume > 0)) continue;
    const minutesAway = Math.abs(c.timeSec - minuteSec) / 60;
    if (minutesAway > CANDLE_REACH_MIN) continue;
    // Prefer the payment's own minute, then the closest minute by its middle.
    const distance = minutesAway === 0 ? -1 : Math.abs(c.timeSec * 1000 + 30_000 - atMs);
    if (distance < bestDistance) {
      best = c;
      bestDistance = distance;
    }
  }
  return best;
}

/* ---------- CoinGecko market charts ---------- */

/**
 * The chart window holding `atMs`: its six-hour UTC block while 5-minute points exist (the window must lie
 * within the last 24 hours), otherwise its UTC day; both with half an hour or two hours on each side.
 */
export function chartWindow(atMs: number, nowMs: number): { fromSec: number; toSec: number } {
  // Whole minutes, so searches within the same minute ask for the same window and share it through the cache.
  const now = Math.floor(nowMs / MINUTE) * MINUTE;
  const recentFrom = now - DAY + 10 * MINUTE;
  if (atMs - 30 * MINUTE >= recentFrom) {
    const block = Math.floor(atMs / RECENT_BLOCK) * RECENT_BLOCK;
    return {
      fromSec: sec(Math.max(block - 30 * MINUTE, recentFrom)),
      toSec: sec(Math.min(block + RECENT_BLOCK + 30 * MINUTE, now)),
    };
  }
  const day = Math.floor(atMs / DAY) * DAY;
  return { fromSec: sec(day - 2 * HOUR), toSec: sec(Math.min(day + DAY + 2 * HOUR, now)) };
}

function chart(coinId: string, vs: string, window: { fromSec: number; toSec: number }, deps: RateDeps): Promise<PricePoint[]> {
  return deps.coingecko.marketChartRange(coinId, vs, window.fromSec, window.toSec);
}

interface FxPoint {
  usdToFiat: number;
  /** The CoinGecko timestamp both prices share, UTC ms. */
  t: number;
  usd: number;
  usdIndex: number;
}

/** CoinGecko's USD-to-`cur` rate nearest to `atMs`, from one coin's prices in both at the same timestamp. */
async function fxAt(
  coinId: string,
  atMs: number,
  cur: string,
  now: number,
  deps: RateDeps,
  usdPoints?: PricePoint[],
): Promise<FxPoint> {
  const window = chartWindow(atMs, now);
  const [usd, fiat] = await Promise.all([usdPoints ?? chart(coinId, "usd", window, deps), chart(coinId, cur, window, deps)]);
  const usdIndexAt = new Map(usd.map(([t], i) => [t, i]));
  let best: FxPoint | null = null;
  for (const [t, price] of fiat) {
    const usdIndex = usdIndexAt.get(t);
    if (usdIndex === undefined) continue;
    if (!best || Math.abs(t - atMs) < Math.abs(best.t - atMs)) {
      const usdPrice = usd[usdIndex]![1];
      best = { usdToFiat: price / usdPrice, t, usd: usdPrice, usdIndex };
    }
  }
  if (!best || Math.abs(best.t - atMs) > MAX_POINT_DISTANCE) throw noData();
  return best;
}

function nearestIndex(points: PricePoint[], atMs: number): number {
  let best = -1;
  for (let i = 0; i < points.length; i++) {
    if (best < 0 || Math.abs(points[i]![0] - atMs) < Math.abs(points[best]![0] - atMs)) best = i;
  }
  if (best >= 0 && Math.abs(points[best]![0] - atMs) > MAX_POINT_DISTANCE) return -1;
  return best;
}

/**
 * The step a chart point really stands for: the wider of its spacing to the neighbouring points and its
 * distance from the moment priced (a 5-minute series with a gap is not 5-minute data there). A lone point
 * counts as daily.
 */
export function pointGranularity(points: PricePoint[], index: number, atMs: number): Granularity {
  const t = points[index]![0];
  const gaps: number[] = [];
  if (index > 0) gaps.push(t - points[index - 1]![0]);
  if (index < points.length - 1) gaps.push(points[index + 1]![0] - t);
  const spacing = gaps.length > 0 ? Math.max(...gaps) : Infinity;
  return granularityOf(Math.max(spacing, Math.abs(t - atMs)));
}

function granularityOf(stepMs: number): Granularity {
  if (stepMs <= 90_000) return "1m";
  if (stepMs <= 7.5 * MINUTE) return "5m";
  if (stepMs <= 90 * MINUTE) return "hourly";
  return "daily";
}

function chartSource(granularity: Granularity): string {
  const label = { "1m": "1-minute", "5m": "5-minute", hourly: "hourly", daily: "daily" }[granularity];
  return `CoinGecko ${label} price`;
}

function noData(): RateUnavailableError {
  return new RateUnavailableError("no_data", "No market price for that token at that time");
}

const sec = (ms: number) => Math.floor(ms / 1000);
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
