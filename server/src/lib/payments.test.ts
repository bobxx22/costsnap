import { describe, expect, it } from "vitest";
import type { TransfersQuery, WalletTransfer, WalletTransfersResult } from "./coingecko";
import type { SolTransfer } from "./helius";
import { findOutgoingPayments, uncovered, type PaymentsDeps } from "./payments";

// Made-up wallets, signatures and amounts.
const WALLET = "Wa11etAddress1111111111111111111111111111111";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const SKR = "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3";
const T0 = Date.parse("2026-12-10T19:00:00Z");
const FROM = T0 / 1000;
const TO = FROM + 6 * 3600;

let rowId = 0;
function spl(mint: string, signature: string, minute: number, amount: number, extra: Partial<WalletTransfer> = {}): WalletTransfer {
  return {
    id: `row${++rowId}`,
    signature,
    timeMs: T0 + minute * 60_000,
    direction: "out",
    tokenAddress: mint,
    symbol: mint === USDC ? "USDC" : "USDT",
    amount,
    from: WALLET,
    to: "Shop11111111111111111111111111111111111111",
    ...extra,
  };
}

function sol(signature: string, minute: number, amount: number, to = "Shop11111111111111111111111111111111111111"): SolTransfer {
  return { signature, timeMs: T0 + minute * 60_000, from: WALLET, to, amount, key: `${signature}:${to}:${amount}:${++rowId}` };
}

function deps(
  byMint: Record<string, WalletTransfer[]>,
  solRows: SolTransfer[],
  opts: {
    /** A CoinGecko read stopped by the page cap: complete only from this second. */
    cgCoveredFrom?: (q: TransfersQuery) => number | undefined;
    /** The Helius read stopped by the page cap: complete only up to this second. */
    solCoveredTo?: number;
  } = {},
) {
  const queries: TransfersQuery[] = [];
  const solCalls: Array<[string, number, number]> = [];
  const d: PaymentsDeps = {
    coingecko: {
      walletTransfers: async (q): Promise<WalletTransfersResult> => {
        queries.push(q);
        const rows = (byMint[q.token ?? ""] ?? []).filter((r) => r.timeMs >= q.fromSec * 1000 && r.timeMs <= q.toSec * 1000);
        const coveredFrom = opts.cgCoveredFrom?.(q);
        return { transfers: rows, truncated: coveredFrom !== undefined, coveredFromSec: coveredFrom ?? q.fromSec };
      },
    },
    solTransfers: async (wallet, fromSec, toSec) => {
      solCalls.push([wallet, fromSec, toSec]);
      return { transfers: solRows, truncated: opts.solCoveredTo !== undefined, coveredToSec: opts.solCoveredTo ?? toSec };
    },
    explorerUrl: (s) => `https://explorer.example/tx/${s}`,
  };
  return { d, queries, solCalls };
}

