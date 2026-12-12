/**
 * Tokens a receipt can be paid with. Only these are searched and priced.
 */

import type { TokenRef } from "./contract";

export type TokenSymbol = "USDC" | "USDT" | "SOL" | "SKR";

export interface SupportedToken {
  symbol: TokenSymbol;
  /** SPL mint, or null for native SOL. */
  mint: string | null;
  /** CoinGecko coin id, for market charts and current prices. */
  coingeckoId: string;
  decimals: number;
  /** Smaller amounts are dust (fees, rent, spam), never a receipt's payment. */
  minAmount: number;
}

export const USDC: SupportedToken = {
  symbol: "USDC",
  mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  coingeckoId: "usd-coin",
  decimals: 6,
  minAmount: 0.01,
};

export const USDT: SupportedToken = {
  symbol: "USDT",
  mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  coingeckoId: "tether",
  decimals: 6,
  minAmount: 0.01,
};

export const SOL: SupportedToken = {
  symbol: "SOL",
  mint: null,
  coingeckoId: "solana",
  decimals: 9,
  minAmount: 0.001,
};

/** SKR, the Seeker ecosystem token (CoinGecko id "seeker"). Priced from CoinGecko charts at their real step. */
export const SKR: SupportedToken = {
  symbol: "SKR",
  mint: "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3",
  coingeckoId: "seeker",
  decimals: 6,
  minAmount: 10,
};

export const TOKENS: readonly SupportedToken[] = [USDC, USDT, SOL, SKR];

/** SPL tokens, searched through CoinGecko wallet transfers. */
export const SPL_TOKENS: readonly SupportedToken[] = [USDC, USDT, SKR];

/** Mint Helius uses for native SOL in getTransfersByAddress (not wrapped SOL, which ends in 2). */
export const NATIVE_SOL_PSEUDO_MINT = "So11111111111111111111111111111111111111111";

export function tokenRef(token: SupportedToken): TokenRef {
  return { symbol: token.symbol, mint: token.mint, logoUrl: null };
}

/** The supported token a TokenRef points at: by mint, or native SOL when the mint is null. */
export function tokenFromRef(ref: Pick<TokenRef, "mint" | "symbol">): SupportedToken | undefined {
  if (ref.mint === null) return ref.symbol === "SOL" ? SOL : undefined;
  return TOKENS.find((t) => t.mint === ref.mint);
}

export function tokenByMint(mint: string): SupportedToken | undefined {
  return TOKENS.find((t) => t.mint === mint);
}
