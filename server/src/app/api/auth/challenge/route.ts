import { z } from "zod";
import type { ChallengeResponse } from "@/lib/api";
import { failure, parseBody, refuseForeign, success, type OkData } from "@/lib/api-route";
import { ADDRESS } from "@/lib/base58";
import type { UiError } from "@/lib/contract";
import { env } from "@/lib/env";
import { clientKey, takeLocalLimit } from "@/lib/limits";
import { createChallenge } from "@/lib/session";

export const runtime = "nodejs";
export const maxDuration = 10;

const MAX_BODY_BYTES = 1_024;

const Body = z.object({ wallet: z.string().regex(ADDRESS) });

const FOREIGN: UiError = { kind: "unknown", message: "You can only sign in from the CostSnap app.", retryable: false };
const OFF: UiError = { kind: "unknown", message: "Signing in is not available right now. Try again later.", retryable: true };

/** A sign-in text for the wallet to sign, and its seal. Signing it moves no funds and costs nothing. */
export async function POST(req: Request) {
  const refused = refuseForeign(req, FOREIGN);
  if (refused) return refused;
  const parsed = await parseBody(req, MAX_BODY_BYTES, Body);
  if (!parsed.ok) return parsed.response;

  const secret = env("SOLANA_SPONSOR_SECRET");
  if (!secret) return failure(OFF, 503);
  const limit = takeLocalLimit("challenge", clientKey(req.headers));
  if (!limit.ok) return failure(limit.error, 429);
  return success<OkData<ChallengeResponse>>(createChallenge(parsed.body.wallet, secret));
}
