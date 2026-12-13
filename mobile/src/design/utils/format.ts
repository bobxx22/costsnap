/**
 * Pure formatting helpers for Thermal Seal screens and components.
 * Zero network, storage, or side effects.
 */

import type { Granularity, ReceiptFields } from "../contract";

/** Format a fiat number with grouping separators and 2 decimals (always safe for NaN/null). */
export function formatFiatNumber(value: number, fractionDigits = 2): string {
  if (!Number.isFinite(value)) return "0.00";
  try {
    return new Intl.NumberFormat("en-US", {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(value);
  } catch {
    return value.toFixed(fractionDigits);
  }
}

/** ISO 4217 currencies printed with three decimals (the server's proof text uses the same). */
const THREE_DECIMALS = new Set(["BHD", "JOD", "KWD", "LYD", "OMR", "TND"]);

/** Decimals a currency's amounts are shown with: three where receipts print three, otherwise two. */
export function fiatDecimals(currency: string): number {
  return THREE_DECIMALS.has(currency.trim().toUpperCase()) ? 3 : 2;
}

/** Format a fiat amount with its currency code strictly adjacent. */
export function formatFiat(value: number, currency: string, fractionDigits = fiatDecimals(currency)): string {
  const code = currency.trim().toUpperCase() || "USD";
  return `${formatFiatNumber(value, fractionDigits)} ${code}`;
}

/** Format a signed fiat difference, e.g. "-0.91 UAH" or "+15.29 UAH". */
export function formatSignedFiat(diff: number, currency: string): string {
  if (!Number.isFinite(diff)) return `0.00 ${currency.trim().toUpperCase()}`;
  const sign = diff > 0 ? "+" : diff < 0 ? "-" : "";
  return `${sign}${formatFiat(Math.abs(diff), currency)}`;
}

/** Format crypto token amounts cleanly without scientific notation or trailing noise. */
export function formatTokenAmount(amount: number, symbol: string): string {
  if (!Number.isFinite(amount)) return `0 ${symbol}`;
  const abs = Math.abs(amount);
  const maxFrac = abs === 0 ? 2 : abs < 0.01 ? 6 : abs < 1 ? 4 : 2;
  const minFrac = abs >= 1 ? 2 : 0;
  let formatted: string;
  try {
    formatted = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: minFrac,
      maximumFractionDigits: maxFrac,
    }).format(amount);
  } catch {
    formatted = amount.toFixed(maxFrac);
  }
  return `${formatted} ${symbol.trim()}`;
}

/** Format exchange rate price per 1 token in fiat currency. */
export function formatRatePrice(price: number): string {
  if (!Number.isFinite(price)) return "0.00";
  const abs = Math.abs(price);
  const digits = abs < 0.1 ? 4 : abs < 10 ? 3 : 2;
  return formatFiatNumber(price, digits);
}

/** Middle-truncate Solana addresses, transaction signatures, and SHA-256 hashes. */
export function shortenMiddle(value: string, head = 4, tail = 4): string {
  const clean = value.trim();
  if (clean.length <= head + tail + 1) return clean;
  return `${clean.slice(0, head)}…${clean.slice(-tail)}`;
}

/** Whole count with grouping separators, e.g. 123456 -> "123,456" (0 for anything that is not a number). */
export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const whole = Math.max(0, Math.round(value));
  try {
    return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(whole);
  } catch {
    return String(whole);
  }
}

/** "1 proof", "12 proofs", "1,204 proofs". */
export function formatProofCount(value: number): string {
  return `${formatCount(value)} ${Math.round(value) === 1 ? "proof" : "proofs"}`;
}

/** A Solana transaction signature as pasted: 64 to 90 base58 characters (no 0, O, I or l), spaces around ignored. */
export function isTransactionSignature(value: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(value.trim());
}

/** A loose shape check of an email address (name, @, a domain with a dot, no spaces), only for a hint. */
export function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/** Human-readable granularity text — never implies higher precision than the bucket. */
export function granularityLabel(granularity: Granularity): string {
  switch (granularity) {
    case "1m":
      return "1-minute price";
    case "5m":
      return "5-minute price";
    case "hourly":
      return "Hourly price";
    case "daily":
      return "Daily price";
  }
}

