/**
 * For tests: filed proofs (costsnap_proofs rows) with real CostSnap texts. Wallets, signatures, hashes, merchants and
 * amounts are made up.
 */

import { attestationText } from "@/lib/attestation";
import type { ProofRow } from "@/lib/proof-index";
import { SAMPLE } from "@/lib/sample";

export const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
export const OTHER_WALLET = "Bx7Wd9F4h2Kq8zLmN3pR5tV6yA1cE2gH4jK6mP8qS9u";
export const PAYMENT = "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU";

/** A made-up proof signature, 88 base58 characters, different for each n. */
export function signatureOf(n: number): string {
  const digits = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const tail = String(n)
    .split("")
    .map((d) => digits[Number(d) + 10])
    .join("");
  return `Proof${tail}`.padEnd(88, "x");
}

export interface ProofOptions {
  signer?: string;
  receiptHash?: string;
  sample?: boolean;
  merchant?: string | null;
  amount?: number;
  currency?: string;
  date?: string;
  time?: string | null;
  writtenAt?: string;
  telegramSentAt?: string | null;
}

export function proofTextOf(o: ProofOptions = {}): string {
  const signer = o.signer ?? WALLET;
  const currency = o.currency ?? "EUR";
  return attestationText({
    signer,
    receiptHash: o.receiptHash ?? (o.sample ? SAMPLE.receiptHash : "ab".repeat(32)),
    receipt: { amount: o.amount ?? 12.4, currency, date: o.date ?? "2026-12-12", time: o.time === undefined ? "10:00" : o.time, timeZone: "Europe/Lisbon" },
    payment: { signature: PAYMENT, payer: o.sample ? SAMPLE.payer : signer, amount: 13.3, symbol: "USDC", time: "2026-12-12T10:02:07Z" },
    rate: { fiat: 0.92, currency, usd: 0.9999, granularity: "5m", at: "2026-12-12T10:00:00Z", source: "CoinGecko 5-minute price" },
    fx: { usdToFiat: 0.92, at: "2026-12-12T10:00:00Z", source: "CoinGecko" },
    value: 12.24,
    sample: o.sample ?? false,
    issuedAt: "2026-12-12T10:05:00Z",
  });
}

export function proofRowOf(signature: string, o: ProofOptions = {}): ProofRow {
  const receiptHash = o.receiptHash ?? (o.sample ? SAMPLE.receiptHash : "ab".repeat(32));
  return {
    signature,
    signer: o.signer ?? WALLET,
    receipt_sha256: receiptHash,
    payment_signature: PAYMENT,
    sample: o.sample ?? false,
    network: "mainnet",
    text: proofTextOf({ ...o, receiptHash }),
    fields: o.merchant === undefined ? { merchant: "Café Lisboa" } : o.merchant === null ? null : { merchant: o.merchant },
    valuation: null,
    written_at: o.writtenAt ?? "2026-12-12T10:06:00+00:00",
    telegram_sent_at: o.telegramSentAt ?? null,
  };
}
