import { getBase58Decoder } from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MatchResponse } from "./api";
import { parseAttestationText, sealMatches } from "./attestation";
import type { Candle, PricePoint, TransfersQuery, WalletTransfer } from "./coingecko";
import type { ReceiptFields } from "./contract";
import type { SolTransfer } from "./helius";
import { DAY, HOUR, HttpError, MINUTE } from "./http";
import {
  CHOSEN_REASON,
  INCOMPLETE_MAX_SCORE,
  INCOMPLETE_REASON,
  MAX_OPTIONS,
  isTransactionSignature,
  runMatch,
  searchWindow,
  type MatchDeps,
} from "./match-service";
import type { PaymentTransaction, TxTokenBalance } from "./payment-check";
import { SAMPLE } from "./sample";

// A made-up world: wallets, signatures, amounts and prices are invented for the tests.
const NOW = Date.parse("2026-12-12T00:00:00Z");
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const SECRET = "test-sponsor-secret";
const HASH = "ab".repeat(32);
const FX: Record<string, number> = { usd: 1, uah: 45, eur: 0.9, kwd: 0.31 };
const SOL_USD = 50;
const STABLE_USD = 1;

interface World {
  usdc?: Array<[string, string, number]>; // signature, ISO time, amount
  usdt?: Array<[string, string, number]>;
  sol?: Array<[string, string, number]>;
  /** Helius stopped at a page cap: complete only up to this time (ISO). */
  solCoveredTo?: string;
  /** Coins whose charts come back empty. */
  noChart?: string[];
  failTransfers?: Error;
}

function world(w: World) {
  const queries: TransfersQuery[] = [];
  const solCalls: Array<[string, number, number]> = [];
  const charts: string[] = [];
  const toRows = (rows: World["usdc"], mint: string, wallet: string): WalletTransfer[] =>
    (rows ?? []).map(([signature, time, amount], i) => ({
      id: `${signature}:${i}`,
      signature,
      timeMs: Date.parse(time),
      direction: "out",
      tokenAddress: mint,
      symbol: mint === USDC ? "USDC" : "USDT",
      amount,
      from: wallet,
      to: "Shop11111111111111111111111111111111111111",
    }));
  const deps: MatchDeps = {
    sponsorSecret: () => SECRET,
    explorerUrl: (s) => `https://explorer.example/tx/${s}`,
    solTransfers: async (wallet, fromSec, toSec) => {
      solCalls.push([wallet, fromSec, toSec]);
      const transfers: SolTransfer[] = (w.sol ?? [])
        .map(([signature, time, amount]) => ({ signature, timeMs: Date.parse(time), from: wallet, to: "Shop11111111111111111111111111111111111111", amount, key: signature }))
        .filter((t) => t.timeMs >= fromSec * 1000 && t.timeMs <= toSec * 1000);
      const coveredTo = w.solCoveredTo ? Date.parse(w.solCoveredTo) / 1000 : undefined;
      return { transfers: transfers.filter((t) => coveredTo === undefined || t.timeMs <= coveredTo * 1000), truncated: coveredTo !== undefined, coveredToSec: coveredTo ?? toSec };
    },
    coingecko: {
      async walletTransfers(q) {
        queries.push(q);
        if (w.failTransfers) throw w.failTransfers;
        const rows = q.token === USDC ? toRows(w.usdc, USDC, q.wallet) : q.token === USDT ? toRows(w.usdt, USDT, q.wallet) : [];
        return { transfers: rows.filter((r) => r.timeMs >= q.fromSec * 1000 && r.timeMs <= q.toSec * 1000), truncated: false, coveredFromSec: q.fromSec };
      },
      async marketChartRange(coinId, vs, fromSec, toSec): Promise<PricePoint[]> {
        charts.push(`${coinId}:${vs}`);
        if (w.noChart?.includes(coinId)) return [];
        const step = fromSec * 1000 >= NOW - DAY ? 5 * MINUTE : HOUR;
        const points: PricePoint[] = [];
        for (let t = Math.ceil((fromSec * 1000) / step) * step; t <= toSec * 1000; t += step) {
          points.push([t, (coinId === "solana" ? SOL_USD : STABLE_USD) * FX[vs]!]);
        }
        return points;
      },
      async poolMinuteCandles(_pool, beforeSec, limit): Promise<Candle[]> {
        return Array.from({ length: limit }, (_, i) => {
          const timeSec = beforeSec - (limit - 1 - i) * 60;
          return { timeSec, open: SOL_USD, high: SOL_USD, low: SOL_USD, close: SOL_USD, volume: 100 };
        });
      },
      async simplePrice(ids, vs) {
        const out: Record<string, Record<string, number>> = {};
        for (const id of ids) for (const v of vs) (out[id] ??= {})[v] = (id === "solana" ? SOL_USD : STABLE_USD) * FX[v]! * 1.01;
        return out;
      },
      async supportedVsCurrencies() {
        return Object.keys(FX);
      },
    },
  };
  return { deps, queries, solCalls, charts };
}

