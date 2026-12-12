/**
 * How well a payment fits a receipt. Pure: no I/O, no clock.
 *
 * The amount decides and the time only ranks: a payment worth the receipt total at the rate nearest its time
 * scores high wherever it falls in the search window, and one made minutes after the receipt scores a bit
 * higher than one made a day later. A payment is suggested only when it clearly stands out: a wrong link
 * between a receipt and a payment is worse than none, so close calls are left to the user.
 */

import type { Granularity, MatchCandidate, Payment, ReceiptFields } from "./contract";
import { calendarDaysBetween, localDateOf, localTimeOf } from "./time";

/** Lowest score that may be preselected ("Strong match" in the UI). */
export const SUGGEST_MIN_SCORE = 0.8;
/** How far the best must lead the runner-up to be preselected. */
export const SUGGEST_MIN_LEAD = 0.15;
/** Candidates below this are not shown. */
export const KEEP_MIN_SCORE = 0.2;

/** Deviation within which an amount counts as the receipt's total (price noise, rounding). */
const EXACT = 0.005;
/** Two payments are "of a similar amount" when both are this close to the receipt... */
const SIMILAR_TO_RECEIPT = 0.03;
/** ...and this close to each other. */
const SIMILAR_TO_EACH_OTHER = 0.02;

export interface ScoreInput {
  receipt: ReceiptFields;
  /** The receipt's instant, UTC ms, or null when the receipt prints no time. */
  receiptAt: number | null;
  /** The receipt's local calendar day, UTC ms, [startMs, endMs). */
  localDay: { startMs: number; endMs: number };
  payment: Payment;
  /** payment.amount × rate.fiat, in the receipt currency. */
  value: number;
  /** Step of the price behind `value`, for the wording. */
  granularity: Granularity;
}

export interface ScoredPayment extends MatchCandidate {
  /** value / receipt.amount − 1: +0.018 means the payment was worth 1.8% more than the receipt says. */
  deviation: number;
  amountScore: number;
  timeScore: number;
  /** Payment time minus receipt time, ms; null when the receipt has no time. */
  offsetMs: number | null;
}

/** 1 for the receipt's total; a paid fee costs a little, a tip more, paying less than the total the most. */
export function amountScore(deviation: number): number {
  const d = deviation;
  const a = Math.abs(d);
  if (!Number.isFinite(d)) return 0;
  if (a <= EXACT) return 1;
  if (d > 0) {
    if (d <= 0.03) return 1 - (d - EXACT) * 6; // card or network fee: 1 → 0.85
    if (d <= 0.2) return 0.85 - ((d - 0.03) * 0.5) / 0.17; // tip or fee: 0.85 → 0.35
    if (d <= 0.4) return 0.35 - ((d - 0.2) * 0.35) / 0.2; // → 0
    return 0;
  }
  if (a <= 0.03) return 1 - (a - EXACT) * 10; // another rate, a discount: 1 → 0.75
  if (a <= 0.15) return 0.75 - (a - 0.03) * 5; // → 0.15
  if (a <= 0.3) return 0.15 - (a - 0.15); // → 0
  return 0;
}

/**
 * 1 from 10 minutes before to 20 minutes after the receipt time (tills print before or after the payment),
 * then down to 0.7 at 2 hours, 0.4 at a day, 0.25 at two days; earlier payments fall off faster.
 */
export function timeScore(offsetMinutes: number): number {
  const m = offsetMinutes;
  if (m >= -10 && m <= 20) return 1;
  if (m > 20) {
    if (m <= 120) return 1 - ((m - 20) * 0.3) / 100;
    if (m <= 1440) return 0.7 - ((m - 120) * 0.3) / 1320;
    if (m <= 2880) return 0.4 - ((m - 1440) * 0.15) / 1440;
    return 0.2;
  }
  if (m >= -60) return 1 - ((-10 - m) * 0.5) / 50;
  if (m >= -120) return 0.5 - ((-60 - m) * 0.2) / 60;
  return 0.2;
}

