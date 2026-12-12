/**
 * Outgoing payments of a wallet in a time window: USDC and USDT from CoinGecko wallet transfers (one call
 * per token), native SOL from Helius. Movements of one token inside one transaction add up to one payment
 * (a payment split into a price and a fee is one payment); transfers back to the wallet itself and dust
 * are left out.
 */

import type { Payment } from "./contract";
import type { CoinGeckoClient, WalletTransfer } from "./coingecko";
import { paymentExplorerUrl } from "./env";
import type { SolTransfersResult } from "./helius";
import { SOL, SPL_TOKENS, tokenRef, type SupportedToken } from "./tokens";

export interface PaymentsDeps {
  coingecko: Pick<CoinGeckoClient, "walletTransfers">;
  /** Native SOL sent from the wallet, e.g. getOutgoingSolTransfers. */
  solTransfers: (wallet: string, fromSec: number, toSec: number) => Promise<SolTransfersResult>;
  /** Explorer link for a payment; defaults to paymentExplorerUrl (mainnet). */
  explorerUrl?: (signature: string) => string;
}

/** Whole seconds, both ends included. */
export interface SecondsRange {
  fromSec: number;
  toSec: number;
}

export interface PaymentSearch {
  /** Oldest first. At most one entry per transaction and token. */
  payments: Payment[];
  /** True when page caps stopped a read: the list may miss payments in `gaps`. */
  truncated: boolean;
  /** Parts of the window that were not read completely (for some token); empty when nothing was missed. */
  gaps: SecondsRange[];
}

export interface PaymentSearchOptions {
  /**
   * End of the part of the window that matters most (e.g. a few hours after the receipt time). CoinGecko
   * returns transfers newest first, so when a busy wallet hits the page cap that part is read again on
   * its own instead of being lost.
   */
  priorityToSec?: number;
  /** Tokens to read; all of them when absent. Native SOL is read only when SOL is listed. */
  tokens?: readonly SupportedToken[];
}

interface Movement {
  signature: string;
  timeMs: number;
  token: SupportedToken;
  amount: number;
  to: string;
}

export async function findOutgoingPayments(
  wallet: string,
  fromSec: number,
  toSec: number,
  deps: PaymentsDeps,
  opts: PaymentSearchOptions = {},
): Promise<PaymentSearch> {
  const from = Math.floor(fromSec);
  const to = Math.floor(toSec);
  if (from >= to) return { payments: [], truncated: false, gaps: [] };

  const wanted = (token: SupportedToken) => !opts.tokens || opts.tokens.some((t) => t.symbol === token.symbol);
  const splTokens = SPL_TOKENS.filter(wanted);
  const [sol, ...spl] = await Promise.all([
    wanted(SOL) ? deps.solTransfers(wallet, from, to) : Promise.resolve<SolTransfersResult>({ transfers: [], truncated: false, coveredToSec: to }),
    ...splTokens.map((token) => splTransfers(wallet, token, from, to, deps, opts.priorityToSec)),
  ]);

  const movements: Movement[] = [];
  for (const t of sol.transfers) {
    movements.push({ signature: t.signature, timeMs: t.timeMs, token: SOL, amount: t.amount, to: t.to });
  }
  for (const [i, result] of spl.entries()) {
    const token = splTokens[i]!;
    for (const t of result.transfers) {
      if (t.direction !== "out" || t.tokenAddress !== token.mint || (t.from && t.from !== wallet)) continue;
      movements.push({ signature: t.signature, timeMs: t.timeMs, token, amount: t.amount, to: t.to });
    }
  }

  const explorerUrl = deps.explorerUrl ?? paymentExplorerUrl;
  const payments = toPayments(wallet, movements, from * 1000, to * 1000, explorerUrl);
  const window = { fromSec: from, toSec: to };
  const gaps = [
    ...uncovered(window, [{ fromSec: from, toSec: sol.coveredToSec }]),
    ...spl.flatMap((r) => uncovered(window, r.covered)),
  ];
  return { payments, truncated: gaps.length > 0, gaps };
}

async function splTransfers(
  wallet: string,
  token: SupportedToken,
  from: number,
  to: number,
  deps: PaymentsDeps,
  priorityToSec: number | undefined,
): Promise<{ transfers: WalletTransfer[]; covered: SecondsRange[] }> {
  const mint = token.mint!;
  const all = await deps.coingecko.walletTransfers({ wallet, fromSec: from, toSec: to, direction: "out", token: mint });
  const covered = [{ fromSec: all.coveredFromSec, toSec: to }];
  if (!all.truncated || priorityToSec === undefined || priorityToSec <= from || priorityToSec >= to) {
    return { transfers: all.transfers, covered };
  }
  const nearTo = Math.floor(priorityToSec);
  const near = await deps.coingecko.walletTransfers({ wallet, fromSec: from, toSec: nearTo, direction: "out", token: mint });
  const seen = new Set(all.transfers.map((t) => t.id));
  return {
    transfers: [...all.transfers, ...near.transfers.filter((t) => !seen.has(t.id))],
    covered: [...covered, { fromSec: near.coveredFromSec, toSec: nearTo }],
  };
}

/** The parts of `window` outside every covered range. */
export function uncovered(window: SecondsRange, covered: SecondsRange[]): SecondsRange[] {
  let gaps = [window];
  for (const c of covered) {
    if (c.fromSec > c.toSec) continue;
    gaps = gaps.flatMap((g) =>
      [
        { fromSec: g.fromSec, toSec: Math.min(g.toSec, c.fromSec - 1) },
        { fromSec: Math.max(g.fromSec, c.toSec + 1), toSec: g.toSec },
      ].filter((part) => part.fromSec <= part.toSec),
    );
  }
  return gaps;
}

/** Movements to payments: one per transaction and token, summed, without self-transfers and dust. */
function toPayments(
  wallet: string,
  movements: Movement[],
  fromMs: number,
  toMs: number,
  explorerUrl: (signature: string) => string,
): Payment[] {
  const groups = new Map<string, { first: Movement; total: number; largest: Movement }>();
  for (const m of movements) {
    if (m.to === wallet || !(m.amount > 0) || m.timeMs < fromMs || m.timeMs > toMs) continue;
    const key = `${m.signature}:${m.token.symbol}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { first: m, total: m.amount, largest: m });
    else {
      g.total += m.amount;
      if (m.amount > g.largest.amount) g.largest = m;
    }
  }
  const payments: Payment[] = [];
  for (const { first, total, largest } of groups.values()) {
    const amount = Number(total.toFixed(first.token.decimals));
    if (amount < first.token.minAmount) continue;
    payments.push({
      signature: first.signature,
      time: new Date(first.timeMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
      token: tokenRef(first.token),
      amount,
      to: largest.to,
      explorerUrl: explorerUrl(first.signature),
    });
  }
  return payments.sort((a, b) => Date.parse(a.time) - Date.parse(b.time) || a.signature.localeCompare(b.signature));
}
