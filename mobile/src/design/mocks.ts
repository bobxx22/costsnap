/**
 * Mock data for designing every screen and state without a server.
 * All values are made up for the demo; every receipt is marked SAMPLE in the UI.
 */

import type { MatchCandidate, Payment, Proof, ReceiptFields, UiError, Valuation, WalletState } from "./contract";

export const walletDisconnected: WalletState = { status: "disconnected", address: null, label: null };
export const walletConnected: WalletState = {
  status: "connected",
  address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  label: "7xKX…gAsU",
};

export const receiptKyivDinner: ReceiptFields = {
  date: "2026-12-10",
  time: "21:14",
  timeZone: "Europe/Kyiv",
  amount: 1840,
  currency: "UAH",
  merchant: "SAMPLE Bistro Podil",
  unsure: [],
};

export const receiptUnsure: ReceiptFields = {
  ...receiptKyivDinner,
  time: null,
  amount: 1340,
  unsure: ["amount", "time"],
};

export const receiptHotelEur: ReceiptFields = {
  date: "2026-12-08",
  time: "11:02",
  timeZone: "Europe/Lisbon",
  amount: 238.5,
  currency: "EUR",
  merchant: "SAMPLE Hotel Alfama",
  unsure: ["merchant"],
};

const usdc = { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", logoUrl: null };
const sol = { symbol: "SOL", mint: null, logoUrl: null };

export const paymentUsdc: Payment = {
  signature: "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU",
  time: "2026-12-10T19:17:42Z",
  token: usdc,
  amount: 44.37,
  to: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
  explorerUrl: "https://explorer.solana.com/tx/5kQm3Wb1",
};

export const paymentSol: Payment = {
  signature: "3tLp9Vh2mWq7rXk4sNcB8yJd1fGzE6aU5oP2iR9tQ3wS7vY1xZ4bC6dE8fG0hJ2kL4mN6pQ8rS0tU2vW4xY6zA",
  time: "2026-12-10T18:02:10Z",
  token: sol,
  amount: 0.31,
  to: "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T",
  explorerUrl: "https://explorer.solana.com/tx/3tLp9Vh2",
};

export const candidates: MatchCandidate[] = [
  {
    payment: paymentUsdc,
    score: 0.92,
    reasons: ["3 min after the receipt time", "Amount within 0.4% at that minute's rate"],
  },
  {
    payment: paymentSol,
    score: 0.41,
    reasons: ["72 min before the receipt time", "Amount 7% off at that minute's rate"],
  },
];

export const valuation: Valuation = {
  receipt: receiptKyivDinner,
  payment: paymentUsdc,
  rate: {
    token: usdc,
    usd: 0.9998,
    fiat: 41.49,
    currency: "UAH",
    at: "2026-12-10T19:15:00Z",
    granularity: "5m",
  },
  valueInReceiptCurrency: 1840.91,
  gapToReceipt: -0.91,
  ifBookedAt: { dayAverage: 1829.4, today: 1856.2 },
};

export const proof: Proof = {
  id: "p_01",
  signature: "2hYq8Ue5nTr1wPk7sLcV3yBd9fMzA4aX6oQ2iE8tR5wS1vU3xZ7bC9dF0gH2jK4lM6nP8qR0sT2uV4wX6yZ8aB",
  network: "devnet",
  verifyUrl: "https://costsnap.vercel.app/p/p_01",
  createdAt: "2026-12-10T19:21:05Z",
  receiptHash: "9f2c4e7a1b3d5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f7a",
  valuation,
};

export const errors: Record<UiError["kind"], UiError> = {
  network: { kind: "network", message: "No connection. Your receipt is kept; try again.", retryable: true },
  unreadable_receipt: {
    kind: "unreadable_receipt",
    message: "Couldn't read this receipt. Retake it flat and in good light, or type the total.",
    retryable: true,
  },
  no_payments: {
    kind: "no_payments",
    message: "No outgoing payment from this wallet near that time.",
    retryable: false,
  },
  rate_unavailable: {
    kind: "rate_unavailable",
    message: "No market price for that token at that time.",
    retryable: true,
  },
  sign_rejected: { kind: "sign_rejected", message: "Signing was cancelled in the wallet.", retryable: true },
  limit: { kind: "limit", message: "Daily limit reached. Try again tomorrow.", retryable: false },
  unknown: { kind: "unknown", message: "Something went wrong. Try again.", retryable: true },
};
