/**
 * Requests and responses between the phone and this server. The data types inside them come from
 * contract.ts, the file the screens are built against; this file only adds the envelopes.
 * Copy of server/src/lib/api.ts; server/src/lib/contract-sync.test.ts keeps the two identical.
 */

import type { MatchCandidate, ReceiptFields, UiError, Valuation } from "../design/contract";

/** Every response is either ok with its data, or a user-facing error from contract.ts. */
export type ApiResult<T> = ({ ok: true } & T) | { ok: false; error: UiError };

/** Header carrying a random id the app makes once per install. Used for limits only. */
export const DEVICE_HEADER = "x-costsnap-device";

/** POST /api/read: read the date, time, total, currency and merchant from a receipt. */
export interface ReadRequest {
  /** "image/jpeg", "image/png", "image/webp" or "application/pdf". */
  mime: string;
  /** Base64 of the file. Photos are downscaled on the phone first; PDFs are sent as they are. */
  data: string;
  /** The phone's IANA time zone, used when the receipt prints none. */
  timeZone: string;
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
