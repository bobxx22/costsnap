import { describe, expect, it } from "vitest";
import { SOL, SPL_TOKENS, TOKENS, USDC, USDT, tokenByMint, tokenFromRef, tokenRef, SKR } from "./tokens";

describe("tokens", () => {
  it("lists USDC, USDT, native SOL and SKR with their mints, CoinGecko ids and decimals", () => {
    expect(TOKENS.map((t) => [t.symbol, t.mint, t.coingeckoId, t.decimals])).toEqual([
      ["USDC", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "usd-coin", 6],
      ["USDT", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", "tether", 6],
      ["SOL", null, "solana", 9],
      ["SKR", "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3", "seeker", 6],
    ]);
    expect(SPL_TOKENS).toEqual([USDC, USDT, SKR]);
  });

  it("uses the dust limits of the search", () => {
    expect(SOL.minAmount).toBe(0.001);
    expect(USDC.minAmount).toBe(0.01);
    expect(USDT.minAmount).toBe(0.01);
  });

  it("maps between TokenRef and the supported token", () => {
    expect(tokenRef(SOL)).toEqual({ symbol: "SOL", mint: null, logoUrl: null });
    expect(tokenFromRef(tokenRef(USDT))).toBe(USDT);
    expect(tokenFromRef({ symbol: "SOL", mint: null })).toBe(SOL);
    expect(tokenFromRef({ symbol: "BONK", mint: null })).toBeUndefined();
    expect(tokenFromRef({ symbol: "USDC", mint: "So11111111111111111111111111111111111111112" })).toBeUndefined();
    expect(tokenByMint(USDC.mint!)).toBe(USDC);
  });
});