function receipt(over: Partial<ReceiptFields> = {}): ReceiptFields {
  return { date: "2026-12-10", time: "21:53", timeZone: "Europe/Kyiv", amount: 2250, currency: "UAH", merchant: "SAMPLE Shop", unsure: [], ...over };
}

function okResult(res: MatchResponse) {
  if (!res.ok) throw new Error(`expected ok, got ${res.error.kind}`);
  return res;
}

const sec = (iso: string) => Date.parse(iso) / 1000;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("runMatch", () => {
  it("finds, prices, ranks and seals: the attestation is the exact text, readable and sealed", async () => {
    const { deps, queries, solCalls } = world({ usdc: [["sigUsdc", "2026-12-10T19:56:00Z", 50]], sol: [["sigNative", "2026-12-10T20:30:00Z", 0.3]] });
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH.toUpperCase() }, deps, NOW));
    // Window: 2 h before to 48 h after 19:53Z, cut at now.
    expect(queries[0]).toMatchObject({ wallet: WALLET, fromSec: sec("2026-12-10T17:53:00Z"), toSec: NOW / 1000 - 5, token: USDC });
    expect(solCalls[0]).toEqual([WALLET, sec("2026-12-10T17:53:00Z"), NOW / 1000 - 5]);
    expect(res.suggested).toBe("sigUsdc");
    expect(res.options.map((o) => o.candidate.payment.signature)).toEqual(["sigUsdc"]);
    const best = res.options[0]!;
    expect(best.candidate.score).toBe(1);
    expect(best.candidate.reasons).toEqual(["3 min after the receipt time", "Amount within 0.1% at that hour's rate"]);
    expect(best.valuation).toMatchObject({ valueInReceiptCurrency: 2250, gapToReceipt: 0, ifBookedAt: { dayAverage: 2250, today: 2272.5 } });
    expect(best.valuation.rate).toMatchObject({ usd: 1, fiat: 45, currency: "UAH", granularity: "hourly", at: "2026-12-10T20:00:00Z" });
    expect(best.valuation.rate.fx).toEqual({ usdToFiat: 45, at: "2026-12-10T20:00:00Z", source: "CoinGecko" });
    const parsed = parseAttestationText(best.attestation.message)!;
    expect(parsed).toMatchObject({
      signer: WALLET,
      receiptHash: HASH,
      payment: "sigUsdc",
      paid: { amount: 50, symbol: "USDC", time: "2026-12-10T19:56:00Z" },
      value: { amount: 2250, currency: "UAH" },
      sample: null,
      issuedAt: "2026-12-12T00:00:00Z",
    });
    expect(sealMatches(best.attestation.message, best.attestation.token, SECRET)).toBe(true);
  });

  it("the sample: the bundled receipt against the public payer's payments in the short window, signed by the connected wallet", async () => {
    const at = Date.parse("2026-12-10T19:53:00Z");
    const t = (minutes: number) => new Date(at + minutes * MINUTE).toISOString();
    const { deps, queries, solCalls } = world({
      usdc: [
        [SAMPLE.paymentSignature, "2026-12-10T19:55:45Z", 49.02],
        ["sigNextUsdc", t(1), 52.1],
      ],
      // The payer also sends other people's SOL withdrawals worth the same at that time.
      sol: [
        ["sigNative1", t(-4), 0.98],
        ["sigNative2", t(10), 0.981],
      ],
    });
    const res = okResult(
      await runMatch({ wallet: WALLET, receipt: receipt({ amount: 1, currency: "EUR" }), receiptHash: HASH, sample: true }, deps, NOW),
    );
    expect(queries[0]).toMatchObject({ wallet: SAMPLE.payer, fromSec: (at - 10 * MINUTE) / 1000, toSec: (at + 20 * MINUTE) / 1000 });
    // Only the sample's own token is read: the payer's SOL, USDT and SKR are not searched at all.
    expect(queries.map((q) => q.token)).toEqual([USDC]);
    expect(solCalls).toHaveLength(0);
    expect(res.suggested).toBe(SAMPLE.paymentSignature);
    expect(res.options.map((o) => o.candidate.payment.token.symbol)).toEqual(["USDC", "USDC"]);
    const best = res.options[0]!;
    expect(best.valuation.receipt).toEqual({ ...SAMPLE.receipt, unsure: [] });
    const parsed = parseAttestationText(best.attestation.message)!;
    expect(parsed.signer).toBe(WALLET);
    expect(parsed.sample).toEqual({ payer: SAMPLE.payer });
    expect(parsed.receiptTotal).toEqual({ amount: 2215, currency: "UAH" });
    // The proof names the sample file, whatever hash the request carried.
    expect(parsed.receiptHash).toBe(SAMPLE.receiptHash);
    expect(HASH).not.toBe(SAMPLE.receiptHash);
  });

  it("test mode: the person's own receipt against the public payer in the short window, marked as a sample", async () => {
    const at = Date.parse("2026-12-10T19:53:00Z");
    const { deps, queries, solCalls } = world({
      usdc: [
        ["sigPubA", "2026-12-10T19:55:00Z", 50],
        ["sigPubB", "2026-12-10T20:30:00Z", 50],
      ],
      sol: [["sigNative", "2026-12-10T19:54:00Z", 0.5]],
    });
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, demo: true }, deps, NOW));
    expect(queries[0]).toMatchObject({ wallet: SAMPLE.payer, fromSec: (at - 10 * MINUTE) / 1000, toSec: (at + 20 * MINUTE) / 1000 });
    expect(queries.map((q) => q.token)).toEqual([USDC]);
    expect(solCalls).toHaveLength(0);
    expect(res.suggested).toBe("sigPubA");
    const best = res.options[0]!;
    // The receipt is the person's own, and so is the file the proof names.
    expect(best.valuation.receipt).toEqual(receipt());
    const parsed = parseAttestationText(best.attestation.message)!;
    expect(parsed.signer).toBe(WALLET);
    expect(parsed.sample).toEqual({ payer: SAMPLE.payer });
    expect(parsed.receiptHash).toBe(HASH);
    expect(parsed.receiptTotal).toEqual({ amount: 2250, currency: "UAH" });
  });

  it("test mode needs the receipt time and searches nothing without it", async () => {
    const { deps, queries } = world({});
    const res = await runMatch({ wallet: WALLET, receipt: receipt({ time: null }), receiptHash: HASH, demo: true }, deps, NOW);
    expect(res).toEqual({ ok: false, error: { kind: "unknown", message: expect.stringContaining("Test mode"), retryable: false } });
    expect(queries).toHaveLength(0);
  });

  it("writes a three-decimal currency's total and value as printed", async () => {
    const { deps } = world({ usdc: [["sigUsdc", "2026-12-10T19:56:00Z", 39.82]] });
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt({ amount: 12.345, currency: "KWD" }), receiptHash: HASH }, deps, NOW));
    const best = res.options[0]!;
    expect(best.valuation.valueInReceiptCurrency).toBe(12.344);
    expect(best.valuation.gapToReceipt).toBe(0.001);
    expect(best.attestation.message).toContain("receipt total: 12.345 KWD on 2026-12-10");
    expect(best.attestation.message).toContain("value: 12.344 KWD");
    const parsed = parseAttestationText(best.attestation.message)!;
    expect(parsed.receiptTotal).toEqual({ amount: 12.345, currency: "KWD" });
    expect(parsed.value).toEqual({ amount: 12.344, currency: "KWD" });
  });

  it("the same wall-clock time in Kyiv and Lisbon searches different windows and prefers different payments", async () => {
    const usdc: World["usdc"] = [
      ["sigKyiv", "2026-12-10T19:55:00Z", 50],
      ["sigLisbon", "2026-12-10T21:55:00Z", 50],
    ];
    const kyiv = world({ usdc });
    const k = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, kyiv.deps, NOW));
    const lisbon = world({ usdc });
    const l = okResult(await runMatch({ wallet: WALLET, receipt: receipt({ timeZone: "Europe/Lisbon" }), receiptHash: HASH }, lisbon.deps, NOW));
    expect(kyiv.queries[0]!.fromSec).toBe(sec("2026-12-10T17:53:00Z"));
    expect(lisbon.queries[0]!.fromSec).toBe(sec("2026-12-10T19:53:00Z"));
    expect(k.options[0]!.candidate.payment.signature).toBe("sigKyiv");
    expect(l.options[0]!.candidate.payment.signature).toBe("sigLisbon");
    expect(l.suggested).toBe("sigLisbon");
    expect(k.suggested).toBeNull(); // the other payment of the same amount is only 2 hours later
  });

  it("a receipt without a time searches its local day and the two days after", async () => {
    const { deps, queries } = world({ usdc: [["sigDay", "2026-12-10T08:00:00Z", 50]] });
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt({ time: null }), receiptHash: HASH }, deps, NOW));
    expect(queries[0]!.fromSec).toBe(sec("2026-12-09T20:00:00Z"));
    expect(res.suggested).toBe("sigDay");
    expect(res.options[0]!.candidate.reasons[0]).toBe("Same day as the receipt (no time printed)");
    expect(parseAttestationText(res.options[0]!.attestation.message)!.receiptTime.time).toBeNull();
  });

  it("a EUR receipt paid in USDC is valued in EUR with CoinGecko's USD rate", async () => {
    const r = receipt({ date: "2026-12-08", time: "11:02", timeZone: "Europe/Lisbon", amount: 90, currency: "EUR" });
    const { deps } = world({ usdc: [["sigEur", "2026-12-08T11:04:00Z", 100]] });
    const res = okResult(await runMatch({ wallet: WALLET, receipt: r, receiptHash: HASH }, deps, NOW));
    expect(res.suggested).toBe("sigEur");
    expect(res.options[0]!.valuation.rate).toMatchObject({ fiat: 0.9, usd: 1, currency: "EUR", fx: { usdToFiat: 0.9, source: "CoinGecko" } });
    expect(res.options[0]!.valuation.valueInReceiptCurrency).toBe(90);
  });

  it("a UAH receipt paid in SOL is valued at that minute's pool price and CoinGecko's USD rate", async () => {
    const { deps } = world({ sol: [["sigNative", "2026-12-10T19:58:20Z", 1]] });
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, deps, NOW));
    expect(res.suggested).toBe("sigNative");
    const v = res.options[0]!.valuation;
    expect(v.rate).toMatchObject({ usd: 50, fiat: 2250, granularity: "1m", at: "2026-12-10T19:58:00Z", source: "GeckoTerminal 1-minute candle, Orca SOL/USDC pool" });
    expect(v.rate.fx).toEqual({ usdToFiat: 45, at: "2026-12-10T20:00:00Z", source: "CoinGecko" });
    expect(res.options[0]!.candidate.reasons[1]).toBe("Amount within 0.1% at that minute's rate");
  });

  it("does not suggest when a page cap left unread a part where a payment could still beat it", async () => {
    // Helius stopped 37 minutes after the receipt time: an unread payment there could score 0.98.
    const { deps } = world({ usdc: [["sigUsdc", "2026-12-10T19:56:00Z", 50]], solCoveredTo: "2026-12-10T20:30:00Z" });
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, deps, NOW));
    expect(res.options).toHaveLength(1);
    expect(res.suggested).toBeNull();
    // Not shown as a strong match either, and it says why.
    expect(res.options[0]!.candidate.score).toBe(INCOMPLETE_MAX_SCORE);
    expect(INCOMPLETE_MAX_SCORE).toBeLessThan(0.8);
    expect(res.options[0]!.candidate.reasons).toContain(INCOMPLETE_REASON);
  });

  it("still suggests when the unread part is too far from the receipt to compete", async () => {
    // Read 9 hours past the receipt time: anything later scores at most 0.85, the match 1.
    const { deps } = world({ usdc: [["sigUsdc", "2026-12-10T19:56:00Z", 50]], solCoveredTo: "2026-12-11T04:53:00Z" });
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, deps, NOW));
    expect(res.suggested).toBe("sigUsdc");
    expect(res.options[0]!.candidate.score).toBe(1);
    expect(res.options[0]!.candidate.reasons).not.toContain(INCOMPLETE_REASON);
  });

  it("shows one option per transaction, keeps at most five, none below 0.2", async () => {
    const usdc: World["usdc"] = [["sigBoth", "2026-12-10T19:56:00Z", 50]];
    for (let i = 0; i < 8; i++) {
      usdc.push([`sigNear${i}`, new Date(Date.parse("2026-12-10T20:10:00Z") + i * HOUR).toISOString(), 47 + i * 0.4]);
    }
    usdc.push(["sigFar", "2026-12-10T20:00:00Z", 5]);
    const { deps } = world({ usdc, sol: [["sigBoth", "2026-12-10T19:56:00Z", 0.002]] });
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, deps, NOW));
    expect(res.options).toHaveLength(MAX_OPTIONS);
    const signatures = res.options.map((o) => o.candidate.payment.signature);
    expect(new Set(signatures).size).toBe(signatures.length);
    expect(signatures[0]).toBe("sigBoth");
    expect(res.options[0]!.candidate.payment.token.symbol).toBe("USDC");
    expect(signatures).not.toContain("sigFar");
    for (const o of res.options) expect(o.candidate.score).toBeGreaterThanOrEqual(0.2);
  });

  it("returns no options when the wallet sent nothing in the window", async () => {
    const { deps } = world({});
    expect(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, deps, NOW)).toEqual({ ok: true, options: [], suggested: null });
  });

  it("returns no options for a receipt dated in the future, without searching", async () => {
    const { deps, queries, solCalls } = world({});
    const res = await runMatch({ wallet: WALLET, receipt: receipt({ date: "2026-12-20" }), receiptHash: HASH }, deps, NOW);
    expect(res).toEqual({ ok: true, options: [], suggested: null });
    expect(queries).toHaveLength(0);
    expect(solCalls).toHaveLength(0);
  });

  it("keeps the payments it could price, but suggests none when one could not be priced", async () => {
    const { deps } = world({ usdc: [["sigUsdc", "2026-12-10T19:56:00Z", 50]], usdt: [["sigUsdt", "2026-12-10T19:57:00Z", 50]], noChart: ["tether"] });
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, deps, NOW));
    expect(res.options.map((o) => o.candidate.payment.signature)).toEqual(["sigUsdc"]);
    expect(res.suggested).toBeNull();
    expect(res.options[0]!.candidate.score).toBeLessThan(0.8);
    expect(res.options[0]!.candidate.reasons).toContain(INCOMPLETE_REASON);
    // An unpriced payment a day and a half later cannot compete with a full match minutes after the receipt.
    const far = world({ usdc: [["sigUsdc", "2026-12-10T19:56:00Z", 50]], usdt: [["sigUsdt", "2026-12-12T07:00:00Z", 50]], noChart: ["tether"] });
    const later = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, far.deps, Date.parse("2026-12-12T08:00:00Z")));
    expect(later.suggested).toBe("sigUsdc");
  });
});