describe("outgoing payments", () => {
  it("asks CoinGecko once per SPL token and Helius for SOL, and returns payments oldest first", async () => {
    const { d, queries, solCalls } = deps(
      { [USDC]: [spl(USDC, "sigB", 30, 49.02)], [USDT]: [spl(USDT, "sigC", 45, 12.5)] },
      [sol("sigA", 10, 0.8)],
    );
    const res = await findOutgoingPayments(WALLET, FROM, TO, d);
    expect(queries.map((q) => [q.token, q.direction, q.fromSec, q.toSec, q.wallet])).toEqual([
      [USDC, "out", FROM, TO, WALLET],
      [USDT, "out", FROM, TO, WALLET],
      [SKR, "out", FROM, TO, WALLET],
    ]);
    expect(solCalls).toEqual([[WALLET, FROM, TO]]);
    expect(res.truncated).toBe(false);
    expect(res.payments).toEqual([
      {
        signature: "sigA",
        time: "2026-12-10T19:10:00Z",
        token: { symbol: "SOL", mint: null, logoUrl: null },
        amount: 0.8,
        to: "Shop11111111111111111111111111111111111111",
        explorerUrl: "https://explorer.example/tx/sigA",
      },
      expect.objectContaining({ signature: "sigB", amount: 49.02, token: { symbol: "USDC", mint: USDC, logoUrl: null } }),
      expect.objectContaining({ signature: "sigC", amount: 12.5, token: { symbol: "USDT", mint: USDT, logoUrl: null } }),
    ]);
  });

  it("adds up one token's movements in one transaction: price and fee are one payment", async () => {
    const { d } = deps(
      {
        [USDC]: [
          spl(USDC, "sigPay", 5, 0.1, { to: "FeeCollector1111111111111111111111111111111" }),
          spl(USDC, "sigPay", 5, 0.2, { to: "FeeCollector1111111111111111111111111111111" }),
          spl(USDC, "sigPay", 5, 48.7),
        ],
      },
      [sol("sigSol", 7, 0.5), sol("sigSol", 7, 0.0002, "JitoTip111111111111111111111111111111111111")],
    );
    const res = await findOutgoingPayments(WALLET, FROM, TO, d);
    expect(res.payments.map((p) => [p.signature, p.token.symbol, p.amount, p.to])).toEqual([
      ["sigPay", "USDC", 49, "Shop11111111111111111111111111111111111111"],
      ["sigSol", "SOL", 0.5002, "Shop11111111111111111111111111111111111111"],
    ]);
  });

  it("skips transfers to the wallet itself, dust, incoming rows and rows sent by someone else", async () => {
    const { d } = deps(
      {
        [USDC]: [
          spl(USDC, "sigSelf", 1, 25, { to: WALLET }),
          spl(USDC, "sigDust", 2, 0.009),
          spl(USDC, "sigIn", 3, 30, { direction: "in" }),
          spl(USDC, "sigOther", 4, 30, { from: "SomeoneElse111111111111111111111111111111111" }),
          spl(USDC, "sigCent", 5, 0.01),
        ],
      },
      [sol("sigSolDust", 6, 0.0009), sol("sigSolSmall", 8, 0.001), sol("sigWrap", 9, 2, WALLET)],
    );
    const res = await findOutgoingPayments(WALLET, FROM, TO, d);
    expect(res.payments.map((p) => p.signature)).toEqual(["sigCent", "sigSolSmall"]);
  });

  it("keeps two tokens of one transaction apart (a USDC payment and SOL rent)", async () => {
    const { d } = deps({ [USDC]: [spl(USDC, "sigBoth", 5, 20)] }, [sol("sigBoth", 5, 0.00203928)]);
    const res = await findOutgoingPayments(WALLET, FROM, TO, d);
    expect(res.payments.map((p) => [p.signature, p.token.symbol])).toEqual([
      ["sigBoth", "SOL"],
      ["sigBoth", "USDC"],
    ]);
  });

  it("reports the parts a capped read missed, from either source", async () => {
    // Helius reads oldest first: the newest part is missing. CoinGecko reads newest first: the oldest part is.
    const helius = deps({}, [sol("s", 1, 1)], { solCoveredTo: FROM + 3600 });
    const h = await findOutgoingPayments(WALLET, FROM, TO, helius.d);
    expect(h.truncated).toBe(true);
    expect(h.gaps).toEqual([{ fromSec: FROM + 3601, toSec: TO }]);
    const cg = deps({ [USDC]: [spl(USDC, "s", 1, 1)] }, [], { cgCoveredFrom: (q) => (q.token === USDT ? FROM + 7200 : undefined) });
    const c = await findOutgoingPayments(WALLET, FROM, TO, cg.d);
    expect(c.gaps).toEqual([{ fromSec: FROM, toSec: FROM + 7199 }]);
    const complete = await findOutgoingPayments(WALLET, FROM, TO, deps({}, [sol("s", 1, 1)]).d);
    expect(complete).toMatchObject({ truncated: false, gaps: [] });
  });

  it("reads the part next to the receipt again on its own when a busy wallet hits the page cap", async () => {
    const near = spl(USDC, "sigNear", 20, 49.02);
    const late = spl(USDC, "sigLate", 300, 10);
    // The full window is complete only from 4 h on; the first 2 h, read on their own, are complete.
    const { d, queries } = deps({ [USDC]: [near, late] }, [], {
      cgCoveredFrom: (q) => (q.token === USDC && q.toSec === TO ? FROM + 4 * 3600 : undefined),
    });
    const full = d.coingecko.walletTransfers;
    d.coingecko.walletTransfers = async (q) => {
      const res = await full(q);
      // Like the real read, the capped full window does not hold the older row.
      return q.toSec === TO ? { ...res, transfers: res.transfers.filter((t) => t.signature !== "sigNear") } : res;
    };
    const res = await findOutgoingPayments(WALLET, FROM, TO, d, { priorityToSec: FROM + 2 * 3600 });
    expect(queries.filter((q) => q.token === USDC).map((q) => [q.fromSec, q.toSec])).toEqual([
      [FROM, TO],
      [FROM, FROM + 2 * 3600],
    ]);
    expect(res.payments.map((p) => p.signature)).toEqual(["sigNear", "sigLate"]);
    expect(res.gaps).toEqual([{ fromSec: FROM + 2 * 3600 + 1, toSec: FROM + 4 * 3600 - 1 }]);
  });

  it("returns nothing for an empty window without calling anyone", async () => {
    const { d, queries, solCalls } = deps({}, []);
    expect(await findOutgoingPayments(WALLET, TO, TO, d)).toEqual({ payments: [], truncated: false, gaps: [] });
    expect(queries).toHaveLength(0);
    expect(solCalls).toHaveLength(0);
  });

  it("subtracts covered ranges from the window", () => {
    const w = { fromSec: 0, toSec: 100 };
    expect(uncovered(w, [w])).toEqual([]);
    expect(uncovered(w, [{ fromSec: 50, toSec: 100 }])).toEqual([{ fromSec: 0, toSec: 49 }]);
    expect(uncovered(w, [{ fromSec: 20, toSec: 30 }])).toEqual([
      { fromSec: 0, toSec: 19 },
      { fromSec: 31, toSec: 100 },
    ]);
    expect(uncovered(w, [{ fromSec: 0, toSec: 10 }, { fromSec: 60, toSec: 100 }])).toEqual([{ fromSec: 11, toSec: 59 }]);
    expect(uncovered(w, [{ fromSec: 101, toSec: 100 }])).toEqual([w]);
    expect(uncovered(w, [{ fromSec: 200, toSec: 300 }])).toEqual([w]);
  });

  it("links each payment to the explorer by default", async () => {
    const { d } = deps({ [USDC]: [spl(USDC, "sigLink", 1, 5)] }, []);
    delete d.explorerUrl;
    const res = await findOutgoingPayments(WALLET, FROM, TO, d);
    expect(res.payments[0]!.explorerUrl).toMatch(/^https:\/\/explorer\.solana\.com\/tx\/sigLink/);
  });
});