/** For a receipt without a time: by local calendar days from the receipt's date to the payment's. */
export function dayScore(days: number): number {
  if (days === 0) return 0.9;
  if (days === 1) return 0.4;
  if (days === -1) return 0.3;
  if (days === 2) return 0.25;
  return 0.2;
}

export function scorePayment(input: ScoreInput): ScoredPayment {
  const { receipt, receiptAt, payment, value } = input;
  const paidAt = Date.parse(payment.time);
  const deviation = value / receipt.amount - 1;
  const aScore = amountScore(deviation);

  let tScore: number;
  let offsetMs: number | null = null;
  let timeReason: string;
  if (receiptAt !== null) {
    offsetMs = paidAt - receiptAt;
    tScore = timeScore(offsetMs / 60_000);
    timeReason = describeOffset(offsetMs, paidAt, receipt);
  } else {
    const days = calendarDaysBetween(receipt.date, localDateOf(paidAt, receipt.timeZone));
    tScore = dayScore(days);
    timeReason = days === 0 ? "Same day as the receipt (no time printed)" : describeDays(days);
  }

  const score = round2(aScore * (0.6 + 0.4 * tScore));
  return {
    payment,
    score,
    reasons: [timeReason, describeAmount(deviation, input.granularity)],
    deviation,
    amountScore: aScore,
    timeScore: tScore,
    offsetMs,
  };
}

/**
 * The highest score any payment made in [fromMs, toMs] could reach, whatever its amount: a stand-in for
 * payments that were not read (page caps) or could not be priced. Rounded up.
 */
export function scoreCeiling(fromMs: number, toMs: number, receiptAt: number | null, receipt: ReceiptFields): number {
  let best: number;
  if (receiptAt !== null) {
    const a = (fromMs - receiptAt) / 60_000;
    const b = (toMs - receiptAt) / 60_000;
    best = a <= 20 && b >= -10 ? 1 : b < -10 ? timeScore(b) : timeScore(a);
  } else {
    const first = calendarDaysBetween(receipt.date, localDateOf(fromMs, receipt.timeZone));
    const last = calendarDaysBetween(receipt.date, localDateOf(toMs, receipt.timeZone));
    best = first <= 0 && last >= 0 ? dayScore(0) : last < 0 ? dayScore(last) : dayScore(first);
  }
  return Math.ceil((0.6 + 0.4 * best) * 100 - 1e-9) / 100;
}

export interface Ranking {
  /** Best first. */
  ranked: ScoredPayment[];
  /** Signature to preselect, or null when the user has to choose. */
  suggested: string | null;
}

export interface RankOptions {
  /** False never suggests. */
  allowSuggestion?: boolean;
  /**
   * The highest score a payment that could not be scored might have (see scoreCeiling). It counts as a
   * runner-up: the best is suggested only if it leads that too.
   */
  unscoredCeiling?: number;
}

/**
 * Orders candidates, warns about payments of a similar amount, and picks a suggestion only when the best
 * scores at least 0.8 and leads the runner-up by at least 0.15, payments that could not be scored included.
 */
