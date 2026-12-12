/**
 * CoinGecko Pro API client: wallet transfers (onchain), market charts, pool minute candles, current prices.
 *
 * Every call costs one credit, so identical calls made at the same moment or shortly after share one
 * request through the cache. CoinGecko data is never kept longer than 24 hours (the cache caps every
 * entry at a day). Errors carry only the host and status (see http.ts); the key travels in a header.
 */

import { BASE58_TEXT } from "./base58";
import { cached, DAY, fetchJson, HOUR, MINUTE, sharedCache, type Cache, type FetchLike } from "./http";

export const COINGECKO_PRO_BASE = "https://pro-api.coingecko.com/api/v3";

/** Rows per page of wallet transfers (the API's maximum). */
const TRANSFERS_PER_PAGE = 300;
/** The API refuses windows longer than this. */
const MAX_TRANSFER_WINDOW_SEC = 30 * 86_400;

export interface WalletTransfer {
  /** CoinGecko's row id: one row per token movement. */
  id: string;
  signature: string;
  /** Block time, UTC ms. */
  timeMs: number;
  direction: "in" | "out";
  /** Mint, or the system program address for native SOL. */
  tokenAddress: string;
  symbol: string;
  /** In whole tokens. */
  amount: number;
  /** Owner addresses, not token accounts. */
  from: string;
  to: string;
}

export interface WalletTransfersResult {
  transfers: WalletTransfer[];
  /**
   * True when the page cap stopped the read: rows come newest first, so the oldest part of the window
   * was not read.
   */
  truncated: boolean;
  /**
   * First second from which the read is complete: the window's start, or, when truncated, the second after
   * the oldest row read (rows of that second are dropped, as a transaction there may be only partly read).
   */
  coveredFromSec: number;
}

/** [UTC ms, price], oldest first. */
export type PricePoint = [number, number];

export interface Candle {
  /** Start of the minute, UTC seconds. */
  timeSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Traded volume in USD; 0 for a minute without trades. */
  volume: number;
}

export interface CoinGeckoOptions {
  apiKey: string;
  fetch?: FetchLike;
  /** Defaults to the server-wide cache. */
  cache?: Cache;
  clock?: () => number;
  baseUrl?: string;
  /**
   * Pages read per wallet-transfers call before stopping with `truncated` (default 3, i.e. 900 transfers of one
   * token: far more than a person sends in two days, and a bound on what one search can spend).
   */
  maxTransferPages?: number;
  /** Called before every request that goes out (not for cache hits), e.g. to count calls against a daily budget. */
  onRequest?: () => void;
}

export interface TransfersQuery {
  wallet: string;
  fromSec: number;
  toSec: number;
  direction?: "in" | "out";
  /** Mint to read; all tokens when absent. */
  token?: string;
}

export class CoinGeckoClient {
  private readonly apiKey: string;
  private readonly fetchFn: FetchLike;
  private readonly cache: Cache;
  private readonly clock: () => number;
  private readonly baseUrl: string;
  private readonly maxTransferPages: number;
  private readonly onRequest: (() => void) | undefined;

  constructor(opts: CoinGeckoOptions) {
    this.apiKey = opts.apiKey;
    this.fetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
    this.cache = opts.cache ?? sharedCache;
    this.clock = opts.clock ?? Date.now;
    this.baseUrl = (opts.baseUrl ?? COINGECKO_PRO_BASE).replace(/\/+$/, "");
    this.maxTransferPages = Math.max(1, opts.maxTransferPages ?? 3);
    this.onRequest = opts.onRequest;
  }

  /** Latest second the API accepts as `to` (it refuses times in the future), with a little clock slack. */
  private nowSec(): number {
    return Math.floor(this.clock() / 1000) - 5;
  }