describe("runMatch errors", () => {
  it("maps a network failure to a retryable network error", async () => {
    const { deps } = world({ failTransfers: new HttpError(0, "pro-api.coingecko.com", "pro-api.coingecko.com: timed out") });
    const res = await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, deps, NOW);
    expect(res).toEqual({ ok: false, error: { kind: "network", message: expect.stringContaining("try again"), retryable: true } });
  });

  it("maps a rate limit or server error to network, a refused key to a quiet unknown", async () => {
    const limited = world({ failTransfers: new HttpError(429, "pro-api.coingecko.com", "x") });
    expect((await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, limited.deps, NOW)).ok).toBe(false);
    const res429 = await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, limited.deps, NOW);
    expect(!res429.ok && res429.error.kind).toBe("network");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = world({ failTransfers: new HttpError(401, "pro-api.coingecko.com", "pro-api.coingecko.com: HTTP 401") });
    const res401 = await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, refused.deps, NOW);
    expect(!res401.ok && res401.error).toEqual({ kind: "unknown", message: "Matching is not available right now. Try again later.", retryable: true });
    expect(spy).toHaveBeenCalledWith("match failed:", "HttpError: pro-api.coingecko.com: HTTP 401");
    spy.mockRestore();
  });

  it("refuses a currency CoinGecko does not price before spending anything", async () => {
    const { deps, queries, solCalls } = world({ usdc: [["sigUsdc", "2026-12-10T19:56:00Z", 50]] });
    const res = await runMatch({ wallet: WALLET, receipt: receipt({ currency: "XYZ" }), receiptHash: HASH }, deps, NOW);
    expect(res).toEqual({ ok: false, error: { kind: "rate_unavailable", message: expect.stringContaining("currency"), retryable: false } });
    expect(queries).toHaveLength(0);
    expect(solCalls).toHaveLength(0);
  });

  it("says rate_unavailable when no payment can be priced", async () => {
    const { deps } = world({ usdc: [["sigUsdc", "2026-12-10T19:56:00Z", 50]], noChart: ["usd-coin"] });
    const res = await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, deps, NOW);
    expect(res).toEqual({ ok: false, error: { kind: "rate_unavailable", message: "No market price for that token at that time.", retryable: true } });
  });

  it("asks to check the receipt's date, time and zone when they are not valid", async () => {
    const { deps, queries } = world({});
    const res = await runMatch({ wallet: WALLET, receipt: receipt({ timeZone: "Mars/Olympus_Mons" }), receiptHash: HASH }, deps, NOW);
    expect(res).toEqual({ ok: false, error: { kind: "unknown", message: "Check the receipt's date, time and time zone, then try again.", retryable: false } });
    expect(queries).toHaveLength(0);
  });

  it("says a receipt older than Solana's payment history has no payment, without searching", async () => {
    const { deps, queries, solCalls } = world({});
    const res = await runMatch({ wallet: WALLET, receipt: receipt({ date: "2007-07-30", currency: "CHF" }), receiptHash: HASH }, deps, NOW);
    expect(res).toEqual({ ok: false, error: { kind: "no_payments", message: expect.stringContaining("October 2020"), retryable: false } });
    expect(queries).toHaveLength(0);
    expect(solCalls).toHaveLength(0);
  });

  it("still searches a receipt whose window reaches into October 2020", async () => {
    const { deps, solCalls } = world({});
    const res = await runMatch({ wallet: WALLET, receipt: receipt({ date: "2020-10-02", time: "23:00", timeZone: "UTC", currency: "USD" }), receiptHash: HASH }, deps, NOW);
    expect(res.ok).toBe(true);
    expect(solCalls).toHaveLength(1);
  });

  it("is unavailable without the sponsor secret, and says so without searching", async () => {
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps, queries } = world({ usdc: [["sigUsdc", "2026-12-10T19:56:00Z", 50]] });
    delete deps.sponsorSecret;
    const res = await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH }, deps, NOW);
    expect(res).toEqual({ ok: false, error: { kind: "unknown", message: "Matching is not available right now. Try again later.", retryable: true } });
    expect(queries).toHaveLength(0);
    expect(spy).toHaveBeenCalledWith("match failed:", "MissingConfigError: SOLANA_SPONSOR_SECRET");
    spy.mockRestore();
  });
});