export function rankCandidates(scored: ScoredPayment[], receipt: ReceiptFields, opts: RankOptions = {}): Ranking {
  const ranked = [...scored].sort(
    (a, b) =>
      b.score - a.score ||
      Math.abs(a.offsetMs ?? 0) - Math.abs(b.offsetMs ?? 0) ||
      Date.parse(a.payment.time) - Date.parse(b.payment.time) ||
      a.payment.signature.localeCompare(b.payment.signature),
  );

  const withWarnings = ranked.map((c) => {
    if (Math.abs(c.deviation) > SIMILAR_TO_RECEIPT) return c;
    const others = ranked.filter(
      (o) =>
        o !== c &&
        Math.abs(o.deviation) <= SIMILAR_TO_RECEIPT &&
        Math.abs(o.deviation - c.deviation) <= SIMILAR_TO_EACH_OTHER,
    );
    if (others.length === 0) return c;
    // The likeliest alternative is named; it comes first because `ranked` is best first.
    const when = describeWhen(Date.parse(others[0]!.payment.time), receipt);
    const warning =
      others.length === 1
        ? `Another payment of a similar amount ${when}: check which one`
        : `${others.length} other payments of a similar amount, one ${when}: check which one`;
    return { ...c, reasons: [...c.reasons, warning] };
  });

  const best = withWarnings[0];
  const bestH = best ? Math.round(best.score * 100) : 0;
  const runnerUpH = Math.max(
    withWarnings[1] ? Math.round(withWarnings[1].score * 100) : -Infinity,
    opts.unscoredCeiling !== undefined ? Math.round(opts.unscoredCeiling * 100) : -Infinity,
  );
  const leads = bestH - runnerUpH >= Math.round(SUGGEST_MIN_LEAD * 100);
  const suggested =
    best && opts.allowSuggestion !== false && bestH >= Math.round(SUGGEST_MIN_SCORE * 100) && leads ? best.payment.signature : null;
  return { ranked: withWarnings, suggested };
}

/* ---------- Wording ---------- */

function describeOffset(offsetMs: number, paidAt: number, receipt: ReceiptFields): string {
  const minutes = Math.round(Math.abs(offsetMs) / 60_000);
  const side = offsetMs >= 0 ? "after" : "before";
  if (Math.abs(offsetMs) < 60_000) return "Within a minute of the receipt time";
  if (minutes < 120) return `${minutes} min ${side} the receipt time`;
  const days = calendarDaysBetween(receipt.date, localDateOf(paidAt, receipt.timeZone));
  if (days === 0 || Math.abs(offsetMs) < 12 * 3_600_000) return `${Math.round(minutes / 60)} h ${side} the receipt time`;
  return describeDays(days);
}

function describeDays(days: number): string {
  if (days === 1) return "Paid the day after the receipt";
  if (days === -1) return "Paid the day before the receipt";
  if (days > 1) return `Paid ${days} days after the receipt`;
  return `Paid ${-days} days before the receipt`;
}

const RATE_WORDS: Record<Granularity, string> = {
  "1m": "at that minute's rate",
  "5m": "at that 5-minute rate",
  hourly: "at that hour's rate",
  daily: "at that day's rate",
};

function describeAmount(deviation: number, granularity: Granularity): string {
  const rate = RATE_WORDS[granularity];
  if (!Number.isFinite(deviation)) return "Amount could not be compared";
  if (Math.abs(deviation) <= EXACT) return `Amount within ${percent(Math.max(Math.abs(deviation), 0.001), "up")} ${rate}`;
  if (deviation > 0) {
    const p = percent(deviation, "nearest");
    if (deviation <= 0.03) return `Amount ${p} above the receipt: a card or network fee?`;
    if (deviation <= 0.2) return `Amount ${p} above the receipt: a tip or a fee?`;
    return `Amount ${p} above the receipt ${rate}`;
  }
  return `Amount ${percent(deviation, "nearest")} below the receipt ${rate}`;
}

/** "0.4%", "1.8%", "12%". "up" never shows a closer match than the real one. */
function percent(fraction: number, mode: "up" | "nearest"): string {
  const p = Math.abs(fraction) * 100;
  if (p >= 10) return `${mode === "up" ? Math.ceil(p - 1e-9) : Math.round(p)}%`;
  const tenths = mode === "up" ? Math.ceil(p * 10 - 1e-9) : Math.round(p * 10);
  return `${Number((tenths / 10).toFixed(1))}%`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "at 21:20", or "at 21:20 on Dec 11" when that is another local day than the receipt's. */
function describeWhen(atMs: number, receipt: ReceiptFields): string {
  const time = localTimeOf(atMs, receipt.timeZone);
  const date = localDateOf(atMs, receipt.timeZone);
  if (date === receipt.date) return `at ${time}`;
  const [, month, day] = date.split("-").map(Number) as [number, number, number];
  return `at ${time} on ${MONTHS[month - 1]} ${day}`;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
