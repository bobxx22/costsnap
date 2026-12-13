/**
 * POST /api/match without the HTTP part: find the wallet's outgoing payments around the receipt time,
 * price each at the market rate nearest its time in the receipt currency, score them against the receipt,
 * and prepare for the best few the exact text the wallet would sign, sealed by this server.
 */

import type { MatchOption, MatchResponse } from "./api";
import { attestationText, isoSeconds, roundFiat, sealText } from "./attestation";
import { CoinGeckoClient } from "./coingecko";
import type { RateQuote, ReceiptFields, UiError, Valuation } from "./contract";
import { MissingConfigError, requireEnv } from "./env";
import { HeliusRpcError, getOutgoingSolTransfers } from "./helius";
import { HOUR, HttpError, MemoryCache, sharedCache } from "./http";
import { countCoinGeckoCall } from "./limits";
import {
  KEEP_MIN_SCORE,
  SUGGEST_MIN_SCORE,
  rankCandidates,
  scoreCeiling,
  scorePayment,
  type ScoredPayment,
} from "./match";
import { findOutgoingPayments, type PaymentsDeps } from "./payments";
import { RateUnavailableError, checkCurrency, ifBookedAt, rateAt, type RateDeps } from "./rates";
import { SAMPLE } from "./sample";
import { InvalidReceiptTimeError, receiptTimes } from "./time";
import { tokenFromRef } from "./tokens";

/** Options returned at most. */
export const MAX_OPTIONS = 5;

/**
 * When payments that could not be read or priced are all that stops a suggestion, no candidate is shown as a
 * strong match: its score is held just below the suggestion threshold and it says why.
 */
export const INCOMPLETE_MAX_SCORE = Math.round(SUGGEST_MIN_SCORE * 100 - 1) / 100;
export const INCOMPLETE_REASON = "Some payments near this time could not be checked, so this one is not certain";

/** Search window around the receipt time: tills print late, people pay later, rarely earlier. */
export const SEARCH_WINDOW = {
  beforeMs: 2 * HOUR,
  afterMs: 48 * HOUR,
  /**
   * The part read again on its own when a busy wallet hits a page cap. Past 8 hours an exact amount scores
   * at most 0.85, so a full match there can no longer stop a suggestion closer to the receipt.
   */
  priorityAfterMs: 8 * HOUR,
};

/**
 * The earliest payment time a search can reach, UTC seconds: Solana mainnet blocks carry no time before early
 * October 2020, and Helius refuses a window that ends earlier. A receipt older than this has no payment to find.
 */
export const PAYMENT_HISTORY_FROM_SEC = Date.parse("2020-10-03T00:00:00Z") / 1000;

export interface MatchInput {
  /** The connected wallet: signs the attestation. */
  wallet: string;
  receipt: ReceiptFields;
  /** SHA-256 of the receipt file, 64 hex characters. */
  receiptHash: string;
  /** The judge path: the bundled SAMPLE receipt against its public payment. */
  sample?: boolean;
  /** Test mode: the person's own receipt against the sample's public payer; the proof is marked as a sample. */
  demo?: boolean;
}

export interface MatchDeps extends PaymentsDeps, RateDeps {
  coingecko: PaymentsDeps["coingecko"] & RateDeps["coingecko"];
  /** Secret the attestation seal is derived from; defaults to SOLANA_SPONSOR_SECRET. */
  sponsorSecret?: () => string;
}

const ERRORS = {
  network: {
    kind: "network",
    message: "Couldn't reach the payment or price data. Your receipt is kept; try again.",
    retryable: true,
  },
  noPrice: { kind: "rate_unavailable", message: "No market price for that token at that time.", retryable: true },
  currency: {
    kind: "rate_unavailable",
    message: "There is no market rate for this receipt's currency. Check the currency and try again.",
    retryable: false,
  },
  receiptTime: {
    kind: "unknown",
    message: "Check the receipt's date, time and time zone, then try again.",
    retryable: false,
  },
  tooOld: {
    kind: "no_payments",
    message: "Solana payments can be searched from October 2020 on, and this receipt is older. Check its date.",
    retryable: false,
  },
  demoTime: {
    kind: "unknown",
    message: "Test mode needs the receipt's time. Add it, then try again.",
    retryable: false,
  },
  unavailable: { kind: "unknown", message: "Matching is not available right now. Try again later.", retryable: true },
  unknown: { kind: "unknown", message: "Something went wrong. Try again.", retryable: true },
} satisfies Record<string, UiError>;

