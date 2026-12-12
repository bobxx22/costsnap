/**
 * Native SOL that left a wallet, from Helius getTransfersByAddress. CoinGecko wallet transfers miss SOL
 * moved inside other programs' instructions, so native SOL comes from here. One call returns up to 100
 * rows and costs 10 Helius credits; pages are capped.
 */

import { historyRpcUrl } from "./env";
import { BASE58_TEXT } from "./base58";
import { cached, fetchJson, HOUR, MINUTE, type Cache, type FetchLike } from "./http";
import { NATIVE_SOL_PSEUDO_MINT } from "./tokens";

const PAGE_SIZE = 100;
const LAMPORTS_PER_SOL = 1e9;

export interface SolTransfer {
  signature: string;
  /** Block time, UTC ms. */
  timeMs: number;
  from: string;
  to: string;
  /** In SOL. */
  amount: number;
  /** Unique per movement, for removing repeated rows. */
  key: string;
}

export interface SolTransfersResult {
  /** Oldest first. */
  transfers: SolTransfer[];
  /** True when the page cap stopped the read: the newest part of the window was not read. */
  truncated: boolean;
  /**
   * Last second up to which the read is complete: the window's end, or, when truncated, the second before
   * the newest row read (rows of that second are dropped, as a transaction there may be only partly read).
   */
  coveredToSec: number;
}

export interface HeliusOptions {
  fetch?: FetchLike;
  /** JSON-RPC endpoint; defaults to historyRpcUrl() (always mainnet Helius). It carries the key: never logged. */
  rpcUrl?: string;
  /** Pages of 100 rows read before stopping with `truncated`. */
  maxPages?: number;
  /** Short-lived cache so a repeated request does not pay again. */
  cache?: Cache;
}

/** A JSON-RPC error from Helius. The message holds only the code. */
export class HeliusRpcError extends Error {
  constructor(readonly code: number) {
    super(`Helius getTransfersByAddress: JSON-RPC error ${code}`);
    this.name = "HeliusRpcError";
  }
}

interface RpcRow {
  signature?: unknown;
  blockTime?: unknown;
  fromUserAccount?: unknown;
  toUserAccount?: unknown;
  mint?: unknown;
  amount?: unknown;
  decimals?: unknown;
  uiAmount?: unknown;
  transactionIdx?: unknown;
  instructionIdx?: unknown;
  innerInstructionIdx?: unknown;
}

interface RpcBody {
  result?: { data?: RpcRow[]; paginationToken?: string | null };
  error?: { code?: number };
}

/** Native SOL sent from `wallet` with block time in [fromSec, toSec], oldest first. */
export async function getOutgoingSolTransfers(
  wallet: string,
  fromSec: number,
  toSec: number,
  opts: HeliusOptions = {},
): Promise<SolTransfersResult> {
  const from = Math.floor(fromSec);
  const to = Math.floor(toSec);
  if (from > to) return { transfers: [], truncated: false, coveredToSec: to };
  // 3 pages hold 300 transfers: far more than a person sends in two days, and a bound on what one search spends.
  const maxPages = Math.max(1, opts.maxPages ?? 3);
  const load = () => readPages(wallet, from, to, maxPages, opts.fetch ?? ((input, init) => fetch(input, init)), opts.rpcUrl ?? historyRpcUrl());
  // A window that ended hours ago no longer changes: the same search again costs nothing for a while.
  const ttl = to < Math.floor(Date.now() / 1000) - 2 * 3600 ? 6 * HOUR : MINUTE;
  return cached(opts.cache, `helius:sol-out:${wallet}:${from}:${to}:${maxPages}`, ttl, load);
}

async function readPages(
  wallet: string,
  from: number,
  to: number,
  maxPages: number,
  fetchFn: FetchLike,
  url: string,
): Promise<SolTransfersResult> {
  const transfers: SolTransfer[] = [];
  const seen = new Set<string>();
  let token: string | null = null;
  let pages = 0;
  do {
    const body: RpcBody = await fetchJson<RpcBody>(fetchFn, url, {
      method: "POST",
      timeoutMs: 20_000,
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "getTransfersByAddress",
        params: [
          wallet,
          {
            direction: "out",
            mint: NATIVE_SOL_PSEUDO_MINT,
            solMode: "separate",
            filters: { blockTime: { gte: from, lte: to } },
            limit: PAGE_SIZE,
            sortOrder: "asc",
            ...(token ? { paginationToken: token } : {}),
          },
        ],
      },
    });
    if (body.error) throw new HeliusRpcError(typeof body.error.code === "number" ? body.error.code : 0);
    for (const row of body.result?.data ?? []) {
      const t = parseRow(row);
      if (t && t.from === wallet && !seen.has(t.key)) {
        seen.add(t.key);
        transfers.push(t);
      }
    }
    const next = body.result?.paginationToken;
    token = typeof next === "string" && next.length > 0 ? next : null;
    pages++;
  } while (token !== null && pages < maxPages);
  transfers.sort((a, b) => a.timeMs - b.timeMs);
  if (token === null) return { transfers, truncated: false, coveredToSec: to };
  if (transfers.length === 0) return { transfers, truncated: true, coveredToSec: from - 1 };
  const newestSec = Math.floor(transfers[transfers.length - 1]!.timeMs / 1000);
  return {
    transfers: transfers.filter((t) => Math.floor(t.timeMs / 1000) < newestSec),
    truncated: true,
    coveredToSec: newestSec - 1,
  };
}

function parseRow(row: RpcRow): SolTransfer | null {
  if (row.mint !== NATIVE_SOL_PSEUDO_MINT) return null;
  // Only base58: anything else could break the explorer link or the text the wallet signs.
  const signature = typeof row.signature === "string" && BASE58_TEXT.test(row.signature) ? row.signature : "";
  const blockTime = typeof row.blockTime === "number" ? row.blockTime : NaN;
  const from = typeof row.fromUserAccount === "string" && BASE58_TEXT.test(row.fromUserAccount) ? row.fromUserAccount : "";
  const to = typeof row.toUserAccount === "string" && BASE58_TEXT.test(row.toUserAccount) ? row.toUserAccount : "";
  const decimals = typeof row.decimals === "number" ? row.decimals : 9;
  let amount = typeof row.amount === "string" && /^\d+$/.test(row.amount) ? Number(row.amount) / 10 ** decimals : NaN;
  if (!Number.isFinite(amount)) amount = Number(row.uiAmount);
  if (!signature || !Number.isFinite(blockTime) || !from || !Number.isFinite(amount) || amount < 0) return null;
  const position = [row.transactionIdx, row.instructionIdx, row.innerInstructionIdx].map((v) => (typeof v === "number" ? v : "")).join(".");
  return {
    signature,
    timeMs: blockTime * 1000,
    from,
    to,
    amount: decimals === 9 ? Math.round(amount * LAMPORTS_PER_SOL) / LAMPORTS_PER_SOL : amount,
    key: `${signature}:${position}:${to}:${amount}`,
  };
}