export function granularityShort(granularity: Granularity): string {
  switch (granularity) {
    case "1m":
      return "1m price";
    case "5m":
      return "5m price";
    case "hourly":
      return "Hourly";
    case "daily":
      return "Daily";
  }
}

/** Friendly city/zone label from IANA zone, e.g. "Europe/Kyiv" -> "Kyiv". */
export function formatZoneCity(timeZone: string): string {
  if (!timeZone) return "local time";
  const parts = timeZone.split("/");
  const city = parts[parts.length - 1] ?? timeZone;
  return city.replace(/_/g, " ");
}

/** Format an ISO 8601 UTC timestamp into local time in a target IANA zone, e.g. "21:15 Kyiv". */
export function formatIsoTimeInZone(iso: string, timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    const time = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: timeZone || "UTC",
    }).format(date);
    const city = timeZone ? formatZoneCity(timeZone) : "UTC";
    return `${time} ${city}`;
  } catch {
    const hh = String(date.getUTCHours()).padStart(2, "0");
    const mm = String(date.getUTCMinutes()).padStart(2, "0");
    return `${hh}:${mm} UTC`;
  }
}

/** Format YYYY-MM-DD or ISO string into readable date, e.g. "10 Dec 2026". */
export function formatReadableDate(input: string): string {
  const safe = input.length === 10 ? `${input}T12:00:00Z` : input;
  const date = new Date(safe);
  if (Number.isNaN(date.getTime())) return input;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(date);
  } catch {
    return input.slice(0, 10);
  }
}

/** Format ISO date + time concisely, e.g. "10 Dec, 21:17 Kyiv". */
export function formatIsoDateTime(iso: string, timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    const d = new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "short",
      timeZone: timeZone || "UTC",
    }).format(date);
    const t = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: timeZone || "UTC",
    }).format(date);
    const city = timeZone ? formatZoneCity(timeZone) : "UTC";
    return `${d}, ${t} ${city}`;
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

/**
 * Detect demo/sample receipts so the UI always displays an honest SAMPLE tag. Demo receipts are marked with the
 * word SAMPLE in capitals; a real merchant such as "Sample Coffee Roasters" is not one.
 */
export function isSampleReceipt(receipt: ReceiptFields): boolean {
  if (!receipt.merchant) return false;
  return /\bSAMPLE\b/.test(receipt.merchant);
}

/**
 * A typed total as a number: "1,234.50", "1.234,50", "1 234,50" and "1,234" all read as one thousand two hundred
 * and thirty-four. The last of two different separators is the decimal one; a separator used twice, or once before
 * exactly three digits, groups thousands (except in currencies with three decimals). NaN when it is not a number.
 */
export function parseAmountInput(text: string, currency = ""): number {
  const compact = text.replace(/[\s\u00a0\u202f'’]/g, "");
  if (compact === "") return NaN;
  if (!/^[0-9.,]+$/.test(compact)) return NaN;
  const lastDot = compact.lastIndexOf(".");
  const lastComma = compact.lastIndexOf(",");
  let normalized: string;
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? "." : ",";
    const grouping = decimal === "." ? "," : ".";
    const parts = compact.split(grouping).join("");
    if (parts.split(decimal).length > 2) return NaN;
    normalized = parts.replace(decimal, ".");
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? "." : ",";
    const pieces = compact.split(sep);
    const afterLast = pieces[pieces.length - 1] ?? "";
    const grouping =
      pieces.length > 2 || (afterLast.length === 3 && !THREE_DECIMALS.has(currency.trim().toUpperCase()));
    normalized = grouping ? pieces.join("") : pieces.join(".");
  } else {
    normalized = compact;
  }
  return Number(normalized);
}

/** Display merchant name cleanly with fallback when receipt had no venue printed. */
export function displayMerchant(merchant: string | null): string {
  const trimmed = merchant?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : "Receipt without merchant";
}

export type MatchTier = "strong" | "possible" | "low";

/** Convert numeric match score (0..1) into plain English per contract.ts — never show raw numbers. */
export function getMatchTier(score: number): { tier: MatchTier; label: string } {
  if (score >= 0.8) {
    return { tier: "strong", label: "Strong match" };
  }
  if (score >= 0.5) {
    return { tier: "possible", label: "Possible match" };
  }
  return { tier: "low", label: "Low match" };
}