/** Every failure comes back as a user-facing UiError; nothing about the receipt is logged. */
export async function runMatch(input: MatchInput, deps: MatchDeps, now: number = Date.now()): Promise<MatchResponse> {
  try {
    return await match(input, deps, now);
  } catch (err) {
    const error = toUiError(err);
    if (error.kind === "unknown" && !(err instanceof InvalidReceiptTimeError)) console.error("match failed:", describeError(err));
    return { ok: false, error };
  }
}

async function match(input: MatchInput, deps: MatchDeps, now: number): Promise<MatchResponse> {
  const sample = input.sample === true;
  // Test mode searches the sample's busy public payer for the person's own receipt, the way the sample does.
  const demo = !sample && input.demo === true;
  const publicPayer = sample || demo;
  const receipt: ReceiptFields = sample ? { ...SAMPLE.receipt, unsure: [...SAMPLE.receipt.unsure] } : input.receipt;
  const payer = publicPayer ? SAMPLE.payer : input.wallet;
  const { at: receiptAt, day } = receiptTimes(receipt);
  // A whole day of that payer is thousands of payments: test mode reads only the short window around a time.
  if (demo && receiptAt === null) return { ok: false, error: { ...ERRORS.demoTime } };

  const window = searchWindow(receiptAt, day, publicPayer);
  const nowSec = Math.floor(now / 1000) - 5;
  const fromSec = Math.floor(window.fromMs / 1000);
  const toSec = Math.min(Math.floor(window.toMs / 1000), nowSec);
  if (toSec < PAYMENT_HISTORY_FROM_SEC) return { ok: false, error: { ...ERRORS.tooOld } };

  // Fail before spending credits when the currency cannot be priced or the seal cannot be made.
  await checkCurrency(receipt.currency, deps);
  const secret = deps.sponsorSecret ? deps.sponsorSecret() : requireEnv("SOLANA_SPONSOR_SECRET");

  if (fromSec >= toSec) return { ok: true, options: [], suggested: null };
  const search = await findOutgoingPayments(payer, fromSec, toSec, deps, {
    priorityToSec: Math.floor(window.priorityToMs / 1000),
    // The sample receipt was paid in one token: its busy payer's other tokens are not read.
    tokens: publicPayer ? [SAMPLE.token] : undefined,
  });
  if (search.payments.length === 0) return { ok: true, options: [], suggested: null };

  // Payments that could not be scored (not read because of a page cap, or without a price) may still be
  // the receipt's: a suggestion has to lead the best score they could possibly reach.
  let unscoredCeiling = 0;
  for (const gap of search.gaps) {
    unscoredCeiling = Math.max(unscoredCeiling, scoreCeiling(gap.fromSec * 1000, gap.toSec * 1000 + 999, receiptAt, receipt));
  }
  const priced = await Promise.all(
    search.payments.map(async (payment) => {
      const token = tokenFromRef(payment.token);
      if (!token) return null;
      try {
        const rate = await rateAt(token, Date.parse(payment.time), receipt.currency, now, deps);
        return { payment, rate, token };
      } catch (err) {
        if (err instanceof RateUnavailableError && err.reason === "no_data") {
          const t = Date.parse(payment.time);
          unscoredCeiling = Math.max(unscoredCeiling, scoreCeiling(t, t, receiptAt, receipt));
          return null;
        }
        throw err;
      }
    }),
  );
  const valued = priced.filter((p) => p !== null);
  if (valued.length === 0) throw new RateUnavailableError("no_data", "No payment could be priced");

  const byPayment = new Map<string, { rate: RateQuote; value: number }>();
  const scored: ScoredPayment[] = [];
  for (const { payment, rate } of valued) {
    const value = roundFiat(payment.amount * rate.fiat, receipt.currency);
    byPayment.set(key(payment), { rate, value });
    scored.push(scorePayment({ receipt, receiptAt, localDay: day, payment, value, granularity: rate.granularity }));
  }

  // One option per transaction: when a transaction moved two tokens (a USDC payment and the SOL rent for
  // the recipient's token account), the one that fits the receipt better stands for it.
  const bestPerSignature = new Map<string, ScoredPayment>();
  for (const s of scored) {
    const seen = bestPerSignature.get(s.payment.signature);
    if (!seen || s.score > seen.score) bestPerSignature.set(s.payment.signature, s);
  }

  const candidates = sampleCandidates([...bestPerSignature.values()], sample);
  const ceiling = unscoredCeiling > 0 ? unscoredCeiling : undefined;
  const { ranked, suggested } = rankCandidates(candidates, receipt, { unscoredCeiling: ceiling });
  // The real payment may be among those that could not be checked: when they alone could beat the best candidate,
  // nothing is called a strong match, whatever the other candidates are.
  const best = ranked[0];
  const incomplete =
    ceiling !== undefined &&
    best !== undefined &&
    rankCandidates([best], receipt).suggested !== null &&
    rankCandidates([best], receipt, { unscoredCeiling: ceiling }).suggested === null;
  const shown = incomplete
    ? ranked.map((c) => ({ ...c, score: Math.min(c.score, INCOMPLETE_MAX_SCORE), reasons: [...c.reasons, INCOMPLETE_REASON] }))
    : ranked;
  const kept = shown.filter((c) => c.score >= KEEP_MIN_SCORE).slice(0, MAX_OPTIONS);

  const issuedAt = isoSeconds(now);
  const options: MatchOption[] = await Promise.all(
    kept.map(async (c) => {
      const { rate, value } = byPayment.get(key(c.payment))!;
      const token = tokenFromRef(c.payment.token)!;
      const valuation: Valuation = {
        receipt,
        payment: c.payment,
        rate,
        valueInReceiptCurrency: value,
        gapToReceipt: roundFiat(receipt.amount - value, receipt.currency),
        ifBookedAt: await ifBookedAt(token, c.payment.amount, receipt, now, deps),
      };
      const message = attestationText({
        signer: input.wallet,
        // A sample proof names the sample file, so the file check on its page vouches for that file only.
        receiptHash: sample ? SAMPLE.receiptHash : input.receiptHash.toLowerCase(),
        receipt: {
          amount: receipt.amount,
          currency: receipt.currency,
          date: receipt.date,
          time: receipt.time,
          timeZone: receipt.timeZone,
        },
        payment: {
          signature: c.payment.signature,
          payer,
          amount: c.payment.amount,
          symbol: c.payment.token.symbol,
          time: c.payment.time,
        },
        rate: {
          fiat: rate.fiat,
          currency: rate.currency,
          usd: rate.usd,
          granularity: rate.granularity,
          at: rate.at,
          source: rate.source ?? "CoinGecko",
        },
        fx: rate.fx ?? null,
        value,
        // The payment is not the signer's: the text says so, for the sample and for test mode alike.
        sample: publicPayer,
        issuedAt,
      });
      return {
        candidate: { payment: c.payment, score: c.score, reasons: c.reasons },
        valuation,
        attestation: { message, token: sealText(message, secret) },
      };
    }),
  );

  const suggestedKept = suggested !== null && options.some((o) => o.candidate.payment.signature === suggested) ? suggested : null;
  return { ok: true, options, suggested: suggestedKept };
}

