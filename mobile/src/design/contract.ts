/**
 * CostSnap shared contract, v3 (13 Dec 2026).
 *
 * The one file both sides build against:
 * - the design side (screens and components in `design/`) renders these types and calls these callbacks;
 * - the app side (wallet, camera, server) produces these types and passes these callbacks.
 *
 * Screens never fetch, never touch the wallet or the camera. They get data and callbacks through props.
 * Change this file only by agreement: bump the version and list the change at the bottom.
 */

import type { ReactNode } from "react";

/* ---------- Data ---------- */

/** ISO 4217 code, e.g. "UAH", "EUR", "USD". */
export type FiatCode = string;

/** Fields read from a receipt. The user can correct every one before matching. */
export interface ReceiptFields {
  /** Local date printed on the receipt, "YYYY-MM-DD". */
  date: string;
  /** Local time printed on the receipt, "HH:MM", or null when the receipt has none. */
  time: string | null;
  /** IANA zone the time is in, e.g. "Europe/Kyiv". Taken from the phone when the receipt has none. */
  timeZone: string;
  /** Total paid, in `currency`. */
  amount: number;
  currency: FiatCode;
  /** Shop or venue name, if printed. Never the buyer's name or card number. */
  merchant: string | null;
  /** Fields the reader was unsure about; the review screen highlights them. */
  unsure: Array<"date" | "time" | "amount" | "currency" | "merchant">;
}

export interface TokenRef {
  symbol: string; // "USDC", "SOL"
  mint: string | null; // null for native SOL
  logoUrl: string | null;
}

/** An outgoing payment from the connected wallet. */
export interface Payment {
  signature: string;
  /** Block time, ISO 8601 UTC. */
  time: string;
  token: TokenRef;
  /** Amount of `token` that left the wallet. */
  amount: number;
  /** Recipient address, shortened for display by the UI. */
  to: string;
  explorerUrl: string;
}

/** A payment that may be the one on the receipt. */
export interface MatchCandidate {
  payment: Payment;
  /** 0..1, how well it fits. The UI shows words, not the number: >= 0.8 "Strong match", >= 0.5 "Possible match". */
  score: number;
  /** Short plain reasons, e.g. "3 min after the receipt time", "Amount within 0.4% at that minute's rate". */
  reasons: string[];
}

/** How fine the price data was. The UI must show it, never claim more precision than this. */
export type Granularity = "1m" | "5m" | "hourly" | "daily";

export interface RateQuote {
  token: TokenRef;
  /** Price of 1 token in USD at `at`. */
  usd: number;
  /** Price of 1 token in the receipt currency at `at`. */
  fiat: number;
  currency: FiatCode;
  /** The data point used, ISO 8601 UTC. */
  at: string;
  granularity: Granularity;
  /**
   * Where the token price came from, for the proof page and attribution, e.g. "CoinGecko 5-minute price" or
   * "GeckoTerminal 1-minute candle, Orca SOL/USDC pool". Optional: the screens keep their own attribution line.
   */
  source?: string;
  /**
   * How the USD price became the receipt currency: CoinGecko's USD rate at `at`. It changes a few times a day,
   * so it is never minute-level. Null or absent when the receipt is in USD.
   */
  fx?: { usdToFiat: number; at: string; source: string } | null;
}

export interface Valuation {
  receipt: ReceiptFields;
  payment: Payment;
  rate: RateQuote;
  /** payment.amount × rate.fiat */
  valueInReceiptCurrency: number;
  /** receipt.amount − valueInReceiptCurrency. Positive: the receipt says more than the payment was worth. */
  gapToReceipt: number;
  /** What you'd book with a cruder rate, for the "why it matters" line. Null when not available. */
  ifBookedAt: {
    dayAverage: number | null;
    today: number | null;
  };
}

export interface Proof {
  id: string;
  /** Transaction that wrote the proof. */
  signature: string;
  network: "devnet" | "mainnet";
  /** Public page anyone can open to check the proof. */
  verifyUrl: string;
  createdAt: string; // ISO 8601 UTC
  /** SHA-256 of the receipt image, hex. Only the hash goes onchain. */
  receiptHash: string;
  valuation: Valuation;
  /** Wallet that signed the proof. Absent on proofs saved before v3. */
  signer?: string;
  /** Whether CostSnap holds the receipt file the proof names. Absent when not known. */
  fileStored?: boolean;
}

export interface WalletState {
  status: "disconnected" | "connecting" | "connected";
  /** Base58 address when connected. */
  address: string | null;
  /** Short label for the chip, e.g. "7xKX…9fQa". */
  label: string | null;
}

/** A passport or ID check through an outside service. Only its result is kept, never the document. */
export interface IdentityCheck {
  status: "none" | "pending" | "in_review" | "approved" | "declined";
  /** The service ran in test mode: the result says nothing about a real person. */
  testMode: boolean;
  /** When the status last changed, ISO 8601 UTC. Null before the first check. */
  updatedAt: string | null;
}

/** A Telegram chat that receives proofs. */
export interface TelegramLink {
  linked: boolean;
  /** "@name" of the linked Telegram account, when it has one. */
  username: string | null;
  /** Send each new proof to the chat as soon as it is written. */
  autoSend: boolean;
}

/** The signed-in wallet as the server knows it. */
export interface Account {
  wallet: string;
  /** Seeker Genesis Token in the wallet: the wallet's owner set up a Seeker phone with it. Null when none. */
  seeker: { member: number } | null;
  identity: IdentityCheck;
  telegram: TelegramLink;
  /** Proofs of this wallet the server holds. */
  proofCount: number;
  /** What the server can do right now; a feature that is off is shown as unavailable, not hidden. */
  features: { storage: boolean; telegram: boolean; identity: boolean };
}

