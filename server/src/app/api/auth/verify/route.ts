import { z } from "zod";
import type { SignInResponse } from "@/lib/api";
import { accountOf } from "@/lib/account";
import { failure, parseBody, refuseForeign, success, type OkData } from "@/lib/api-route";
import { verifyWalletSignature } from "@/lib/attestation-tx";
import { audit } from "@/lib/audit";
import { ADDRESS } from "@/lib/base58";
import type { UiError } from "@/lib/contract";
import { env } from "@/lib/env";
import { HttpError } from "@/lib/http";
import { clientKey, takeLocalLimit } from "@/lib/limits";
import { checkSignIn, consumeNonce, createSession } from "@/lib/session";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_BODY_BYTES = 2_048;

const Body = z.object({
  wallet: z.string().regex(ADDRESS),
  message: z.string().min(20).max(600),
  token: z.string().min(20).max(100),
  signature: z.string().min(80).max(100),
});

const FOREIGN: UiError = { kind: "unknown", message: "You can only sign in from the CostSnap app.", retryable: false };
const OFF: UiError = { kind: "unknown", message: "Signing in is not available right now. Try again later.", retryable: true };
const NOT_OURS: UiError = { kind: "unknown", message: "This sign-in was not prepared here. Sign in again.", retryable: true };
const OTHER_WALLET: UiError = { kind: "unknown", message: "This sign-in belongs to another wallet. Sign in again.", retryable: true };
const EXPIRED: UiError = { kind: "unknown", message: "This sign-in took too long. Sign in again.", retryable: true };
const BAD_SIGNATURE: UiError = { kind: "sign_rejected", message: "The wallet's signature does not match. Sign again.", retryable: true };
const USED: UiError = { kind: "unknown", message: "This sign-in was already used. Sign in again.", retryable: true };
const UNREACHABLE: UiError = { kind: "network", message: "Signing in is not available right now. Try again in a minute.", retryable: true };

/** Trades a signed sign-in text for a session: the seal, the wallet, the age and the signature are checked, once. */
export async function POST(req: Request) {
  const refused = refuseForeign(req, FOREIGN);
  if (refused) return refused;
  const parsed = await parseBody(req, MAX_BODY_BYTES, Body);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;

  const secret = env("SOLANA_SPONSOR_SECRET");
  if (!secret) return failure(OFF, 503);
  const check = checkSignIn(body, secret);
  if (!check.ok) {
    if (check.reason === "wrong_wallet") return failure(OTHER_WALLET, 400);
    if (check.reason === "expired") return failure(EXPIRED, 400);
    return failure(NOT_OURS, 400);
  }
  const signature = Buffer.from(body.signature, "base64");
  const message = new TextEncoder().encode(body.message);
  if (signature.length !== 64 || !(await verifyWalletSignature(body.wallet, message, new Uint8Array(signature)))) {
    return failure(BAD_SIGNATURE, 400);
  }

  const limit = takeLocalLimit("sign_in", clientKey(req.headers, body.wallet));
  if (!limit.ok) return failure(limit.error, 429);
  try {
    if ((await consumeNonce(check.sign.nonce, body.wallet)) === "replay") return failure(USED, 409);
  } catch (err) {
    console.warn(`sign-in: the nonce could not be recorded (${err instanceof HttpError ? err.message : "error"})`);
    return failure(UNREACHABLE, 503);
  }

  const { session, expiresAt, claims } = createSession(body.wallet, secret);
  const account = await accountOf(body.wallet);
  audit(req, { kind: "sign_in", wallet: body.wallet, data: { session: claims.sid, expiresAt } });
  return success<OkData<SignInResponse>>({ session, expiresAt, account });
}