  /** Token movements of a wallet in [fromSec, toSec]. `toSec` past now is cut to now. */
  async walletTransfers(q: TransfersQuery): Promise<WalletTransfersResult> {
    const nowSec = this.nowSec();
    const from = Math.floor(q.fromSec);
    const to = Math.min(Math.floor(q.toSec), nowSec);
    if (from >= to) return { transfers: [], truncated: false, coveredFromSec: from };
    if (to - from > MAX_TRANSFER_WINDOW_SEC) throw new RangeError("Wallet transfers: the window is longer than 30 days");
    const direction = q.direction ?? "out";
    const key = `cg:transfers:${q.wallet}:${direction}:${q.token ?? "*"}:${from}:${to}`;
    // A window that ended hours ago no longer changes: the same search again costs nothing for a while.
    const ttl = to >= nowSec - 10 * 60 ? MINUTE : to >= nowSec - 2 * 3600 ? 10 * MINUTE : 6 * HOUR;
    return cached(this.cache, key, ttl, async () => {
      const transfers: WalletTransfer[] = [];
      const seen = new Set<string>();
      let cursor: string | null = null;
      let pages = 0;
      do {
        const body: unknown = await this.get(`/onchain/networks/solana/wallets/${encodeURIComponent(q.wallet)}/transfers`, {
          from,
          to,
          direction,
          token: q.token,
          per_page: TRANSFERS_PER_PAGE,
          cursor: cursor ?? undefined,
        });
        const data = isRecord(body) && Array.isArray(body.data) ? body.data : null;
        if (!data) throw new CoinGeckoFormatError("wallet transfers");
        for (const row of data) {
          const t = parseTransfer(row);
          if (t && !seen.has(t.id)) {
            seen.add(t.id);
            transfers.push(t);
          }
        }
        const next = isRecord(body) && isRecord(body.meta) ? body.meta.next_cursor : null;
        cursor = typeof next === "string" && next.length > 0 ? next : null;
        pages++;
      } while (cursor !== null && pages < this.maxTransferPages);
      if (cursor === null) return { transfers, truncated: false, coveredFromSec: from };
      if (transfers.length === 0) return { transfers, truncated: true, coveredFromSec: to + 1 };
      const oldestSec = Math.floor(Math.min(...transfers.map((t) => t.timeMs)) / 1000);
      return {
        transfers: transfers.filter((t) => Math.floor(t.timeMs / 1000) > oldestSec),
        truncated: true,
        coveredFromSec: oldestSec + 1,
      };
    });
  }

  /**
   * Prices of a coin in [fromSec, toSec], oldest first. CoinGecko picks the step: 5 minutes when the window
   * lies within the last 24 hours, hourly before that, daily for windows over 90 days.
   */
  async marketChartRange(coinId: string, vsCurrency: string, fromSec: number, toSec: number): Promise<PricePoint[]> {
    const nowSec = this.nowSec();
    const from = Math.floor(fromSec);
    const to = Math.floor(toSec);
    if (from >= to) return [];
    const vs = vsCurrency.toLowerCase();
    const key = `cg:range:${coinId}:${vs}:${from}:${to}`;
    const ttl = to >= nowSec - 15 * 60 ? 2 * MINUTE : 6 * HOUR;
    return cached(this.cache, key, ttl, async () => {
      const body: unknown = await this.get(`/coins/${encodeURIComponent(coinId)}/market_chart/range`, {
        vs_currency: vs,
        from,
        to,
        precision: "full",
      });
      if (!isRecord(body) || !Array.isArray(body.prices)) throw new CoinGeckoFormatError("market chart");
      const points: PricePoint[] = [];
      for (const p of body.prices) {
        if (Array.isArray(p) && isPositive(p[0]) && isPositive(p[1])) points.push([p[0], p[1]]);
      }
      return points.sort((a, b) => a[0] - b[0]);
    });
  }

