/**
 * The judge path. A judge installs the app with an empty wallet, so there is no payment of their own to
 * find. "Try with a sample receipt" pairs a receipt made for the demo (marked SAMPLE) with a real public
 * mainnet USDC payment, and the search, the rate and the proof all run on live data. The proof says that
 * the receipt is a sample and that the payment is not the signer's.
 *
 * The payment is a USDC withdrawal from a public exchange hot wallet (not a private person's wallet).
 * Replace the payer, the signature and the receipt together, e.g. with a real receipt and payment of the
 * project's author.
 */

import type { ReceiptFields } from "./contract";
import { USDC } from "./tokens";

export const SAMPLE = {
  /** Wallet the payment left: a public exchange hot wallet. Shown shortened. */
  payer: "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS",
  /** The payment the sample receipt belongs to: 49.02 USDC on 10 Dec 2026, 19:55:45 UTC. */
  paymentSignature: "giuRVEBVdx5RbaYSdRaShWoqSMiCmHbfQs3b8QpUQ5op8R4FSh2v1eTWt7KpWv7CuDpQYx2WzxwYxAoQ8hCrKXQ",
  /** The token of that payment: the only one the sample searches. */
  token: USDC,
  /**
   * SHA-256 of the sample receipt file (server/public/sample-receipt.png, and the same bytes in the app). A sample
   * proof always names this file, whatever hash the request carries.
   */
  receiptHash: "7c134f1df8dde014c26d92dfc810d074e27316690e1a57038e57aa08b882b1a8",
  receipt: {
    date: "2026-12-10",
    time: "21:53",
    timeZone: "Europe/Kyiv",
    amount: 2215,
    currency: "UAH",
    merchant: "SAMPLE Bistro Podil",
    unsure: [],
  } satisfies ReceiptFields,
  /**
   * The payer sends hundreds of payments an hour, so the sample searches a short window around the
   * receipt time instead of the usual one. Seconds relative to the receipt time.
   */
  window: { beforeSec: 10 * 60, afterSec: 20 * 60 },
} as const;

/** Whether the fields are the sample's (the app sends `sample: true` only for the sample flow). */
export function isSampleMerchant(merchant: string | null): boolean {
  return merchant !== null && /\bSAMPLE\b/.test(merchant);
}
