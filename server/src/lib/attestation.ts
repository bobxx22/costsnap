/**
 * The attestation text: what the wallet signs and what goes into the Solana memo, byte for byte.
 * Plain lines a person can read in the wallet's signing sheet and on an explorer, and that the proof
 * page parses back. The receipt photo never appears: only its SHA-256.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { ADDRESS, BASE58_TEXT } from "./base58";
import type { Granularity } from "./contract";

export const ATTESTATION_HEADER = "CostSnap proof v1";

export interface AttestationFields {
  /** Wallet that signs the text. */
  signer: string;
  /** SHA-256 of the receipt file, 64 lowercase hex characters. */
  receiptHash: string;
  receipt: { amount: number; currency: string; date: string; time: string | null; timeZone: string };
  payment: {
    signature: string;
    /** Wallet the payment left. Differs from the signer only on the sample. */
    payer: string;
    amount: number;
    symbol: string;
    /** Block time, ISO 8601 UTC. */
    time: string;
  };
  rate: {
    fiat: number;
    currency: string;
    usd: number;
    granularity: Granularity;
    /** The data point used, ISO 8601 UTC. */
    at: string;
    source: string;
  };
  /** USD to the receipt currency; null when the receipt is in USD. */
  fx: { usdToFiat: number; at: string; source: string } | null;
  /** payment.amount x rate.fiat, in the receipt currency. */
  value: number;
  /** The judge path: a SAMPLE receipt matched to a public payment the signer did not make. */
  sample: boolean;
  /** When the server prepared the text, ISO 8601 UTC without milliseconds. */
  issuedAt: string;
}

/**
 * Decimals for money in a currency: two, or three for the currencies that print three (KWD, BHD, OMR, ...),
 * so a receipt's total is written as printed. Currencies without minor units still get two.
 */
export function fiatDecimals(currency: string): number {
  try {
    const digits = new Intl.NumberFormat("en", { style: "currency", currency: currency.toUpperCase() }).resolvedOptions()
      .maximumFractionDigits;
    return typeof digits === "number" && digits > 2 ? Math.min(digits, 3) : 2;
  } catch {
    return 2;
  }
}

/** Money in the receipt currency, with the currency's decimals. */
export function formatFiat(value: number, currency: string): string {
  return value.toFixed(fiatDecimals(currency));
}

/** Rounds money to the currency's decimals. */
export function roundFiat(value: number, currency: string): number {
  return Number(formatFiat(value, currency));
}

/** A token amount without float noise or exponent notation, up to 9 decimals. */
export function formatToken(value: number): string {
  return trimZeros(value.toFixed(9));
}

/** A price with enough decimals for small and large values alike. */
export function formatPrice(value: number): string {
  if (value >= 1000) return trimZeros(value.toFixed(2));
  if (value >= 1) return trimZeros(value.toFixed(4));
  return trimZeros(value.toFixed(6));
}

