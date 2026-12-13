/**
 * The signed-in wallet as the server knows it (contract Account): its Seeker Genesis Token, its identity check,
 * its Telegram delivery, how many of its proofs the server holds, and what the server can do right now.
 *
 * It always answers. Without Supabase, or when the database cannot be reached, the features that need the database
 * are reported off (shown in the app as unavailable right now) with nothing linked and no proofs counted, rather
 * than an error.
 */

import { getSeekerGenesisTokens } from "@solana-mobile/skr-genesis-token";
import { address, createSolanaRpc } from "@solana/kit";
import type { Account, IdentityCheck, TelegramLink } from "./contract";
import { env, historyRpcUrl } from "./env";
import { cached, HttpError, MemoryCache, MINUTE } from "./http";
import { rest, supabaseConfig, type SupabaseConfig } from "./supabase";

const NO_IDENTITY: IdentityCheck = { status: "none", testMode: false, updatedAt: null };
const NO_TELEGRAM: TelegramLink = { linked: false, username: null, autoSend: true };

/** Seeker Genesis Token lookups, per wallet, for 10 minutes. */
const seekerCache = new MemoryCache(Date.now, 2000);
const SEEKER_TTL = 10 * MINUTE;

/** The wallet's Seeker Genesis Token, or null when it holds none or the lookup fails (a failure is not kept). */
export async function seekerOf(wallet: string): Promise<Account["seeker"]> {
  try {
    return await cached(seekerCache, `seeker:${wallet}`, SEEKER_TTL, async () => {
      const tokens = await getSeekerGenesisTokens(createSolanaRpc(historyRpcUrl()), address(wallet), {
        abortSignal: AbortSignal.timeout(6_000),
      });
      return tokens[0] ? { member: Number(tokens[0].memberNumber) } : null;
    });
  } catch {
    return null;
  }
}

/** Didit's session statuses, as the app shows them. An unknown status claims nothing. */
const IDENTITY_STATUS: Record<string, IdentityCheck["status"]> = {
  Approved: "approved",
  Declined: "declined",
  "In Review": "in_review",
  "Not Started": "pending",
  "In Progress": "pending",
  "Awaiting User": "pending",
  Resubmitted: "pending",
  Abandoned: "none",
  Expired: "none",
  "Kyc Expired": "none",
};

interface IdentityRow {
  status: string;
  environment: string | null;
  updated_at: string;
}

/**
 * The identity check from its row. Test mode unless the server is not in test mode and the check ran in the
 * service's live environment: an unknown environment counts as test mode.
 */
export function identityFromRow(row: IdentityRow | null): IdentityCheck {
  if (!row) return NO_IDENTITY;
  return {
    status: IDENTITY_STATUS[row.status] ?? "none",
    testMode: env("DIDIT_TEST_MODE") === "1" || row.environment !== "live",
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

interface TelegramRow {
  username: string | null;
  auto_send: boolean | null;
}

export function telegramFromRow(row: TelegramRow | null): TelegramLink {
  if (!row) return NO_TELEGRAM;
  const name = row.username?.trim().replace(/^@/, "");
  return { linked: true, username: name ? `@${name}` : null, autoSend: row.auto_send !== false };
}

async function stored(cfg: SupabaseConfig, wallet: string) {
  const [identity, telegram, proofs] = await Promise.all([
    rest<IdentityRow>(cfg, "select", "costsnap_identity", {
      query: { select: "status,environment,updated_at", wallet: `eq.${wallet}`, limit: 1 },
    }),
    rest<TelegramRow>(cfg, "select", "costsnap_telegram_links", {
      query: { select: "username,auto_send", wallet: `eq.${wallet}`, limit: 1 },
    }),
    rest(cfg, "select", "costsnap_proofs", { query: { select: "signature", signer: `eq.${wallet}` }, count: true, range: [0, 0] }),
  ]);
  return {
    identity: identityFromRow(identity.rows[0] ?? null),
    telegram: telegramFromRow(telegram.rows[0] ?? null),
    proofCount: proofs.count ?? 0,
  };
}

export async function accountOf(wallet: string): Promise<Account> {
  const cfg = supabaseConfig();
  const [seeker, fromDb] = await Promise.all([
    seekerOf(wallet),
    cfg
      ? stored(cfg, wallet).catch((err: unknown) => {
          console.warn(`Account: the database could not be read (${err instanceof HttpError ? err.message : "error"})`);
          return null;
        })
      : Promise.resolve(null),
  ]);
  const database = fromDb !== null;
  const didit = Boolean(env("DIDIT_API_KEY") && env("DIDIT_WORKFLOW_ID") && env("DIDIT_WEBHOOK_SECRET"));
  return {
    wallet,
    seeker,
    identity: fromDb?.identity ?? NO_IDENTITY,
    telegram: fromDb?.telegram ?? NO_TELEGRAM,
    proofCount: fromDb?.proofCount ?? 0,
    features: {
      storage: database,
      telegram: database && Boolean(env("TELEGRAM_BOT_TOKEN")),
      identity: database && didit,
    },
  };
}
