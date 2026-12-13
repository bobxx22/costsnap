/**
 * Independent check of the payment a proof names: it exists on chain, succeeded, the payer signed it, it
 * left at the stated time, and the stated amount of the token left the payer.
 *
 * Also, for a payment the person names by its signature: every supported token that left the payer in one
 * transaction, with the same balance arithmetic (SOL: the payer's balance change less the fee it paid; SPL: the
 * payer's token balances before minus after).
 */

import type { createSolanaRpc, Signature } from "@solana/kit";
import { SOL, SPL_TOKENS, type SupportedToken } from "./tokens";

type Rpc = ReturnType<typeof createSolanaRpc>;

export interface PaymentCheck {
  found: boolean;
  succeeded: boolean;
  payerSigned: boolean;
  /** ISO UTC block time, or null. */
  blockTime: string | null;
  /** Amount of the token that left the payer in this transaction (fee excluded for SOL), or null. */
  amountOut: number | null;
}

const MINTS: Record<string, string | null> = {
  USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  USDT: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  SOL: null,
  SKR: "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3",
};

interface TokenBalance {
  owner?: string;
  mint: string;
  uiTokenAmount: { uiAmountString?: string; amount: string; decimals: number };
}

export async function checkPayment(rpc: Rpc, signature: string, payer: string, symbol: string): Promise<PaymentCheck> {
  const tx = (await rpc
    .getTransaction(signature as Signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" })
    .send()) as unknown as {
    blockTime: bigint | null;
    meta: {
      err: unknown;
      fee: bigint;
      preBalances: bigint[];
      postBalances: bigint[];
      preTokenBalances?: TokenBalance[];
      postTokenBalances?: TokenBalance[];
      loadedAddresses?: { writable: string[]; readonly: string[] };
    } | null;
    transaction: { message: { accountKeys: string[]; header: { numRequiredSignatures: number } } };
  } | null;
  if (!tx) return { found: false, succeeded: false, payerSigned: false, blockTime: null, amountOut: null };
  const keys = tx.transaction.message.accountKeys;
  const signers = keys.slice(0, tx.transaction.message.header.numRequiredSignatures);
  const result: PaymentCheck = {
    found: true,
    succeeded: !tx.meta?.err,
    payerSigned: signers.includes(payer),
    blockTime: tx.blockTime !== null ? new Date(Number(tx.blockTime) * 1000).toISOString() : null,
    amountOut: null,
  };
  const meta = tx.meta;
  if (!meta) return result;
  const mint = MINTS[symbol.toUpperCase()];
  if (mint === undefined) return result;
  if (mint === null) {
    const i = keys.indexOf(payer);
    if (i >= 0) {
      const delta = Number(meta.preBalances[i]! - meta.postBalances[i]!);
      const fee = i === 0 ? Number(meta.fee) : 0;
      result.amountOut = Math.max(0, delta - fee) / 1e9;
    }
    return result;
  }
  const sum = (list: TokenBalance[] | undefined) =>
    (list ?? [])
      .filter((b) => b.owner === payer && b.mint === mint)
      .reduce((acc, b) => acc + Number(b.uiTokenAmount.amount) / 10 ** b.uiTokenAmount.decimals, 0);
  result.amountOut = Math.max(0, sum(meta.preTokenBalances) - sum(meta.postTokenBalances));
  return result;
}

/* ---------- One transaction, for a payment named by its signature ---------- */

export interface TxTokenBalance {
  accountIndex: number;
  mint: string;
  /** The wallet that owns the token account; null when the node does not say. */
  owner: string | null;
  /** Raw amount, an integer in the token's smallest unit. */
  amount: bigint;
  decimals: number;
}

/** What one transaction did to balances, as the node reports it (jsonParsed, all account keys in order). */
export interface PaymentTransaction {
  /** Unix seconds, or null when the node has no time for the block (before October 2020). */
  blockTime: number | null;
  failed: boolean;
  /** Fee in lamports, paid by the first account. */
  fee: bigint;
  /** Every account of the transaction in order, the ones loaded from lookup tables included. */
  accountKeys: string[];
  preBalances: bigint[];
  postBalances: bigint[];
  preTokenBalances: TxTokenBalance[];
  postTokenBalances: TxTokenBalance[];
}

interface ParsedTokenBalance {
  accountIndex?: unknown;
  mint?: unknown;
  owner?: unknown;
  uiTokenAmount?: { amount?: unknown; decimals?: unknown };
}

const toBigInt = (v: unknown): bigint => {
  try {
    return typeof v === "bigint" ? v : typeof v === "number" || typeof v === "string" ? BigInt(v) : 0n;
  } catch {
    return 0n;
  }
};

function tokenBalances(list: unknown): TxTokenBalance[] {
  if (!Array.isArray(list)) return [];
  return (list as ParsedTokenBalance[])
    .filter((b) => typeof b?.mint === "string" && /^\d+$/.test(String(b.uiTokenAmount?.amount ?? "")))
    .map((b) => ({
      accountIndex: Number(b.accountIndex),
      mint: b.mint as string,
      owner: typeof b.owner === "string" ? b.owner : null,
      amount: BigInt(String(b.uiTokenAmount!.amount)),
      decimals: Number(b.uiTokenAmount?.decimals ?? 0),
    }));
}

/** One confirmed mainnet transaction with its balance changes, or null when the node does not know it. */
export async function readPaymentTransaction(rpc: Rpc, signature: string): Promise<PaymentTransaction | null> {
  const tx = (await rpc
    .getTransaction(signature as Signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" })
    .send({ abortSignal: AbortSignal.timeout(10_000) })) as unknown as {
    blockTime: bigint | number | null;
    meta: {
      err: unknown;
      fee: bigint | number;
      preBalances: Array<bigint | number>;
      postBalances: Array<bigint | number>;
      preTokenBalances?: unknown;
      postTokenBalances?: unknown;
    } | null;
    transaction: { message: { accountKeys: Array<{ pubkey: string } | string> } };
  } | null;
  if (!tx) return null;
  return {
    blockTime: tx.blockTime === null || tx.blockTime === undefined ? null : Number(tx.blockTime),
    failed: !tx.meta || Boolean(tx.meta.err),
    fee: toBigInt(tx.meta?.fee),
    accountKeys: tx.transaction.message.accountKeys.map((k) => (typeof k === "string" ? k : k.pubkey)),
    preBalances: (tx.meta?.preBalances ?? []).map(toBigInt),
    postBalances: (tx.meta?.postBalances ?? []).map(toBigInt),
    preTokenBalances: tokenBalances(tx.meta?.preTokenBalances),
    postTokenBalances: tokenBalances(tx.meta?.postTokenBalances),
  };
}

export interface TokenOutflow {
  token: SupportedToken;
  /** Amount that left the payer, in whole tokens (for SOL, without the fee the payer paid). */
  amount: number;
  /** The account whose balance of the token went up the most (for SPL tokens, the owner); "" when none did. */
  to: string;
}

/** Every supported token whose balance went down for `payer` in the transaction. */
export function tokensLeft(tx: PaymentTransaction, payer: string): TokenOutflow[] {
  const out: TokenOutflow[] = [];
  const i = tx.accountKeys.indexOf(payer);
  if (i >= 0) {
    const sent = (tx.preBalances[i] ?? 0n) - (tx.postBalances[i] ?? 0n) - (i === 0 ? tx.fee : 0n);
    if (sent > 0n) {
      let to = "";
      let most = 0n;
      tx.accountKeys.forEach((key, j) => {
        const gained = (tx.postBalances[j] ?? 0n) - (tx.preBalances[j] ?? 0n);
        if (j !== i && gained > most) {
          most = gained;
          to = key;
        }
      });
      out.push({ token: SOL, amount: Number(sent) / 1e9, to });
    }
  }
  for (const token of SPL_TOKENS) {
    const change = new Map<string, bigint>();
    let decimals = token.decimals;
    for (const [list, sign] of [
      [tx.preTokenBalances, -1n],
      [tx.postTokenBalances, 1n],
    ] as const) {
      for (const b of list) {
        if (b.mint !== token.mint || b.owner === null) continue;
        decimals = b.decimals;
        change.set(b.owner, (change.get(b.owner) ?? 0n) + sign * b.amount);
      }
    }
    const sent = -(change.get(payer) ?? 0n);
    if (sent <= 0n) continue;
    let to = "";
    let most = 0n;
    for (const [owner, delta] of change) {
      if (owner !== payer && delta > most) {
        most = delta;
        to = owner;
      }
    }
    out.push({ token, amount: Number(sent) / 10 ** decimals, to });
  }
  return out;
}
