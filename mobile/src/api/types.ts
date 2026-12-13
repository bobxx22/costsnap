/**
 * Requests and responses between the phone and this server. The data types inside them come from
 * contract.ts, the file the screens are built against; this file only adds the envelopes.
 * Copy of server/src/lib/api.ts; server/src/lib/contract-sync.test.ts keeps the two identical.
 */

import type { Account, IdentityCheck, MatchCandidate, Proof, ReceiptFields, TelegramLink, UiError, Valuation } from "../design/contract";

/**
 * Machine-readable reasons next to some errors, for the app to act on:
 * - session_expired: sign in with the wallet again (HTTP 401);
 * - receipt_missing: upload the receipt file through /api/receipt/upload, then send the request again (HTTP 409).
 */
export type ApiErrorCode = "session_expired" | "receipt_missing";

/** Every response is either ok with its data, or a user-facing error from contract.ts. */
export type ApiResult<T> = ({ ok: true } & T) | { ok: false; error: UiError; code?: ApiErrorCode };

/** Header carrying a random id the app makes once per install. Used for limits and the activity log. */
export const DEVICE_HEADER = "x-costsnap-device";

/**
 * Header describing the app and the phone, e.g. "CostSnap/1.1.0 (Android 16; Google sdk_gphone64_x86_64; emulator)".
 * Kept in the activity log only; the phone can say anything here, so nothing relies on it.
 */
export const APP_HEADER = "x-costsnap-app";

/** Requests made for a signed-in wallet carry "Authorization: Bearer <session>" from /api/auth/verify. */
export const AUTH_HEADER = "authorization";

/** POST /api/read: read the date, time, total, currency and merchant from a receipt. */
export interface ReadRequest {
  /** "image/jpeg", "image/png", "image/webp" or "application/pdf". */
  mime: string;
  /** Base64 of the file. Photos are downscaled on the phone first; PDFs are sent as they are. */
  data: string;
  /** The phone's IANA time zone, used when the receipt prints none. */
  timeZone: string;
  /** SHA-256 of the original file kept on the phone (not of the downscaled copy): ties the reading to the proof. */
  receiptHash?: string;
}
export type ReadResponse = ApiResult<{ fields: ReceiptFields }>;

/** POST /api/match: outgoing payments of the wallet around the receipt time, best first, each valued. */
export interface MatchRequest {
  /** The connected wallet, base58. */
  wallet: string;
  receipt: ReceiptFields;
  /** SHA-256 of the receipt file, 64 hex characters. It goes into the text the wallet signs. */
  receiptHash: string;
  /**
   * The judge path: match the bundled SAMPLE receipt against its public mainnet payment instead of the
   * connected wallet's own payments. The proof then says it is a sample.
   */
  sample?: boolean;
  /**
   * Test builds only: match the person's own receipt against the sample's public payer instead of the connected
   * wallet, to try the whole path without paying. Needs the receipt time; the proof then says it is a sample.
   * The server answers it only while ALLOW_DEMO_PAYER=1.
   */
  demo?: boolean;
  /**
   * Look up this one transaction instead of searching around the receipt time: for a payment the person knows,
   * however old (from October 2020 on). It must have left the connected wallet.
   */
  paymentSignature?: string;
}

/** One payment that may be the one on the receipt, priced, with the exact text the wallet would sign. */
export interface MatchOption {
  candidate: MatchCandidate;
  valuation: Valuation;
  attestation: {
    /** UTF-8 text the wallet signs with signMessages. */
    message: string;
    /** The server's seal over `message`; /api/attest refuses texts it did not prepare. */
    token: string;
  };
}

export type MatchResponse = ApiResult<{
  /** Best first. */
  options: MatchOption[];
  /** The payment to preselect, or null when the user has to choose (no clear best match). */
  suggested: string | null;
}>;

/**
 * POST /api/receipt/upload: make sure the server holds the receipt file a prepared text names, before the wallet
 * signs it. Call it, PUT the file to `uploadUrl` with its Content-Type when one is given, then call it again: the
 * server reads the stored file back, checks its SHA-256 and answers `stored: true`. Sample proofs need no upload.
 */
export interface UploadRequest {
  /** A text and its seal from /api/match. */
  message: string;
  token: string;
}
export type UploadResponse = ApiResult<{ stored: true } | { stored: false; uploadUrl: string }>;

/** POST /api/attest: write the signed text on Solana. The server pays the fee. */
export interface AttestRequest {
  wallet: string;
  message: string;
  token: string;
  /** Base64 of the 64-byte ed25519 signature the wallet returned for `message`. */
  signature: string;
}

export type AttestResponse = ApiResult<{
  /** The transaction that wrote the proof; also the proof's id. */
  signature: string;
  network: "devnet" | "mainnet";
  verifyUrl: string;
  /** ISO 8601 UTC. */
  createdAt: string;
}>;

/** POST /api/auth/challenge: a sign-in text for the wallet to sign. It moves no funds and costs nothing. */
export interface ChallengeRequest {
  wallet: string;
}
export type ChallengeResponse = ApiResult<{ message: string; token: string }>;

/** POST /api/auth/verify: trade the signed sign-in text for a session, sent later as "Authorization: Bearer". */
export interface SignInRequest {
  wallet: string;
  message: string;
  token: string;
  /** Base64 of the 64-byte ed25519 signature. */
  signature: string;
}
export type SignInResponse = ApiResult<{ session: string; expiresAt: string; account: Account }>;

/** POST /api/me (signed in): the account of the signed-in wallet. */
export type MeResponse = ApiResult<{ account: Account }>;

/** POST /api/proofs (signed in): the wallet's proofs the server holds, newest first, at most 200. */
export type ProofsResponse = ApiResult<{ proofs: Proof[] }>;

/** POST /api/proof/file (signed in): a link, valid a few minutes, to the receipt file of one of the wallet's proofs. */
export interface ProofFileRequest {
  /** The proof's transaction signature. */
  proof: string;
}
export type ProofFileResponse = ApiResult<{ url: string; contentType: string; expiresAt: string }>;

/** POST /api/telegram/link (signed in): a t.me link that ties the person's Telegram chat to this wallet. */
export type TelegramLinkResponse = ApiResult<{ url: string; expiresAt: string }>;

/** POST /api/telegram/settings (signed in): change delivery, or unlink the chat. */
export interface TelegramSettingsRequest {
  autoSend?: boolean;
  unlink?: boolean;
}
export type TelegramSettingsResponse = ApiResult<{ telegram: TelegramLink }>;

/** POST /api/telegram/send (signed in): send one of the wallet's proofs to the linked chat now. */
export interface TelegramSendRequest {
  proof: string;
}
export type TelegramSendResponse = ApiResult<{ sent: true }>;

/**
 * POST /api/identity/start (signed in): a link to the identity service's check, or null when the wallet already
 * passed it. The service sends the result to the server; the app reads it through /api/me.
 */
export type IdentityStartResponse = ApiResult<{ url: string | null; identity: IdentityCheck }>;

/**
 * POST /api/export (signed in): every proof of the wallet with its receipt file, in one ZIP (a CSV table, the proofs
 * as JSON and the files). "download" answers with a link valid for an hour; "telegram" sends the ZIP to the chat.
 */
export interface ExportRequest {
  deliver: "download" | "telegram";
}
export type ExportResponse = ApiResult<{ count: number; url: string | null; expiresAt: string | null }>;
