/**
 * Sign-in with the wallet, and the session that follows.
 *
 * The wallet signs a short text that moves no funds. The server checks that the text is its own (a seal), names the
 * wallet, is at most 10 minutes old, carries the wallet's signature and is used once; then it hands out a session
 * token, sent back as "Authorization: Bearer <token>":
 *
 *   v1.<base64url(JSON {w, iat, exp, sid})>.<base64url(HMAC-SHA256 of "v1.<payload>")>
 *
 * Both keys are derived from the sponsor secret, each with its own label, so a sign-in seal never passes as an
 * attestation seal or a session, nor the other way round. A session lasts 30 days.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { AUTH_HEADER, type ApiErrorCode } from "./api";
import { isoSeconds } from "./attestation";
import { ADDRESS } from "./base58";
import type { UiError } from "./contract";
import { env } from "./env";
import { DAY, MINUTE } from "./http";
import { isConflict, rest, supabaseConfig } from "./supabase";

export const SIGN_IN_HEADER = "CostSnap sign-in";
export const SIGN_IN_NOTE = "Signing this only signs you in to CostSnap. It moves no funds and costs nothing.";
/** How long a sign-in text may wait for the wallet's signature. */
export const SIGN_IN_TTL_MS = 10 * MINUTE;
export const SESSION_TTL_MS = 30 * DAY;

const SIGN_IN_LABEL = "costsnap sign-in v1";
const SESSION_LABEL = "costsnap session v1";
/** Clocks of the phone and the server may differ a little. */
const CLOCK_SKEW_MS = 2 * MINUTE;

/** A key for one purpose, derived from the sponsor secret and the purpose's label. */
export function derivedKey(label: string, secret: string): Buffer {
  return createHash("sha256").update(`${label}\n${secret}`).digest();
}

function mac(label: string, secret: string, text: string): string {
  return createHmac("sha256", derivedKey(label, secret)).update(text, "utf8").digest("base64url");
}

/** Compares in constant time. */
function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/* ---------- The sign-in text ---------- */

export function signInText(wallet: string, nonce: string, issuedAt: string): string {
  return [SIGN_IN_HEADER, `wallet: ${wallet}`, `nonce: ${nonce}`, `issued: ${isoSeconds(issuedAt)}`, SIGN_IN_NOTE].join("\n");
}

export interface SignInChallenge {
  message: string;
  token: string;
}

/** A fresh sign-in text for the wallet and its seal. */
export function createChallenge(wallet: string, secret: string, now: number = Date.now()): SignInChallenge {
  if (!ADDRESS.test(wallet)) throw new Error("Sign-in: the wallet is not base58");
  const message = signInText(wallet, randomBytes(16).toString("base64url"), new Date(now).toISOString());
  return { message, token: mac(SIGN_IN_LABEL, secret, message) };
}

export interface ParsedSignIn {
  wallet: string;
  nonce: string;
  issuedAt: string;
}

