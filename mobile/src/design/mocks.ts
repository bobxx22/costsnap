/**
 * Mock data for designing every screen and state without a server.
 * All values are made up for the demo; every receipt is marked SAMPLE in the UI.
 */

import type {
  Account,
  MatchCandidate,
  Payment,
  Proof,
  ReceiptFields,
  SettingsScreenProps,
  UiError,
  Valuation,
  WalletState,
} from "./contract";

const DEMO_WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

export const walletDisconnected: WalletState = { status: "disconnected", address: null, label: null };
export const walletConnected: WalletState = {
  status: "connected",
  address: DEMO_WALLET,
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

/* ---------- v3: receipt escrow, pasted signature, delivery, accounts, settings ---------- */

/** A proof whose receipt file CostSnap holds. */
export const proofStored: Proof = { ...proof, signer: DEMO_WALLET, fileStored: true };

export const deliveryError: UiError = {
  kind: "network",
  message: "Telegram could not be reached. Try again in a minute.",
  retryable: true,
};

/** A transaction signature the person pasted (88 base58 characters) and the one payment in it. */
export const pastedSignature =
  "5hJm7Ue2nTr1wPk7sLcV3yBd9fMzA4aX6oQ2iE8tR5wS1vU3xZ7bC9dFrgH2jK4LM6nP8qRVsT2uV4wX6yZ8aBcD";

export const pastedCandidates: MatchCandidate[] = [
  {
    payment: {
      ...paymentUsdc,
      signature: pastedSignature,
      time: "2026-12-10T19:16:05Z",
      explorerUrl: `https://explorer.solana.com/tx/${pastedSignature}`,
    },
    score: 0.88,
    reasons: [
      "Chosen by its transaction signature",
      "2 min after the receipt time",
      "Amount within 0.3% at that minute's rate",
    ],
  },
];

export const pastedSignatureError: UiError = {
  kind: "no_payments",
  message: "This transaction sent no USDC, USDT, SOL or SKR from the connected wallet.",
  retryable: false,
};

const allFeatures: Account["features"] = { storage: true, telegram: true, identity: true };

/** Signed in: Seeker Genesis Token, a passed passport or ID check, Telegram linked. */
export const accountSignedIn: Account = {
  wallet: DEMO_WALLET,
  seeker: { member: 1234 },
  identity: { status: "approved", testMode: false, updatedAt: "2026-12-11T09:42:00Z" },
  telegram: { linked: true, username: "@costsnap_demo", autoSend: true },
  proofCount: 12,
  features: allFeatures,
};

/** Signed in for the first time: nothing checked or linked, no proofs held yet. */
export const accountNew: Account = {
  wallet: DEMO_WALLET,
  seeker: null,
  identity: { status: "none", testMode: false, updatedAt: null },
  telegram: { linked: false, username: null, autoSend: true },
  proofCount: 0,
  features: allFeatures,
};

export const accountIdentityPending: Account = {
  ...accountNew,
  proofCount: 3,
  identity: { status: "pending", testMode: false, updatedAt: "2026-12-13T10:05:00Z" },
};

export const accountIdentityInReview: Account = {
  ...accountSignedIn,
  identity: { status: "in_review", testMode: false, updatedAt: "2026-12-13T10:12:00Z" },
};

export const accountIdentityDeclined: Account = {
  ...accountSignedIn,
  telegram: { linked: false, username: null, autoSend: true },
  identity: { status: "declined", testMode: false, updatedAt: "2026-12-12T16:30:00Z" },
};

export const accountTestMode: Account = {
  ...accountSignedIn,
  identity: { status: "approved", testMode: true, updatedAt: "2026-12-13T09:00:00Z" },
};

/**
 * The server runs without its database: storage, Telegram and identity checks show as unavailable and it counts
 * no proofs. The Seeker check reads the chain, so it still works.
 */
export const accountFeaturesOff: Account = {
  ...accountNew,
  seeker: { member: 1234 },
  features: { storage: false, telegram: false, identity: false },
};

/** Everything SettingsScreen shows; the caller adds the callbacks. */
export type SettingsState = Pick<
  SettingsScreenProps,
  "wallet" | "account" | "session" | "deviceLabel" | "email" | "appVersion" | "busy" | "error" | "notice"
>;

export type SettingsStateId =
  | "signed_out"
  | "signing_in"
  | "signed_in"
  | "loading_account"
  | "new_account"
  | "identity_pending"
  | "identity_in_review"
  | "identity_declined"
  | "test_mode"
  | "features_off"
  | "busy_export"
  | "busy_export_telegram"
  | "error"
  | "session_expired"
  | "notice";

const settingsSignedOut: SettingsState = {
  wallet: walletConnected,
  account: null,
  session: "signed_out",
  deviceLabel: "Solana Mobile Seeker",
  email: "",
  appVersion: "1.1.0 (2)",
  busy: null,
  error: null,
  notice: null,
};

const settingsSignedIn: SettingsState = {
  ...settingsSignedOut,
  session: "signed_in",
  account: accountSignedIn,
  email: "books@example.com",
};

/** Every Settings state the gallery and the tests render. */
export const settingsStates: Record<SettingsStateId, SettingsState> = {
  signed_out: settingsSignedOut,
  signing_in: { ...settingsSignedOut, session: "signing_in" },
  signed_in: settingsSignedIn,
  loading_account: { ...settingsSignedIn, account: null, busy: "refresh" },
  new_account: { ...settingsSignedIn, account: accountNew, email: "", deviceLabel: "Android emulator" },
  identity_pending: { ...settingsSignedIn, account: accountIdentityPending },
  identity_in_review: { ...settingsSignedIn, account: accountIdentityInReview },
  identity_declined: { ...settingsSignedIn, account: accountIdentityDeclined },
  test_mode: { ...settingsSignedIn, account: accountTestMode, deviceLabel: "Android emulator" },
  features_off: { ...settingsSignedIn, account: accountFeaturesOff },
  busy_export: { ...settingsSignedIn, busy: "export" },
  busy_export_telegram: { ...settingsSignedIn, busy: "export_telegram" },
  error: {
    ...settingsSignedIn,
    error: { kind: "network", message: "No connection, so the export was not made. Try again.", retryable: true },
  },
  session_expired: {
    ...settingsSignedOut,
    email: "books@example.com",
    error: { kind: "unknown", message: "Sign in with your wallet again.", retryable: false },
  },
  notice: { ...settingsSignedIn, notice: "Sent to Telegram" },
};

/** The same Settings state with the longest values the screen must survive (the gallery's Worst case). */
export function worstSettingsState(state: SettingsState): SettingsState {
  const account: Account | null = state.account
    ? {
        ...state.account,
        seeker: state.account.seeker ? { member: 987654321 } : null,
        telegram: {
          ...state.account.telegram,
          username: state.account.telegram.linked ? "@an_unusually_long_telegram_name" : null,
        },
        proofCount: state.account.proofCount > 0 ? 123456 : 0,
      }
    : null;
  return {
    ...state,
    account,
    wallet: state.wallet.address
      ? { ...state.wallet, address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", label: "9xQe…VFin" }
      : state.wallet,
    deviceLabel: "Solana Mobile Seeker (Android 16, build SKR.2026.12.13, developer options on)",
    email: state.email ? "accounts.payable.department+costsnap-receipts@very-long-company-domain.example.com" : "",
    appVersion: "1.1.0 (versionCode 2) development build 2026-12-13T16:45Z",
    error: state.error
      ? {
          ...state.error,
          message:
            "The export of 123,456 proofs and their receipt files was not finished because the connection dropped twice. Try again on Wi-Fi.",
        }
      : null,
    notice: state.notice
      ? "The export of 123,456 proofs is on its way to the linked Telegram chat as a document; large files can take a few minutes."
      : null,
  };
}
