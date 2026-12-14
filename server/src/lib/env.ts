/**
 * Server configuration from the environment. Values are read when needed and never logged.
 * SUPABASE_DB_URL is deliberately not here: only scripts/migrate.mjs reads it, never the app server.
 */

export type EnvName =
  | "COINGECKO_API_KEY"
  | "HELIUS_API_KEY"
  | "CLAUDE_API_KEY"
  | "SOLANA_SPONSOR_SECRET"
  | "SOLANA_NETWORK"
  | "SOLANA_RPC_URL"
  | "SUPABASE_URL"
  | "SUPABASE_SERVICE_ROLE_KEY"
  | "PUBLIC_BASE_URL"
  | "AI_BUDGET_DAILY_USD"
  | "ATTEST_DAILY_LIMIT"
  | "SAMPLE_ATTEST_DAILY_LIMIT"
  | "MATCH_DAILY_LIMIT"
  | "COINGECKO_DAILY_CALLS"
  | "MEMO_PROGRAM"
  | "SPONSOR_ADDRESSES"
  | "ALLOW_DEMO_PAYER"
  | "TELEGRAM_BOT_TOKEN"
  /** Tests only: a fake Bot API server instead of api.telegram.org. */
  | "TELEGRAM_API_URL"
  | "DIDIT_API_KEY"
  | "DIDIT_WORKFLOW_ID"
  | "DIDIT_WEBHOOK_SECRET"
  | "DIDIT_TEST_MODE"
  /** The daily clean-up (GET /api/cron/purge) runs only with "Authorization: Bearer <CRON_SECRET>". */
  | "CRON_SECRET";

export function env(name: EnvName): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export class MissingConfigError extends Error {
  constructor(readonly variable: EnvName) {
    super(`${variable} is not set`);
    this.name = "MissingConfigError";
  }
}

export function requireEnv(name: EnvName): string {
  const value = env(name);
  if (!value) throw new MissingConfigError(name);
  return value;
}

export function numberEnv(name: EnvName, fallback: number): number {
  const value = Number(env(name));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** "mainnet" unless SOLANA_NETWORK says "devnet". A local validator counts as devnet for labels. */
export function solanaNetwork(): "mainnet" | "devnet" {
  return env("SOLANA_NETWORK") === "devnet" ? "devnet" : "mainnet";
}

/**
 * JSON-RPC endpoint for reading history and sending proofs: SOLANA_RPC_URL when set (a local validator in
 * tests), otherwise Helius for the network.
 */
export function solanaRpcUrl(): string {
  const override = env("SOLANA_RPC_URL");
  if (override) return override;
  const host = solanaNetwork() === "devnet" ? "devnet.helius-rpc.com" : "mainnet.helius-rpc.com";
  return `https://${host}/?api-key=${requireEnv("HELIUS_API_KEY")}`;
}

/**
 * JSON-RPC endpoint for payment history: always mainnet (payments and CoinGecko data are mainnet), even when
 * proofs are written to a test validator through SOLANA_RPC_URL.
 */
export function historyRpcUrl(): string {
  const key = env("HELIUS_API_KEY");
  return key ? `https://mainnet.helius-rpc.com/?api-key=${key}` : "https://api.mainnet-beta.solana.com";
}

/** Base of public links such as the proof page. */
export function publicBaseUrl(): string {
  const explicit = env("PUBLIC_BASE_URL");
  if (explicit) return explicit.replace(/\/+$/, "");
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercel) return `https://${vercel}`;
  return "http://localhost:3000";
}

/** Solana Explorer link for a payment: payments are always mainnet. */
export function paymentExplorerUrl(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}`;
}

/** Solana Explorer link for a proof transaction on the configured network. */
export function explorerTxUrl(signature: string): string {
  const cluster = solanaNetwork() === "devnet" ? "?cluster=devnet" : "";
  return `https://explorer.solana.com/tx/${signature}${cluster}`;
}