/** Reads a text written by signInText; null for anything else. */
export function parseSignInText(text: string): ParsedSignIn | null {
  const lines = text.split("\n");
  if (lines.length !== 5 || lines[0] !== SIGN_IN_HEADER || lines[4] !== SIGN_IN_NOTE) return null;
  const wallet = /^wallet: ([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(lines[1]!);
  const nonce = /^nonce: ([A-Za-z0-9_-]{22})$/.exec(lines[2]!);
  const issued = /^issued: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)$/.exec(lines[3]!);
  if (!wallet || !nonce || !issued || Number.isNaN(Date.parse(issued[1]!))) return null;
  return { wallet: wallet[1]!, nonce: nonce[1]!, issuedAt: issued[1]! };
}

export type SignInCheck =
  | { ok: true; sign: ParsedSignIn }
  | { ok: false; reason: "not_sealed" | "malformed" | "wrong_wallet" | "expired" };

/** Everything about a sign-in request that costs nothing to check: the seal, the text, the wallet and the age. */
export function checkSignIn(
  input: { wallet: string; message: string; token: string },
  secret: string,
  now: number = Date.now(),
): SignInCheck {
  if (!sameText(mac(SIGN_IN_LABEL, secret, input.message), input.token)) return { ok: false, reason: "not_sealed" };
  const sign = parseSignInText(input.message);
  if (!sign) return { ok: false, reason: "malformed" };
  if (sign.wallet !== input.wallet) return { ok: false, reason: "wrong_wallet" };
  const age = now - Date.parse(sign.issuedAt);
  if (!(age >= -CLOCK_SKEW_MS && age <= SIGN_IN_TTL_MS)) return { ok: false, reason: "expired" };
  return { ok: true, sign };
}

/* ---------- Each sign-in text works once ---------- */

/** Nonces used on this instance while Supabase is off, with when they may be forgotten. */
const usedNonces = new Map<string, number>();

/**
 * Uses up a sign-in text's nonce: "fresh" the first time, "replay" after. In costsnap_sign_in_nonces when Supabase is
 * configured (a duplicate key is a replay; any other failure throws, so a sign-in is refused rather than let through
 * unchecked), otherwise in this instance's memory.
 */
export async function consumeNonce(nonce: string, wallet: string, now: number = Date.now()): Promise<"fresh" | "replay"> {
  const cfg = supabaseConfig();
  if (cfg) {
    try {
      await rest(cfg, "insert", "costsnap_sign_in_nonces", { body: { nonce, wallet } });
      return "fresh";
    } catch (err) {
      if (isConflict(err)) return "replay";
      throw err;
    }
  }
  if (usedNonces.size > 10_000) {
    for (const [key, until] of usedNonces) if (until < now) usedNonces.delete(key);
  }
  const until = usedNonces.get(nonce);
  if (until !== undefined && until >= now) return "replay";
  // A text is refused once it is older than its life anyway; keep the nonce a little longer than that.
  usedNonces.set(nonce, now + SIGN_IN_TTL_MS + 2 * CLOCK_SKEW_MS);
  return "fresh";
}

/* ---------- Sessions ---------- */

export interface SessionClaims {
  /** The wallet. */
  w: string;
  /** Issued and expiry times, unix seconds. */
  iat: number;
  exp: number;
  /** A random id of this session. */
  sid: string;
}

export function createSession(
  wallet: string,
  secret: string,
  now: number = Date.now(),
): { session: string; expiresAt: string; claims: SessionClaims } {
  const iat = Math.floor(now / 1000);
  const claims: SessionClaims = { w: wallet, iat, exp: iat + SESSION_TTL_MS / 1000, sid: randomBytes(12).toString("base64url") };
  const signed = `v1.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
  return {
    session: `${signed}.${mac(SESSION_LABEL, secret, signed)}`,
    expiresAt: new Date(claims.exp * 1000).toISOString(),
    claims,
  };
}

/** The claims of a session token this server made that has not expired; null for anything else. */
export function readSession(token: string, secret: string, now: number = Date.now()): SessionClaims | null {
  if (token.length > 512) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2]) return null;
  if (!sameText(mac(SESSION_LABEL, secret, `v1.${parts[1]}`), parts[2])) return null;
  let claims: Partial<SessionClaims>;
  try {
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Partial<SessionClaims>;
  } catch {
    return null;
  }
  const { w, iat, exp, sid } = claims;
  if (typeof w !== "string" || !ADDRESS.test(w) || typeof sid !== "string" || !Number.isInteger(iat) || !Number.isInteger(exp)) {
    return null;
  }
  if (exp! * 1000 <= now || iat! * 1000 > now + CLOCK_SKEW_MS) return null;
  return { w, iat: iat!, exp: exp!, sid };
}

export const SESSION_EXPIRED: UiError = { kind: "unknown", message: "Sign in with your wallet again.", retryable: false };
const ACCOUNTS_OFF: UiError = { kind: "unknown", message: "Signing in is not available right now. Try again later.", retryable: true };

type Refusal = { ok: false; error: UiError; code?: ApiErrorCode };

export type SessionResult = { ok: true; wallet: string; claims: SessionClaims } | { ok: false; response: NextResponse<Refusal> };

/**
 * The signed-in wallet of a request ("Authorization: Bearer <session>"), or the answer to send instead: 401 with
 * code "session_expired" for a missing, altered or expired session; 503 when the server cannot check sessions.
 */
export function requireSession(req: Request, now: number = Date.now()): SessionResult {
  const secret = env("SOLANA_SPONSOR_SECRET");
  const noStore = { "cache-control": "no-store" };
  if (!secret) {
    return { ok: false, response: NextResponse.json<Refusal>({ ok: false, error: ACCOUNTS_OFF }, { status: 503, headers: noStore }) };
  }
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get(AUTH_HEADER)?.trim() ?? "");
  const claims = bearer ? readSession(bearer[1]!, secret, now) : null;
  if (!claims) {
    return {
      ok: false,
      response: NextResponse.json<Refusal>({ ok: false, code: "session_expired", error: SESSION_EXPIRED }, { status: 401, headers: noStore }),
    };
  }
  return { ok: true, wallet: claims.w, claims };
}