/** Errors the UI must render. `message` is already user-facing English. */
export interface UiError {
  kind: "network" | "unreadable_receipt" | "no_payments" | "rate_unavailable" | "sign_rejected" | "limit" | "unknown";
  message: string;
  /** Show a retry button when true. */
  retryable: boolean;
}

/* ---------- Screens (props only) ---------- */

/** First screen. One main action. */
export interface HomeScreenProps {
  wallet: WalletState;
  recentProofs: Proof[]; // newest first, may be empty
  onConnect: () => void;
  /** Tapping the connected wallet opens Settings; it never disconnects. */
  onOpenSettings: () => void;
  onOpenHistory: () => void;
  onScan: () => void; // opens Capture
  onTrySample: () => void; // judge path, works with an empty wallet
  onOpenProof: (id: string) => void;
}

export interface CaptureScreenProps {
  /** The live camera view, provided by the app. The design frames it, never creates it. */
  cameraSlot: ReactNode;
  flash: "off" | "on";
  onToggleFlash: () => void;
  onShoot: () => void;
  onPickFile: () => void; // photo or PDF from the phone
  onClose: () => void;
}

/** Between the shot and the fields. Steps light up as they finish. */
export interface ReadingScreenProps {
  imageUri: string; // the receipt photo, for a dimmed backdrop
  steps: Array<{ label: string; state: "waiting" | "active" | "done" | "failed" }>;
  error: UiError | null;
  onRetry: () => void;
  onEnterByHand: () => void;
  onCancel: () => void;
}

export interface ReviewScreenProps {
  imageUri: string | null; // null when entered by hand
  fields: ReceiptFields;
  onChange: (next: ReceiptFields) => void;
  onConfirm: () => void;
  onRetake: () => void;
}

export interface MatchScreenProps {
  receipt: ReceiptFields;
  state: "loading" | "ready" | "empty" | "error";
  candidates: MatchCandidate[]; // best first
  selectedSignature: string | null;
  error: UiError | null;
  /** The transaction signature the person pasted, while the list shows only that payment. */
  pastedSignature: string | null;
  onSelect: (signature: string) => void;
  onConfirm: () => void;
  onRetry: () => void;
  onBack: () => void;
  /** Look up one payment by its transaction signature instead of searching around the receipt time. */
  onUseSignature: (signature: string) => void;
  /** Back to the search around the receipt time. */
  onClearSignature: () => void;
}

/** The answer. One big number in the receipt currency, proof below it. */
export interface ResultScreenProps {
  valuation: Valuation;
  /** "uploading": the receipt file is going to the server, before the wallet is asked to sign. */
  signing: "idle" | "uploading" | "awaiting_wallet" | "sending" | "error";
  error: UiError | null;
  onSign: () => void;
  onBack: () => void;
}

export interface ProofScreenProps {
  proof: Proof;
  onShare: () => void; // shares verifyUrl
  onCopyLink: () => void;
  onOpenExplorer: () => void;
  onDone: () => void;
  /** Opens an email with the receipt file and the link, to the address set in Settings. */
  onEmail: () => void;
  /** Sends the proof to the linked Telegram chat; null when no chat is linked. */
  onSendTelegram: (() => void) | null;
  delivery: "idle" | "emailing" | "sending_telegram" | "sent_telegram";
  deliveryError: UiError | null;
}

export interface HistoryScreenProps {
  proofs: Proof[];
  onOpenProof: (id: string) => void;
  onScan: () => void;
  onBack: () => void;
}

/** Wallet, sign-in, checks, delivery and export. Reached from the wallet chip on Home. */
export interface SettingsScreenProps {
  wallet: WalletState;
  /** Null until signed in with the wallet. */
  account: Account | null;
  session: "signed_out" | "signing_in" | "signed_in";
  /** What this phone reports about itself, e.g. "Solana Mobile Seeker" or "Android emulator". */
  deviceLabel: string;
  /** Default address for "Email" on a proof; "" when not set. */
  email: string;
  appVersion: string;
  busy: null | "refresh" | "identity" | "telegram" | "export" | "export_telegram";
  error: UiError | null;
  /** A short confirmation, e.g. "Sent to Telegram". */
  notice: string | null;
  onBack: () => void;
  onSignIn: () => void;
  onRefresh: () => void;
  /** The app asks for confirmation before it disconnects. */
  onDisconnect: () => void;
  onVerifyIdentity: () => void;
  onLinkTelegram: () => void;
  onUnlinkTelegram: () => void;
  onToggleTelegramAutoSend: (next: boolean) => void;
  onChangeEmail: (next: string) => void;
  onExport: () => void;
  onExportToTelegram: () => void;
  onOpenHistory: () => void;
  onOpenPrivacy: () => void;
  onOpenTerms: () => void;
}

/* ---------- Changes ----------
 * v1, 11 Dec 2026: first version.
 * v2, 12 Dec 2026: RateQuote.source and RateQuote.fx (both optional) say where the price and the USD-to-fiat
 *   conversion came from. Existing screens and mocks are unaffected.
 * v3, 13 Dec 2026: the server keeps receipt files and an account per wallet. New: IdentityCheck, TelegramLink,
 *   Account, SettingsScreenProps; Proof.signer and Proof.fileStored (optional); ResultScreenProps.signing "uploading";
 *   HomeScreenProps.onOpenSettings and onOpenHistory; MatchScreenProps.pastedSignature, onUseSignature and
 *   onClearSignature; ProofScreenProps.onEmail, onSendTelegram, delivery and deliveryError; HistoryScreenProps.onBack.
 */
