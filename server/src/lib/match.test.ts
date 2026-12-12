import { describe, expect, it } from "vitest";
import type { Granularity, Payment, ReceiptFields, TokenRef } from "./contract";
import { amountScore, dayScore, rankCandidates, scoreCeiling, scorePayment, timeScore, type ScoredPayment } from "./match";
import { receiptTimes } from "./time";

// Made-up receipts, payments and rates.
const USDC: TokenRef = { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", logoUrl: null };
const SOL: TokenRef = { symbol: "SOL", mint: null, logoUrl: null };

function receipt(over: Partial<ReceiptFields> = {}): ReceiptFields {
  return {
    date: "2026-12-10",
    time: "21:53",
    timeZone: "Europe/Kyiv",
    amount: 2215,
    currency: "UAH",
    merchant: "SAMPLE Bistro",
    unsure: [],
    ...over,
  };
}

let n = 0;
function payment(time: string, amount: number, token: TokenRef = USDC): Payment {
  const signature = `sig${++n}`;
  return { signature, time, token, amount, to: "Shop11111111111111111111111111111111111111", explorerUrl: `https://explorer.example/tx/${signature}` };
}

/** Scores a payment the way the service does: value = amount × the receipt-currency rate. */
function score(r: ReceiptFields, p: Payment, fiatRate: number, granularity: Granularity = "1m"): ScoredPayment {
  const { at, day } = receiptTimes(r);
  return scorePayment({ receipt: r, receiptAt: at, localDay: day, payment: p, value: Math.round(p.amount * fiatRate * 100) / 100, granularity });
}

describe("must-have cases", () => {
  it("a fee included in the paid amount is still a strong, suggested match, and says so", () => {
    const r = receipt({ timeZone: "America/New_York", time: "12:00", amount: 100, currency: "USD" });
    const paid = score(r, payment("2026-12-10T17:03:00Z", 101.8), 0.9999, "5m");
    expect(paid.reasons).toEqual(["3 min after the receipt time", "Amount 1.8% above the receipt: a card or network fee?"]);
    expect(paid.score).toBeGreaterThanOrEqual(0.8);
    const other = score(r, payment("2026-12-10T18:30:00Z", 40), 0.9999, "5m");
    expect(rankCandidates([other, paid], r).suggested).toBe(paid.payment.signature);
  });

  it("two similar payments in a row: both shown, each pointing at the other, none suggested", () => {
    const r = receipt();
    const a = score(r, payment("2026-12-10T19:55:00Z", 49.02), 45.2, "hourly");
    const b = score(r, payment("2026-12-10T19:57:00Z", 49.05), 45.2, "hourly");
    const { ranked, suggested } = rankCandidates([b, a], r);
    expect(suggested).toBeNull();
    expect(ranked.map((c) => c.payment.signature)).toEqual([a.payment.signature, b.payment.signature]);
    expect(ranked[0]!.reasons).toContain("Another payment of a similar amount at 21:57: check which one");
    expect(ranked[1]!.reasons).toContain("Another payment of a similar amount at 21:55: check which one");
  });

  it("a EUR receipt paid in USDC is compared in EUR", () => {
    const r = receipt({ date: "2026-12-08", time: "11:02", timeZone: "Europe/Lisbon", amount: 238.5, currency: "EUR" });
    // 259.30 USDC at 0.9198 EUR per USDC (0.9998 USD x 0.92 EUR per USD) = 238.50 EUR.
    const s = score(r, payment("2026-12-08T11:04:10Z", 259.3), 0.9998 * 0.92, "hourly");
    expect(s.reasons).toEqual(["2 min after the receipt time", "Amount within 0.1% at that hour's rate"]);
    expect(s.score).toBe(1);
    expect(rankCandidates([s], r).suggested).toBe(s.payment.signature);
  });

  it("a UAH receipt paid in SOL is compared in UAH at that minute's rate", () => {
    const r = receipt({ time: "21:14", amount: 1840 });
    // 0.8862 SOL at 50.1 USD and 41.5 UAH per USD = 1842.57 UAH: 0.14% above the receipt.
    const s = score(r, payment("2026-12-10T19:16:30Z", 0.8862, SOL), 50.1 * 41.5, "1m");
    expect(s.reasons).toEqual(["3 min after the receipt time", "Amount within 0.2% at that minute's rate"]);
    expect(s.score).toBe(1);
    // The same SOL two days later, when SOL is 8% lower, is no longer that receipt's payment.
    const later = score(r, payment("2026-12-12T19:16:30Z", 0.8862, SOL), 46.1 * 41.5, "1m");
    expect(later.reasons[1]).toBe("Amount 7.9% below the receipt at that minute's rate");
    expect(later.score).toBeLessThan(0.5);
  });

  it("the receipt's time zone decides: the same wall-clock time in Kyiv and Lisbon finds different payments", () => {
    const early = payment("2026-12-10T19:55:00Z", 49.02); // 21:55 in Kyiv
    const late = payment("2026-12-10T21:55:00Z", 49.02); // 21:55 in Lisbon
    const kyiv = receipt();
    const lisbon = receipt({ timeZone: "Europe/Lisbon" });
    const k = rankCandidates([score(kyiv, late, 45.2), score(kyiv, early, 45.2)], kyiv);
    const l = rankCandidates([score(lisbon, early, 45.2), score(lisbon, late, 45.2)], lisbon);
    expect(k.ranked[0]!.payment.signature).toBe(early.signature);
    expect(l.ranked[0]!.payment.signature).toBe(late.signature);
    expect(k.ranked[0]!.reasons[0]).toBe("2 min after the receipt time");
    expect(l.ranked[0]!.reasons[0]).toBe("2 min after the receipt time");
    expect(l.ranked[1]!.reasons[0]).toBe("118 min before the receipt time");
    // In Lisbon the other payment is two hours before the receipt: the late one is suggested.
    expect(l.suggested).toBe(late.signature);
    // In Kyiv the other payment of the same amount is only two hours later: left to the user.
    expect(k.suggested).toBeNull();
  });

  it("a receipt without a time is matched by its local day", () => {
    const r = receipt({ time: null });
    const sameDay = score(r, payment("2026-12-10T08:00:00Z", 49.02), 45.2);
    expect(sameDay.reasons[0]).toBe("Same day as the receipt (no time printed)");
    expect(sameDay.offsetMs).toBeNull();
    expect(sameDay.score).toBeGreaterThanOrEqual(0.9);
    expect(rankCandidates([sameDay], r).suggested).toBe(sameDay.payment.signature);
    // 23:30 Kyiv on the 10th is 21:30Z: still the same local day.
    expect(score(r, payment("2026-12-10T21:30:00Z", 49.02), 45.2).reasons[0]).toBe("Same day as the receipt (no time printed)");
    const nextDay = score(r, payment("2026-12-10T22:30:00Z", 49.02), 45.2);
    expect(nextDay.reasons[0]).toBe("Paid the day after the receipt");
    expect(nextDay.score).toBeLessThan(0.8);
    expect(rankCandidates([nextDay], r).suggested).toBeNull();
  });
});

describe("more edge cases", () => {
  it("a payment a few minutes before the printed time (the till printed after paying) is a full match", () => {
    const s = score(receipt(), payment("2026-12-10T19:49:00Z", 49.0), 45.2);
    expect(s.reasons[0]).toBe("4 min before the receipt time");
    expect(s.score).toBe(1);
  });

  it("words the time distance in minutes, hours or days", () => {
    const r = receipt();
    expect(score(r, payment("2026-12-10T19:53:40Z", 49), 45.2).reasons[0]).toBe("Within a minute of the receipt time");
    expect(score(r, payment("2026-12-10T21:30:00Z", 49), 45.2).reasons[0]).toBe("97 min after the receipt time");
    expect(score(r, payment("2026-12-10T21:58:00Z", 49), 45.2).reasons[0]).toBe("2 h after the receipt time");
    expect(score(r, payment("2026-12-11T06:00:00Z", 49), 45.2).reasons[0]).toBe("10 h after the receipt time");
    expect(score(r, payment("2026-12-11T19:00:00Z", 49), 45.2).reasons[0]).toBe("Paid the day after the receipt");
    expect(score(r, payment("2026-12-12T19:00:00Z", 49), 45.2).reasons[0]).toBe("Paid 2 days after the receipt");
  });

  it("an exact amount two days later is possible, not strong", () => {
    const s = score(receipt(), payment("2026-12-12T19:50:00Z", 49.0), 45.2);
    expect(s.score).toBeGreaterThanOrEqual(0.5);
    expect(s.score).toBeLessThan(0.8);
  });

  it("a tip on top is possible but never suggested; paying less than the total costs more than a fee", () => {
    const r = receipt({ amount: 100, currency: "USD", timeZone: "UTC", time: "12:00" });
    const tip = score(r, payment("2026-12-10T12:02:00Z", 110), 1);
    expect(tip.reasons[1]).toBe("Amount 10% above the receipt: a tip or a fee?");
    expect(tip.score).toBeGreaterThanOrEqual(0.5);
    expect(rankCandidates([tip], r).suggested).toBeNull();
    const less = score(r, payment("2026-12-10T12:02:00Z", 98), 1);
    expect(less.reasons[1]).toBe("Amount 2% below the receipt at that minute's rate");
    const fee = score(r, payment("2026-12-10T12:02:00Z", 102), 1);
    expect(fee.score).toBeGreaterThan(less.score);
  });

  it("far-off amounts score near zero whatever the time", () => {
    const r = receipt({ amount: 100, currency: "USD", timeZone: "UTC", time: "12:00" });
    expect(score(r, payment("2026-12-10T12:00:30Z", 60), 1).score).toBeLessThan(0.2);
    expect(score(r, payment("2026-12-10T12:00:30Z", 150), 1).score).toBe(0);
    expect(score(r, payment("2026-12-10T12:00:30Z", 100), 1).reasons[1]).toBe("Amount within 0.1% at that minute's rate");
  });

  it("names the rate's real step in the wording", () => {
    const r = receipt({ amount: 100, currency: "USD", timeZone: "UTC", time: "12:00" });
    const p = payment("2026-12-10T12:01:00Z", 100.3);
    expect(score(r, p, 1, "5m").reasons[1]).toBe("Amount within 0.3% at that 5-minute rate");
    expect(score(r, p, 1, "hourly").reasons[1]).toBe("Amount within 0.3% at that hour's rate");
    expect(score(r, p, 1, "daily").reasons[1]).toBe("Amount within 0.3% at that day's rate");
    // Rounded up, never closer than it is: 0.41% reads 0.5%.
    expect(score(r, payment("2026-12-10T12:01:00Z", 100.41), 1).reasons[1]).toBe("Amount within 0.5% at that minute's rate");
  });

  it("names the other payment's local day when it is not the receipt's", () => {
    const r = receipt();
    const a = score(r, payment("2026-12-10T19:55:00Z", 49.02), 45.2);
    const b = score(r, payment("2026-12-11T19:20:00Z", 49.02), 45.2);
    const { ranked } = rankCandidates([a, b], r);
    expect(ranked[0]!.reasons).toContain("Another payment of a similar amount at 21:20 on Dec 11: check which one");
  });

  it("counts several similar payments", () => {
    const r = receipt();
    const all = ["19:55", "19:56", "19:58"].map((t) => score(r, payment(`2026-12-10T${t}:00Z`, 49.02), 45.2));
    const { ranked } = rankCandidates(all, r);
    expect(ranked[0]!.reasons.at(-1)).toBe("2 other payments of a similar amount, one at 21:56: check which one");
  });

  it("an amount that does not resemble the receipt gets no similar-amount warning", () => {
    const r = receipt();
    const a = score(r, payment("2026-12-10T19:55:00Z", 49.02), 45.2);
    const b = score(r, payment("2026-12-10T19:56:00Z", 30), 45.2);
    const { ranked, suggested } = rankCandidates([a, b], r);
    expect(ranked[0]!.reasons).toHaveLength(2);
    expect(suggested).toBe(a.payment.signature);
  });
});

describe("suggestion rule", () => {
  const r = receipt({ amount: 100, currency: "USD", timeZone: "UTC", time: "12:00" });
  const fake = (s: number, i: number): ScoredPayment => ({
    payment: payment(`2026-12-10T12:0${i}:00Z`, 1),
    score: s,
    reasons: [],
    deviation: 1,
    amountScore: s,
    timeScore: 1,
    offsetMs: i * 60_000,
  });

  it("needs a score of at least 0.8 and a lead of at least 0.15", () => {
    expect(rankCandidates([fake(0.95, 1), fake(0.8, 2)], r).suggested).not.toBeNull();
    expect(rankCandidates([fake(0.95, 1), fake(0.81, 2)], r).suggested).toBeNull();
    expect(rankCandidates([fake(0.79, 1)], r).suggested).toBeNull();
    expect(rankCandidates([fake(0.8, 1)], r).suggested).not.toBeNull();
    expect(rankCandidates([], r).suggested).toBeNull();
  });

  it("never suggests when told not to", () => {
    expect(rankCandidates([fake(1, 1)], r, { allowSuggestion: false }).suggested).toBeNull();
  });

  it("treats the best score an unread or unpriced payment could reach as a runner-up", () => {
    expect(rankCandidates([fake(1, 1)], r, { unscoredCeiling: 0.85 }).suggested).not.toBeNull();
    expect(rankCandidates([fake(1, 1)], r, { unscoredCeiling: 0.86 }).suggested).toBeNull();
    expect(rankCandidates([fake(1, 1), fake(0.9, 2)], r, { unscoredCeiling: 0.5 }).suggested).toBeNull();
  });

  it("orders by score, then by closeness in time", () => {
    const { ranked } = rankCandidates([fake(0.5, 5), fake(0.9, 3), fake(0.9, 1)], r);
    expect(ranked.map((c) => [c.score, c.offsetMs])).toEqual([
      [0.9, 60_000],
      [0.9, 180_000],
      [0.5, 300_000],
    ]);
  });
});

describe("score ceiling for payments that could not be scored", () => {
  const r = receipt(); // 21:53 Kyiv = 19:53Z
  const t = (iso: string) => Date.parse(iso);

  it("is 1 for any range that touches the receipt time, lower the farther the range starts", () => {
    expect(scoreCeiling(t("2026-12-10T19:00:00Z"), t("2026-12-10T20:00:00Z"), t("2026-12-10T19:53:00Z"), r)).toBe(1);
    expect(scoreCeiling(t("2026-12-10T19:53:00Z") + 8 * 3_600_000, t("2026-12-12T19:53:00Z"), t("2026-12-10T19:53:00Z"), r)).toBe(0.85);
    expect(scoreCeiling(t("2026-12-11T19:53:00Z"), t("2026-12-12T19:53:00Z"), t("2026-12-10T19:53:00Z"), r)).toBe(0.76);
    expect(scoreCeiling(t("2026-12-10T17:53:00Z"), t("2026-12-10T18:53:00Z"), t("2026-12-10T19:53:00Z"), r)).toBe(0.8);
  });

  it("follows the local day for a receipt without a time", () => {
    const noTime = receipt({ time: null });
    expect(scoreCeiling(t("2026-12-10T21:00:00Z"), t("2026-12-11T05:00:00Z"), null, noTime)).toBe(0.96);
    expect(scoreCeiling(t("2026-12-11T05:00:00Z"), t("2026-12-12T05:00:00Z"), null, noTime)).toBe(0.76);
    expect(scoreCeiling(t("2026-12-09T20:00:00Z"), t("2026-12-09T21:59:00Z"), null, noTime)).toBe(0.72);
  });
});

describe("score curves", () => {
  it("amount: 1 within 0.5%, fees cost little, tips more, paying less the most, nothing beyond", () => {
    expect(amountScore(0)).toBe(1);
    expect(amountScore(0.005)).toBe(1);
    expect(amountScore(-0.005)).toBe(1);
    expect(amountScore(0.03)).toBeCloseTo(0.85, 10);
    expect(amountScore(-0.03)).toBeCloseTo(0.75, 10);
    expect(amountScore(0.2)).toBeCloseTo(0.35, 10);
    expect(amountScore(0.4)).toBeCloseTo(0, 10);
    expect(amountScore(-0.3)).toBeCloseTo(0, 10);
    expect(amountScore(Number.POSITIVE_INFINITY)).toBe(0);
    for (let d = 0; d < 0.5; d += 0.01) {
      expect(amountScore(d + 0.01)).toBeLessThanOrEqual(amountScore(d) + 1e-12);
      expect(amountScore(-d - 0.01)).toBeLessThanOrEqual(amountScore(-d) + 1e-12);
    }
  });

  it("time: flat around the receipt, continuous, falling with distance", () => {
    expect(timeScore(0)).toBe(1);
    expect(timeScore(-10)).toBe(1);
    expect(timeScore(20)).toBe(1);
    expect(timeScore(120)).toBeCloseTo(0.7, 10);
    expect(timeScore(1440)).toBeCloseTo(0.4, 10);
    expect(timeScore(2880)).toBeCloseTo(0.25, 10);
    expect(timeScore(-60)).toBeCloseTo(0.5, 10);
    expect(timeScore(-120)).toBeCloseTo(0.3, 10);
    for (let m = 20; m < 3000; m += 7) expect(timeScore(m + 7)).toBeLessThanOrEqual(timeScore(m) + 1e-12);
    for (let m = -10; m > -200; m -= 7) expect(timeScore(m - 7)).toBeLessThanOrEqual(timeScore(m) + 1e-12);
    expect(dayScore(0)).toBeGreaterThan(dayScore(1));
    expect(dayScore(1)).toBeGreaterThan(dayScore(2));
  });
});