describe("search window", () => {
  it("is [t-2h, t+48h] with a time, [day start-2h, day end+48h] without, and the sample's own window", () => {
    const t = Date.parse("2026-12-10T19:53:00Z");
    const day = { startMs: Date.parse("2026-12-09T22:00:00Z"), endMs: Date.parse("2026-12-10T22:00:00Z") };
    expect(searchWindow(t, day, false)).toEqual({ fromMs: t - 2 * HOUR, toMs: t + 48 * HOUR, priorityToMs: t + 8 * HOUR });
    expect(searchWindow(null, day, false)).toEqual({ fromMs: day.startMs - 2 * HOUR, toMs: day.endMs + 48 * HOUR, priorityToMs: day.endMs });
    expect(searchWindow(t, day, true)).toEqual({ fromMs: t - 600_000, toMs: t + 1_200_000, priorityToMs: t + 1_200_000 });
  });
});

describe("a payment named by its transaction signature", () => {
  /** A made-up transaction signature: 64 bytes in base58. */
  const signature = (n: number) => getBase58Decoder().decode(new Uint8Array(64).fill(n));
  const SIG = signature(7);
  const SHOP = "Shop11111111111111111111111111111111111111";
  const OTHER = "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS";
  const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const usdc = (accountIndex: number, owner: string, amount: number): TxTokenBalance => ({
    accountIndex,
    mint: USDC,
    owner,
    amount: BigInt(Math.round(amount * 1e6)),
    decimals: 6,
  });

  /** A transaction in which `payer` sent `amount` USDC to the shop at `time`. */
  function usdcPayment(payer: string, amount: number, time = "2026-12-10T19:56:00Z", over: Partial<PaymentTransaction> = {}): PaymentTransaction {
    return {
      blockTime: sec(time),
      failed: false,
      fee: 5_000n,
      accountKeys: [payer, SHOP, "TokenAccountA", "TokenAccountB"],
      preBalances: [1_000_000_000n, 0n, 2_039_280n, 2_039_280n],
      postBalances: [999_995_000n, 0n, 2_039_280n, 2_039_280n],
      preTokenBalances: [usdc(2, payer, 100), usdc(3, SHOP, 0)],
      postTokenBalances: [usdc(2, payer, 100 - amount), usdc(3, SHOP, amount)],
      ...over,
    };
  }

  function lookup(tx: PaymentTransaction | null, w: World = {}) {
    const setup = world(w);
    const reads: string[] = [];
    setup.deps.transaction = async (s) => {
      reads.push(s);
      return tx;
    };
    return { ...setup, reads };
  }

  it("reads that one transaction instead of searching, and prices, scores and seals what left the wallet", async () => {
    const { deps, reads, queries, solCalls } = lookup(usdcPayment(WALLET, 50));
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, paymentSignature: SIG }, deps, NOW));
    expect(reads).toEqual([SIG]);
    expect(queries).toHaveLength(0);
    expect(solCalls).toHaveLength(0);
    expect(res.suggested).toBe(SIG);
    expect(res.options).toHaveLength(1);
    const option = res.options[0]!;
    expect(option.candidate.payment).toEqual({
      signature: SIG,
      time: "2026-12-10T19:56:00Z",
      token: { symbol: "USDC", mint: USDC, logoUrl: null },
      amount: 50,
      to: SHOP,
      explorerUrl: `https://explorer.example/tx/${SIG}`,
    });
    expect(option.candidate.score).toBe(1);
    expect(option.candidate.reasons).toEqual(["3 min after the receipt time", "Amount within 0.1% at that hour's rate", CHOSEN_REASON]);
    expect(option.valuation.valueInReceiptCurrency).toBe(2250);
    const parsed = parseAttestationText(option.attestation.message)!;
    expect(parsed).toMatchObject({ signer: WALLET, payment: SIG, paid: { amount: 50, symbol: "USDC" }, sample: null });
    expect(sealMatches(option.attestation.message, option.attestation.token, SECRET)).toBe(true);
  });

  it("keeps the person's choice whatever its score, but suggests it only above the usual threshold", async () => {
    const { deps } = lookup(usdcPayment(WALLET, 20, "2026-12-12T00:00:00Z"));
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, paymentSignature: SIG }, deps, NOW + HOUR));
    expect(res.options).toHaveLength(1);
    expect(res.options[0]!.candidate.score).toBeLessThan(0.2);
    expect(res.options[0]!.candidate.reasons).toContain(CHOSEN_REASON);
    expect(res.suggested).toBeNull();
  });

  it("takes the token that fits the receipt best when the transaction moved two", async () => {
    // 50 USDC to the shop, and the rent of the shop's new token account in SOL.
    const tx = usdcPayment(WALLET, 50, "2026-12-10T19:56:00Z", {
      preBalances: [1_000_000_000n, 0n, 2_039_280n, 0n],
      postBalances: [997_955_720n, 0n, 2_039_280n, 2_039_280n],
    });
    const { deps } = lookup(tx);
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, paymentSignature: SIG }, deps, NOW));
    expect(res.options.map((o) => o.candidate.payment.token.symbol)).toEqual(["USDC"]);
  });

  it("counts SOL without the fee the wallet paid", async () => {
    const tx: PaymentTransaction = {
      ...usdcPayment(WALLET, 0),
      accountKeys: [WALLET, SHOP],
      preBalances: [3_000_000_000n, 0n],
      postBalances: [1_999_995_000n, 1_000_000_000n],
      preTokenBalances: [],
      postTokenBalances: [],
      blockTime: sec("2026-12-10T19:58:20Z"),
    };
    const { deps } = lookup(tx);
    const res = okResult(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, paymentSignature: SIG }, deps, NOW));
    expect(res.options[0]!.candidate.payment).toMatchObject({ amount: 1, token: { symbol: "SOL" }, to: SHOP });
    expect(res.suggested).toBe(SIG);
  });

  it("refuses a transaction that sent nothing from the connected wallet", async () => {
    const { deps } = lookup(usdcPayment(OTHER, 50));
    expect(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, paymentSignature: SIG }, deps, NOW)).toEqual({
      ok: false,
      error: { kind: "no_payments", message: "This transaction sent no USDC, USDT, SOL or SKR from the connected wallet.", retryable: false },
    });
  });

  it("refuses a transaction that sent only an unsupported token", async () => {
    const tx = usdcPayment(WALLET, 0, "2026-12-10T19:56:00Z", {
      preTokenBalances: [{ accountIndex: 2, mint: BONK, owner: WALLET, amount: 9_000_000_000n, decimals: 5 }],
      postTokenBalances: [
        { accountIndex: 2, mint: BONK, owner: WALLET, amount: 0n, decimals: 5 },
        { accountIndex: 3, mint: BONK, owner: SHOP, amount: 9_000_000_000n, decimals: 5 },
      ],
    });
    const { deps } = lookup(tx);
    const res = await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, paymentSignature: SIG }, deps, NOW);
    expect(res).toEqual({ ok: false, error: expect.objectContaining({ kind: "no_payments", message: expect.stringContaining("sent no USDC, USDT, SOL or SKR") }) });
  });

  it("refuses a transaction older than Solana's payment history, or without a block time", async () => {
    for (const tx of [usdcPayment(WALLET, 50, "2020-09-30T12:00:00Z"), { ...usdcPayment(WALLET, 50), blockTime: null }]) {
      const { deps } = lookup(tx);
      expect(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, paymentSignature: SIG }, deps, NOW)).toEqual({
        ok: false,
        error: { kind: "no_payments", message: expect.stringContaining("from October 2020 on"), retryable: false },
      });
    }
  });

  it("says when the transaction is not found, or failed", async () => {
    const missing = lookup(null);
    expect(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, paymentSignature: SIG }, missing.deps, NOW)).toEqual({
      ok: false,
      error: { kind: "no_payments", message: expect.stringContaining("No transaction with this signature"), retryable: false },
    });
    const failed = lookup({ ...usdcPayment(WALLET, 50), failed: true });
    expect(await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, paymentSignature: SIG }, failed.deps, NOW)).toEqual({
      ok: false,
      error: { kind: "no_payments", message: expect.stringContaining("failed"), retryable: false },
    });
  });

  it("does not read anything for text that cannot be a signature", async () => {
    const { deps, reads } = lookup(usdcPayment(WALLET, 50));
    const notSignature = "1".repeat(70);
    expect(isTransactionSignature(notSignature)).toBe(false);
    expect(isTransactionSignature(SIG)).toBe(true);
    const res = await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, paymentSignature: notSignature }, deps, NOW);
    expect(res.ok).toBe(false);
    expect(reads).toHaveLength(0);
  });

  it("test mode: looks for what left the sample's public payer, needs no receipt time, and marks the proof as a sample", async () => {
    const { deps } = lookup(usdcPayment(SAMPLE.payer, 50));
    const res = okResult(
      await runMatch({ wallet: WALLET, receipt: receipt({ time: null }), receiptHash: HASH, demo: true, paymentSignature: SIG }, deps, NOW),
    );
    const parsed = parseAttestationText(res.options[0]!.attestation.message)!;
    expect(parsed.sample).toEqual({ payer: SAMPLE.payer });
    expect(parsed.signer).toBe(WALLET);
    const own = lookup(usdcPayment(WALLET, 50));
    const refused = await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, demo: true, paymentSignature: SIG }, own.deps, NOW);
    expect(refused).toEqual({ ok: false, error: expect.objectContaining({ message: expect.stringContaining("sample's public payer") }) });
  });

  it("never looks up a pasted transaction for the sample, whose own payment is fixed (S3)", async () => {
    const { deps, reads, queries } = lookup(usdcPayment(SAMPLE.payer, 50));
    const res = await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, sample: true, paymentSignature: SIG }, deps, NOW);
    expect(res).toEqual({ ok: false, error: expect.objectContaining({ kind: "unknown", retryable: false, message: expect.stringContaining("own receipts only") }) });
    expect(reads).toHaveLength(0);
    expect(queries).toHaveLength(0);
  });

  it("refuses a currency without a price before reading the transaction", async () => {
    const { deps, reads } = lookup(usdcPayment(WALLET, 50));
    const res = await runMatch({ wallet: WALLET, receipt: receipt({ currency: "XYZ" }), receiptHash: HASH, paymentSignature: SIG }, deps, NOW);
    expect(res).toEqual({ ok: false, error: expect.objectContaining({ kind: "rate_unavailable" }) });
    expect(reads).toHaveLength(0);
  });

  it("offers a retry when the transaction cannot be read", async () => {
    const { deps } = world({});
    deps.transaction = async () => {
      throw new HttpError(0, "mainnet.helius-rpc.com", "mainnet.helius-rpc.com: getTransaction failed");
    };
    const res = await runMatch({ wallet: WALLET, receipt: receipt(), receiptHash: HASH, paymentSignature: SIG }, deps, NOW);
    expect(res).toEqual({ ok: false, error: expect.objectContaining({ kind: "network", retryable: true }) });
  });
});