/**
 * The sample payer is an exchange hot wallet: within minutes it also sends other people's withdrawals worth
 * about the same in other tokens (on 10 Dec 2026, four SOL withdrawals within 0.7% of the sample's value).
 * The sample receipt was paid in the token of SAMPLE.paymentSignature, so the sample compares candidates in
 * that token only (the one that fits the receipt best when the transaction moved several). Candidates of
 * a connected wallet's own search are never filtered.
 */
export function sampleCandidates(candidates: ScoredPayment[], sample: boolean): ScoredPayment[] {
  if (!sample) return candidates;
  const own = candidates.find((c) => c.payment.signature === SAMPLE.paymentSignature);
  return own ? candidates.filter((c) => c.payment.token.symbol === own.payment.token.symbol) : candidates;
}

/** Where to look for the payment, UTC ms. */
export function searchWindow(
  receiptAt: number | null,
  day: { startMs: number; endMs: number },
  sample: boolean,
): { fromMs: number; toMs: number; priorityToMs: number } {
  if (sample && receiptAt !== null) {
    const toMs = receiptAt + SAMPLE.window.afterSec * 1000;
    return { fromMs: receiptAt - SAMPLE.window.beforeSec * 1000, toMs, priorityToMs: toMs };
  }
  if (receiptAt !== null) {
    return {
      fromMs: receiptAt - SEARCH_WINDOW.beforeMs,
      toMs: receiptAt + SEARCH_WINDOW.afterMs,
      priorityToMs: receiptAt + SEARCH_WINDOW.priorityAfterMs,
    };
  }
  return {
    fromMs: day.startMs - SEARCH_WINDOW.beforeMs,
    toMs: day.endMs + SEARCH_WINDOW.afterMs,
    priorityToMs: day.endMs,
  };
}

