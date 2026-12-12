import { describe, expect, it } from "vitest";
import { HeliusRpcError, getOutgoingSolTransfers } from "./helius";
import { MemoryCache } from "./http";

// Made-up rows in the documented getTransfersByAddress shape.
const WALLET = "Wa11etAddress1111111111111111111111111111111";
const NATIVE = "So11111111111111111111111111111111111111111";
const RPC = "https://rpc.example.test/?api-key=not-real";

function row(i: number, extra: Record<string, unknown> = {}) {
  return {
    signature: `sig${i}`,
    slot: 1000 + i,
    blockTime: 1_800_000_000 + i * 60,
    type: "transfer",
    fromUserAccount: WALLET,
    toUserAccount: `Recipient${i}`,
    mint: NATIVE,
    amount: String(250_000_000 * i),
    decimals: 9,
    uiAmount: String(0.25 * i),
    confirmationStatus: "finalized",
    transactionIdx: 1,
    instructionIdx: 2,
    innerInstructionIdx: 0,
    ...extra,
  };
}

function setup(pages: Array<{ data?: unknown[]; paginationToken?: string | null } | { error: { code: number; message: string } }>) {
  const bodies: Array<{ method: string; params: [string, Record<string, unknown>] }> = [];
  let i = 0;
  const fetchFn = async (_input: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const page = pages[Math.min(i++, pages.length - 1)]!;
    const body = "error" in page ? { jsonrpc: "2.0", id: 1, error: page.error } : { jsonrpc: "2.0", id: 1, result: page };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { fetchFn, bodies };
}

describe("outgoing SOL from Helius", () => {
  it("asks for native SOL sent by the wallet in the window, oldest first, and follows the pagination token", async () => {
    const { fetchFn, bodies } = setup([
      { data: [row(1), row(2)], paginationToken: "t2" },
      { data: [row(3)], paginationToken: null },
    ]);
    const res = await getOutgoingSolTransfers(WALLET, 1_800_000_000, 1_800_003_600, { fetch: fetchFn, rpcUrl: RPC });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]!.method).toBe("getTransfersByAddress");
    expect(bodies[0]!.params).toEqual([
      WALLET,
      {
        direction: "out",
        mint: NATIVE,
        solMode: "separate",
        filters: { blockTime: { gte: 1_800_000_000, lte: 1_800_003_600 } },
        limit: 100,
        sortOrder: "asc",
      },
    ]);
    expect(bodies[1]!.params[1].paginationToken).toBe("t2");
    expect(res.truncated).toBe(false);
    expect(res.transfers.map((t) => [t.signature, t.amount, t.to, t.timeMs])).toEqual([
      ["sig1", 0.25, "Recipient1", 1_800_000_060_000],
      ["sig2", 0.5, "Recipient2", 1_800_000_120_000],
      ["sig3", 0.75, "Recipient3", 1_800_000_180_000],
    ]);
  });

  it("reads only base58 signatures and addresses", async () => {
    const { fetchFn } = setup([{ data: [row(1, { signature: "sig1\nforged" }), row(2, { toUserAccount: "Recipient 2/evil" })] }]);
    const res = await getOutgoingSolTransfers(WALLET, 1_800_000_000, 1_800_003_600, { fetch: fetchFn, rpcUrl: RPC });
    expect(res.transfers.map((t) => [t.signature, t.to])).toEqual([["sig2", ""]]);
  });

  it("keeps several movements of one transaction, drops repeated rows, other mints and other senders", async () => {
    const { fetchFn } = setup([
      {
        data: [
          row(1),
          row(1, { innerInstructionIdx: 1, toUserAccount: "Tip", amount: "1000000" }),
          row(1),
          row(2, { mint: "So11111111111111111111111111111111111111112" }),
          row(3, { fromUserAccount: "SomeoneElse" }),
          row(4, { amount: "not a number", uiAmount: "0.125" }),
        ],
      },
    ]);
    const res = await getOutgoingSolTransfers(WALLET, 1_800_000_000, 1_800_003_600, { fetch: fetchFn, rpcUrl: RPC });
    expect(res.transfers.map((t) => [t.signature, t.to, t.amount])).toEqual([
      ["sig1", "Recipient1", 0.25],
      ["sig1", "Tip", 0.001],
      ["sig4", "Recipient4", 0.125],
    ]);
  });

  it("stops at the page cap, drops the newest second read (it may be partial) and says up to where it is complete", async () => {
    const { fetchFn, bodies } = setup([
      { data: [row(1), row(2)], paginationToken: "p2" },
      { data: [row(3), row(4, { blockTime: 1_800_000_180 })], paginationToken: "p3" },
    ]);
    const res = await getOutgoingSolTransfers(WALLET, 1_800_000_000, 1_800_003_600, { fetch: fetchFn, rpcUrl: RPC, maxPages: 2 });
    expect(bodies).toHaveLength(2);
    expect(res.truncated).toBe(true);
    // sig3 and sig4 share the newest second read: the transaction there may continue on the unread page.
    expect(res.transfers.map((t) => t.signature)).toEqual(["sig1", "sig2"]);
    expect(res.coveredToSec).toBe(1_800_000_179);
  });

  it("is complete to the window's end when no page cap was hit", async () => {
    const { fetchFn } = setup([{ data: [row(1)], paginationToken: null }]);
    const res = await getOutgoingSolTransfers(WALLET, 1_800_000_000, 1_800_003_600, { fetch: fetchFn, rpcUrl: RPC });
    expect(res).toMatchObject({ truncated: false, coveredToSec: 1_800_003_600 });
  });

  it("turns a JSON-RPC error into HeliusRpcError without the endpoint", async () => {
    const { fetchFn } = setup([{ error: { code: -32429, message: "rate limited" } }]);
    const err = await getOutgoingSolTransfers(WALLET, 1_800_000_000, 1_800_003_600, { fetch: fetchFn, rpcUrl: RPC }).catch((e) => e);
    expect(err).toBeInstanceOf(HeliusRpcError);
    expect(err.code).toBe(-32429);
    expect(err.message).not.toContain("api-key");
  });

  it("shares one read between identical calls through the cache", async () => {
    const { fetchFn, bodies } = setup([{ data: [row(1)] }]);
    const cache = new MemoryCache();
    await getOutgoingSolTransfers(WALLET, 1_800_000_000, 1_800_003_600, { fetch: fetchFn, rpcUrl: RPC, cache });
    await getOutgoingSolTransfers(WALLET, 1_800_000_000, 1_800_003_600, { fetch: fetchFn, rpcUrl: RPC, cache });
    expect(bodies).toHaveLength(1);
  });
});