  /**
   * One-minute USD candles of a Solana pool's base token, oldest first: `limit` minutes up to and including
   * the minute at `beforeSec`. Minutes without trades come back with volume 0.
   */
  async poolMinuteCandles(pool: string, beforeSec: number, limit: number): Promise<Candle[]> {
    const before = Math.floor(beforeSec);
    const count = Math.min(1000, Math.max(1, Math.floor(limit)));
    const key = `cg:ohlcv:${pool}:${before}:${count}`;
    const ttl = before >= this.nowSec() - 2 * 60 ? 30_000 : 6 * HOUR;
    return cached(this.cache, key, ttl, async () => {
      const body: unknown = await this.get(`/onchain/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/minute`, {
        aggregate: 1,
        before_timestamp: before,
        limit: count,
        currency: "usd",
        token: "base",
        include_empty_intervals: "true",
      });
      const list =
        isRecord(body) && isRecord(body.data) && isRecord(body.data.attributes) ? body.data.attributes.ohlcv_list : undefined;
      if (!Array.isArray(list)) throw new CoinGeckoFormatError("pool candles");
      const candles: Candle[] = [];
      for (const c of list) {
        if (!Array.isArray(c) || c.length < 6) continue;
        const [timeSec, open, high, low, close, volume] = c.slice(0, 6).map((v) => toNumber(v) ?? NaN) as [
          number,
          number,
          number,
          number,
          number,
          number,
        ];
        if (!(timeSec > 0) || ![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
        candles.push({ timeSec, open, high, low, close, volume: Number.isFinite(volume) && volume > 0 ? volume : 0 });
      }
      return candles.sort((a, b) => a.timeSec - b.timeSec);
    });
  }

  /** Current prices: { [coinId]: { [vsCurrency]: price } }. Missing pairs are left out. */
  async simplePrice(ids: string[], vsCurrencies: string[]): Promise<Record<string, Record<string, number>>> {
    const idList = [...new Set(ids)].sort();
    const vsList = [...new Set(vsCurrencies.map((v) => v.toLowerCase()))].sort();
    const key = `cg:simple:${idList.join(",")}:${vsList.join(",")}`;
    return cached(this.cache, key, MINUTE, async () => {
      const body: unknown = await this.get("/simple/price", {
        ids: idList.join(","),
        vs_currencies: vsList.join(","),
        precision: "full",
      });
      if (!isRecord(body)) throw new CoinGeckoFormatError("simple price");
      const out: Record<string, Record<string, number>> = {};
      for (const id of idList) {
        const row = body[id];
        if (!isRecord(row)) continue;
        for (const vs of vsList) {
          const price = row[vs];
          if (isPositive(price)) (out[id] ??= {})[vs] = price;
        }
      }
      return out;
    });
  }

  /** Currency codes market data can be priced in, lowercase. Cached for a day. */
  async supportedVsCurrencies(): Promise<string[]> {
    return cached(
      this.cache,
      "cg:supported-vs",
      DAY,
      async () => {
        const body: unknown = await this.get("/simple/supported_vs_currencies", {});
        if (!Array.isArray(body)) throw new CoinGeckoFormatError("supported currencies");
        return body.filter((c): c is string => typeof c === "string").map((c) => c.toLowerCase());
      },
      (list) => list.length > 0,
    );
  }

  private get(path: string, params: Record<string, string | number | undefined>): Promise<unknown> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
    const query = qs.toString();
    this.onRequest?.();
    return fetchJson<unknown>(this.fetchFn, `${this.baseUrl}${path}${query ? `?${query}` : ""}`, {
      headers: { "x-cg-pro-api-key": this.apiKey },
      timeoutMs: 15_000,
    });
  }
}

/** A response that does not have the documented shape. */
export class CoinGeckoFormatError extends Error {
  constructor(what: string) {
    super(`CoinGecko ${what}: unexpected response`);
    this.name = "CoinGeckoFormatError";
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isPositive(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseTransfer(row: unknown): WalletTransfer | null {
  if (!isRecord(row) || !isRecord(row.attributes)) return null;
  const a = row.attributes;
  // Only base58: anything else could break the explorer link or the text the wallet signs.
  const signature = typeof a.tx_hash === "string" && BASE58_TEXT.test(a.tx_hash) ? a.tx_hash : "";
  const timeMs = typeof a.block_timestamp === "string" ? Date.parse(a.block_timestamp) : NaN;
  const direction = a.direction === "in" || a.direction === "out" ? a.direction : null;
  const tokenAddress = typeof a.token_address === "string" ? a.token_address : "";
  let amount = toNumber(a.amount);
  if (amount === null) {
    const raw = toNumber(a.amount_raw);
    const decimals = toNumber(a.decimals);
    amount = raw !== null && decimals !== null && decimals >= 0 && decimals <= 18 ? raw / 10 ** decimals : null;
  }
  if (!signature || !Number.isFinite(timeMs) || !direction || !tokenAddress || amount === null || amount < 0) return null;
  const from = typeof a.from_address === "string" && BASE58_TEXT.test(a.from_address) ? a.from_address : "";
  const to = typeof a.to_address === "string" && BASE58_TEXT.test(a.to_address) ? a.to_address : "";
  const id = typeof row.id === "string" && row.id ? row.id : `${signature}:${tokenAddress}:${from}:${to}:${amount}`;
  return { id, signature, timeMs, direction, tokenAddress, symbol: typeof a.symbol === "string" ? a.symbol : "", amount, from, to };
}
