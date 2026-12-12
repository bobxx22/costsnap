/**
 * Independent check of the payment a proof names: it exists on chain, succeeded, the payer signed it, it
 * left at the stated time, and the stated amount of the token left the payer.
 */

import type { createSolanaRpc, Signature } from "@solana/kit";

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