/**
 * The sample's data, kept apart: it is the same past window every time, and searches of busy wallets must not
 * push it out of the server-wide cache, or the judge path would spend credits again.
 */
const sampleCache = new MemoryCache(Date.now, 200);

/**
 * Production dependencies: CoinGecko with the server-wide cache (the sample's own cache for the sample), Helius
 * for native SOL. CoinGecko calls of searches of people's own receipts count against the instance's daily budget;
 * the sample's, which its cache answers after the first time, do not.
 */
export function defaultMatchDeps(opts: { sample?: boolean } = {}): MatchDeps {
  const cache = opts.sample === true ? sampleCache : sharedCache;
  const coingecko = new CoinGeckoClient({
    apiKey: requireEnv("COINGECKO_API_KEY"),
    cache,
    onRequest: opts.sample === true ? undefined : () => countCoinGeckoCall(),
  });
  return {
    coingecko,
    solTransfers: (wallet, fromSec, toSec) => getOutgoingSolTransfers(wallet, fromSec, toSec, { cache }),
  };
}

/** The user-facing error for a failure: network (retry), rate_unavailable, or unknown. */
export function toUiError(err: unknown): UiError {
  return { ...pickError(err) };
}

function pickError(err: unknown): UiError {
  if (err instanceof RateUnavailableError) return err.reason === "unsupported_currency" ? ERRORS.currency : ERRORS.noPrice;
  if (err instanceof InvalidReceiptTimeError) return ERRORS.receiptTime;
  if (err instanceof MissingConfigError) return ERRORS.unavailable;
  if (err instanceof HttpError) {
    if (err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500) return ERRORS.network;
    return err.status === 401 || err.status === 403 ? ERRORS.unavailable : ERRORS.unknown;
  }
  if (err instanceof HeliusRpcError) return err.code === -32602 || err.code === -32601 ? ERRORS.unknown : ERRORS.network;
  return ERRORS.unknown;
}

/** Error class and, for HTTP errors, host and status. Never the request, the receipt or a key. */
function describeError(err: unknown): string {
  if (err instanceof HttpError || err instanceof HeliusRpcError) return `${err.name}: ${err.message}`;
  if (err instanceof MissingConfigError) return `${err.name}: ${err.variable}`;
  return err instanceof Error ? err.name : typeof err;
}

const key = (p: { signature: string; token: { symbol: string } }) => `${p.signature}:${p.token.symbol}`;