function trimZeros(s: string): string {
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

/** ISO 8601 UTC with seconds and no milliseconds, e.g. 2026-12-10T19:17:42Z. */
export function isoSeconds(input: string | number | Date): string {
  return new Date(input).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * The text for the fields. Throws when a field would not read back as itself: a wallet or payment that is not
 * base58, or a line break inside a field, which could add a line of its own to what the wallet signs.
 */
export function attestationText(f: AttestationFields): string {
  if (!ADDRESS.test(f.signer) || !ADDRESS.test(f.payment.payer) || !BASE58_TEXT.test(f.payment.signature)) {
    throw new Error("Attestation: the signer, payer or payment is not base58");
  }
  const cur = f.receipt.currency.toUpperCase();
  const lines = [
    ATTESTATION_HEADER,
    `signer: ${f.signer}`,
    `receipt sha256: ${f.receiptHash.toLowerCase()}`,
    `receipt total: ${formatFiat(f.receipt.amount, cur)} ${cur} on ${f.receipt.date} ${f.receipt.time ?? "--:--"} ${f.receipt.timeZone}`,
    `payment: ${f.payment.signature}`,
    `paid: ${formatToken(f.payment.amount)} ${f.payment.symbol} at ${isoSeconds(f.payment.time)}`,
    `rate: 1 ${f.payment.symbol} = ${formatPrice(f.rate.fiat)} ${cur} = ${formatPrice(f.rate.usd)} USD, ${f.rate.granularity} price at ${isoSeconds(f.rate.at)}, ${f.rate.source}`,
  ];
  if (f.fx) lines.push(`fx: 1 USD = ${formatPrice(f.fx.usdToFiat)} ${cur}, ${f.fx.source} at ${isoSeconds(f.fx.at)}`);
  lines.push(`value: ${formatFiat(f.value, cur)} ${cur}`);
  if (f.sample) lines.push(`sample: demo receipt; public payment by ${f.payment.payer}, not by the signer`);
  lines.push(`issued: ${isoSeconds(f.issuedAt)}`);
  if (lines.some((line) => /[\r\n]/.test(line))) throw new Error("Attestation: a field holds a line break");
  return lines.join("\n");
}

export interface ParsedAttestation {
  signer: string;
  receiptHash: string;
  receiptTotal: { amount: number; currency: string };
  receiptTime: { date: string; time: string | null; timeZone: string };
  payment: string;
  paid: { amount: number; symbol: string; time: string };
  rate: { fiat: number; currency: string; usd: number; granularity: Granularity; at: string; source: string };
  fx: { usdToFiat: number; currency: string; source: string; at: string } | null;
  value: { amount: number; currency: string };
  sample: { payer: string } | null;
  issuedAt: string;
}

const GRANULARITIES: Granularity[] = ["1m", "5m", "hourly", "daily"];

const KEYS = ["signer", "receipt sha256", "receipt total", "payment", "paid", "rate", "fx", "value", "sample", "issued"];

/**
 * Reads a text written by attestationText. Returns null for anything else, including a text that names a key
 * twice or whose wallets and payment are not base58 (anyone can write a memo in this format).
 */
export function parseAttestationText(text: string): ParsedAttestation | null {
  const lines = text.split("\n");
  if (lines[0] !== ATTESTATION_HEADER) return null;
  if (KEYS.some((key) => lines.filter((l) => l.startsWith(`${key}: `)).length > 1)) return null;
  const field = (key: string) => {
    const line = lines.find((l) => l.startsWith(`${key}: `));
    return line ? line.slice(key.length + 2) : null;
  };
  try {
    const signer = field("signer");
    const receiptHash = field("receipt sha256");
    const total = /^(\d+\.\d{2,3}) ([A-Z]{3}) on (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}|--:--) (\S+)$/.exec(field("receipt total") ?? "");
    const payment = field("payment");
    const paid = /^([\d.]+) (\S+) at (\S+)$/.exec(field("paid") ?? "");
    const rate = /^1 (\S+) = ([\d.]+) ([A-Z]{3}) = ([\d.]+) USD, (\S+) price at (\S+), (.+)$/.exec(field("rate") ?? "");
    const fxLine = field("fx");
    const fx = fxLine ? /^1 USD = ([\d.]+) ([A-Z]{3}), (.+) at (\S+)$/.exec(fxLine) : null;
    const value = /^(\d+\.\d{2,3}) ([A-Z]{3})$/.exec(field("value") ?? "");
    const sampleLine = field("sample");
    const sample = sampleLine ? /public payment by (\S+?),/.exec(sampleLine) : null;
    const issuedAt = field("issued");
    if (!signer || !receiptHash || !/^[0-9a-f]{64}$/.test(receiptHash) || !total || !payment || !paid || !rate || !value || !issuedAt) {
      return null;
    }
    if (fxLine && !fx) return null;
    if (sampleLine && !sample) return null;
    if (!ADDRESS.test(signer) || !BASE58_TEXT.test(payment) || (sample && !ADDRESS.test(sample[1]!))) return null;
    const granularity = rate[5] as Granularity;
    if (!GRANULARITIES.includes(granularity)) return null;
    return {
      signer,
      receiptHash,
      receiptTotal: { amount: Number(total[1]), currency: total[2]! },
      receiptTime: { date: total[3]!, time: total[4] === "--:--" ? null : total[4]!, timeZone: total[5]! },
      payment,
      paid: { amount: Number(paid[1]), symbol: paid[2]!, time: paid[3]! },
      rate: {
        fiat: Number(rate[2]),
        currency: rate[3]!,
        usd: Number(rate[4]),
        granularity,
        at: rate[6]!,
        source: rate[7]!,
      },
      fx: fx ? { usdToFiat: Number(fx[1]), currency: fx[2]!, source: fx[3]!, at: fx[4]! } : null,
      value: { amount: Number(value[1]), currency: value[2]! },
      sample: sample ? { payer: sample[1]! } : null,
      issuedAt,
    };
  } catch {
    return null;
  }
}

/**
 * The server's seal over a text it prepared, so /api/attest only ever writes texts this server built
 * (the sponsor pays for every proof). The key is derived from the sponsor secret: no extra variable.
 */
export function sealText(text: string, sponsorSecret: string): string {
  const key = createHash("sha256").update(`costsnap attestation seal v1\n${sponsorSecret}`).digest();
  return createHmac("sha256", key).update(text, "utf8").digest("base64url");
}

export function sealMatches(text: string, token: string, sponsorSecret: string): boolean {
  const expected = Buffer.from(sealText(text, sponsorSecret));
  const given = Buffer.from(token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** How long a prepared text may wait for the wallet's signature. */
export const ATTESTATION_TTL_MS = 30 * 60_000;
