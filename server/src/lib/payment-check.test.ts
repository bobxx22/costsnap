import { createSolanaRpc } from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readPaymentTransaction, tokensLeft, type PaymentTransaction } from "./payment-check";

// Wallets, accounts and amounts below are made up for the tests.
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SHOP = "Shop11111111111111111111111111111111111111";
const OTHER = "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

function tx(over: Partial<PaymentTransaction> = {}): PaymentTransaction {
  return {
    blockTime: 1_800_000_000,
    failed: false,
    fee: 5_000n,
    accountKeys: [WALLET, SHOP],
    preBalances: [2_000_000_000n, 1_000_000_000n],
    postBalances: [1_999_995_000n, 1_000_000_000n],
    preTokenBalances: [],
    postTokenBalances: [],
    ...over,
  };
}

const balance = (accountIndex: number, mint: string, owner: string | null, amount: bigint, decimals = 6) => ({
  accountIndex,
  mint,
  owner,
  amount,
  decimals,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("what left the payer in one transaction", () => {
  it("counts SOL without the fee the payer paid, sent to the account that gained most", () => {
    const keys = [WALLET, SHOP, OTHER];
    const t = tx({ accountKeys: keys, preBalances: [3_000_000_000n, 0n, 0n], postBalances: [1_499_995_000n, 1_490_000_000n, 10_000_000n] });
    expect(tokensLeft(t, WALLET)).toEqual([{ token: expect.objectContaining({ symbol: "SOL" }), amount: 1.5, to: SHOP }]);
    // Only the fee left: nothing was sent.
    expect(tokensLeft(tx(), WALLET)).toEqual([]);
    // A payer that is not the fee payer pays no fee.
    const second = tx({ accountKeys: [OTHER, WALLET, SHOP], preBalances: [1_000_000n, 500_000_000n, 0n], postBalances: [995_000n, 250_000_000n, 250_000_000n] });
    expect(tokensLeft(second, WALLET)).toEqual([{ token: expect.objectContaining({ symbol: "SOL" }), amount: 0.25, to: SHOP }]);
  });

  it("counts SPL tokens by owner, across the owner's token accounts", () => {
    const t = tx({
      accountKeys: [WALLET, SHOP, "A1", "A2", "A3"],
      preTokenBalances: [balance(2, USDC, WALLET, 30_000_000n), balance(3, USDC, WALLET, 25_000_000n), balance(4, USDC, SHOP, 1_000_000n)],
      postTokenBalances: [balance(2, USDC, WALLET, 0n), balance(3, USDC, WALLET, 5_000_000n), balance(4, USDC, SHOP, 51_000_000n)],
    });
    expect(tokensLeft(t, WALLET)).toEqual([{ token: expect.objectContaining({ symbol: "USDC" }), amount: 50, to: SHOP }]);
  });

  it("names the new token account's owner as the recipient when the account was created in the transaction", () => {
    const t = tx({
      preTokenBalances: [balance(2, USDT, WALLET, 10_000_000n)],
      postTokenBalances: [balance(2, USDT, WALLET, 2_500_000n), balance(3, USDT, SHOP, 7_500_000n)],
    });
    expect(tokensLeft(t, WALLET)).toEqual([{ token: expect.objectContaining({ symbol: "USDT" }), amount: 7.5, to: SHOP }]);
  });

  it("leaves out unsupported tokens, tokens that came in, and balances without an owner", () => {
    const t = tx({
      preTokenBalances: [balance(2, BONK, WALLET, 9_000_000n, 5), balance(3, USDC, WALLET, 0n), balance(4, USDT, null, 9_000_000n)],
      postTokenBalances: [balance(2, BONK, WALLET, 0n, 5), balance(3, USDC, WALLET, 7_000_000n), balance(4, USDT, null, 0n)],
    });
    expect(tokensLeft(t, WALLET)).toEqual([]);
    expect(tokensLeft(t, OTHER)).toEqual([]);
  });
});

describe("reading one transaction", () => {
  it("asks for it parsed, with every transaction version, and keeps the balances", async () => {
    const bodies: Array<{ method: string; params: unknown[] }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
        bodies.push(body);
        const result = body.params[0] === "Missing1" ? null : {
          slot: 300_000_000,
          blockTime: 1_800_000_000,
          meta: {
            err: null,
            fee: 5000,
            preBalances: [2_000_000_000, 0],
            postBalances: [1_999_995_000, 0],
            preTokenBalances: [{ accountIndex: 2, mint: USDC, owner: WALLET, uiTokenAmount: { amount: "50000000", decimals: 6, uiAmount: 50, uiAmountString: "50" } }],
            postTokenBalances: [{ accountIndex: 2, mint: USDC, owner: WALLET, uiTokenAmount: { amount: "0", decimals: 6, uiAmount: 0, uiAmountString: "0" } }],
          },
          transaction: {
            message: {
              accountKeys: [
                { pubkey: WALLET, signer: true, writable: true, source: "transaction" },
                { pubkey: SHOP, signer: false, writable: true, source: "lookupTable" },
              ],
            },
          },
          version: 0,
        };
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { headers: { "content-type": "application/json" } });
      }),
    );
    const rpc = createSolanaRpc("https://rpc.example.test");
    expect(await readPaymentTransaction(rpc, "Found1")).toEqual({
      blockTime: 1_800_000_000,
      failed: false,
      fee: 5000n,
      accountKeys: [WALLET, SHOP],
      preBalances: [2_000_000_000n, 0n],
      postBalances: [1_999_995_000n, 0n],
      preTokenBalances: [{ accountIndex: 2, mint: USDC, owner: WALLET, amount: 50_000_000n, decimals: 6 }],
      postTokenBalances: [{ accountIndex: 2, mint: USDC, owner: WALLET, amount: 0n, decimals: 6 }],
    });
    expect(bodies[0]).toMatchObject({
      method: "getTransaction",
      params: ["Found1", { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" }],
    });
    expect(await readPaymentTransaction(rpc, "Missing1")).toBeNull();
  });
});
