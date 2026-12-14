/**
 * Interactive preview gallery for CostSnap (Thermal Seal).
 * Renders every screen in every state from contract.ts (v3) using mocks.ts,
 * plus a Demo / Worst-case toggle for break-ui stress testing.
 * Chips carry test IDs ("gallery-screen-<Screen>", "gallery-variant-<id>", "gallery-dataset-<demo|worst>")
 * so a test can walk every state.
 */

import React, { useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  MatchCandidate,
  Proof,
  ProofScreenProps,
  ReceiptFields,
  ResultScreenProps,
  UiError,
  Valuation,
  WalletState,
} from "../contract";
import {
  candidates as mockCandidates,
  deliveryError as mockDeliveryError,
  errors as mockErrors,
  pastedCandidates,
  pastedSignature,
  pastedSignatureError,
  paymentSol,
  paymentUsdc,
  proof as mockProof,
  receiptHotelEur,
  receiptKyivDinner,
  receiptUnsure,
  settingsStates,
  valuation as mockValuation,
  walletConnected,
  walletDisconnected,
  worstSettingsState,
  type SettingsState,
  type SettingsStateId,
} from "../mocks";
import { ErrorBanner } from "../components/ErrorBanner";
import { PressableScale } from "../components/PressableScale";
import { CaptureScreen } from "../screens/CaptureScreen";
import { HistoryScreen } from "../screens/HistoryScreen";
import { HomeScreen } from "../screens/HomeScreen";
import { MatchScreen } from "../screens/MatchScreen";
import { ProofScreen } from "../screens/ProofScreen";
import { ReadingScreen } from "../screens/ReadingScreen";
import { ResultScreen } from "../screens/ResultScreen";
import { ReviewScreen } from "../screens/ReviewScreen";
import { SettingsScreen } from "../screens/SettingsScreen";
import { theme } from "../theme";

type ScreenKey =
  | "Result"
  | "Match"
  | "Review"
  | "Home"
  | "Settings"
  | "Capture"
  | "Reading"
  | "Proof"
  | "History"
  | "Errors";

interface VariantDef {
  id: string;
  label: string;
}

/** Labels of the Settings states in mocks.ts; the Record type keeps the two lists in step. */
const SETTINGS_LABELS: Record<SettingsStateId, string> = {
  signed_out: "Signed out",
  signing_in: "Signing in",
  signed_in: "Signed in · Seeker · Passed · Telegram",
  loading_account: "Loading account",
  new_account: "New account",
  identity_pending: "Check pending",
  identity_in_review: "Check in review",
  identity_declined: "Check declined",
  test_mode: "Test mode",
  features_off: "Features off",
  busy_export: "Busy export",
  busy_export_telegram: "Busy export to Telegram",
  error: "Error",
  session_expired: "Session expired",
  notice: "Notice",
};

const SCREEN_VARIANTS: Record<ScreenKey, VariantDef[]> = {
  Result: [
    { id: "idle", label: "Idle" },
    { id: "sample_file", label: "Sample file" },
    { id: "uploading", label: "Saving receipt" },
    { id: "awaiting_wallet", label: "Awaiting wallet" },
    { id: "sending", label: "Sending" },
    { id: "error", label: "Sign rejected" },
  ],
  Match: [
    { id: "ready_strong", label: "Strong match" },
    { id: "ready_possible", label: "Possible only" },
    { id: "loading", label: "Loading" },
    { id: "empty", label: "Empty" },
    { id: "error", label: "Error" },
    { id: "pasted", label: "Pasted signature" },
    { id: "pasted_loading", label: "Pasted · Loading" },
    { id: "pasted_error", label: "Pasted · Error" },
  ],
  Review: [
    { id: "confident", label: "Confident" },
    { id: "unsure", label: "Unsure fields" },
    { id: "manual", label: "Manual (no photo)" },
  ],
  Home: [
    { id: "disconnected_empty", label: "Disconnected · Empty" },
    { id: "connecting", label: "Connecting" },
    { id: "connected_empty", label: "Connected · Empty" },
    { id: "connected_list", label: "Connected · List" },
  ],
  Settings: (Object.keys(settingsStates) as SettingsStateId[]).map((id) => ({
    id,
    label: SETTINGS_LABELS[id],
  })),
  Capture: [
    { id: "flash_off", label: "Flash off" },
    { id: "flash_on", label: "Flash on" },
  ],
  Reading: [
    { id: "running", label: "In progress" },
    { id: "failed", label: "Unreadable receipt" },
  ],
  Proof: [
    { id: "ready", label: "Sealed proof" },
    { id: "file_stored", label: "File held" },
    { id: "emailing", label: "Opening email" },
    { id: "sending_telegram", label: "Sending to Telegram" },
    { id: "sent_telegram", label: "Sent to Telegram" },
    { id: "delivery_error", label: "Delivery error" },
    { id: "no_telegram", label: "No Telegram linked" },
  ],
  History: [
    { id: "list", label: "With proofs" },
    { id: "empty", label: "Empty" },
  ],
  Errors: [{ id: "all", label: "All 7 errors" }],
};

const SCREEN_ORDER: ScreenKey[] = [
  "Result",
  "Match",
  "Review",
  "Home",
  "Settings",
  "Capture",
  "Reading",
  "Proof",
  "History",
  "Errors",
];

const walletConnecting: WalletState = {
  status: "connecting",
  address: null,
  label: null,
};

const secondProof: Proof = {
  ...mockProof,
  id: "p_02",
  network: "mainnet",
  createdAt: "2026-12-08T11:10:00Z",
  verifyUrl: "https://costsnap.vercel.app/p/p_02",
  valuation: {
    ...mockValuation,
    receipt: receiptHotelEur,
    payment: {
      ...paymentSol,
      amount: 1.482,
    },
    rate: {
      token: paymentSol.token,
      usd: 170.25,
      fiat: 160.93,
      currency: "EUR",
      at: "2026-12-08T11:00:00Z",
      granularity: "hourly",
    },
    valueInReceiptCurrency: 238.5,
    gapToReceipt: 0,
    ifBookedAt: { dayAverage: 231.1, today: 249.8 },
  },
};

/* ---------- Worst-case fixtures for break-ui verification ---------- */

const worstReceipt: ReceiptFields = {
  date: "2026-12-10",
  time: null,
  timeZone: "America/Argentina/Buenos_Aires",
  amount: 1234567.89,
  currency: "UAH",
  merchant: "SAMPLE Restoratsiya Ukrainskoi Kukhni ta Hrylia na Podoli imeni Hryhoriya Skovorody",
  unsure: ["amount", "time", "merchant"],
};

const worstValuation: Valuation = {
  receipt: worstReceipt,
  payment: {
    ...paymentUsdc,
    amount: 29755.79,
  },
  rate: {
    ...mockValuation.rate,
    granularity: "daily",
  },
  valueInReceiptCurrency: 1234567.89,
  gapToReceipt: 42.15,
  ifBookedAt: { dayAverage: null, today: 1298412.5 },
};

const worstProof: Proof = {
  ...mockProof,
  id: "p_worst",
  network: "mainnet",
  verifyUrl: "https://costsnap.vercel.app/p/p_worst_9f2c4e7a1b3d5f60718293a4",
  valuation: worstValuation,
};

const worstNullProof: Proof = {
  ...mockProof,
  id: "p_null_merchant",
  valuation: {
    ...mockValuation,
    receipt: {
      ...receiptKyivDinner,
      merchant: null,
      time: null,
    },
    ifBookedAt: { dayAverage: null, today: null },
  },
};

const worstPastedCandidates: MatchCandidate[] = pastedCandidates.map((candidate) => ({
  ...candidate,
  payment: { ...candidate.payment, amount: 29755.79 },
  reasons: [
    ...candidate.reasons,
    "Rate from the hourly bucket because no 1-minute or 5-minute price exists for that time",
  ],
}));

const worstDeliveryError: UiError = {
  ...mockDeliveryError,
  message:
    "Telegram did not answer in time while sending the receipt file of 24.8 MB; the proof link was not sent either. Try again in a minute.",
};

function settingsStateFor(id: string, worst: boolean): SettingsState {
  const base = settingsStates[id as SettingsStateId] ?? settingsStates.signed_out;
  return worst ? worstSettingsState(base) : base;
}

const possibleOnlyCandidates: MatchCandidate[] = [
  {
    payment: paymentSol,
    score: 0.64,
    reasons: [
      "18 min after the receipt time",
      "Amount within 2.9% at that hour's rate",
    ],
  },
  {
    payment: paymentUsdc,
    score: 0.42,
    reasons: [
      "64 min before the receipt time",
      "Amount 9.5% off at that minute's rate",
    ],
  },
];

const DEMO_RECEIPT_URI =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="440" viewBox="0 0 320 440">
      <rect width="320" height="440" fill="#161622"/>
      <rect x="44" y="32" width="232" height="376" rx="8" fill="#1E1E2C" stroke="#36364A"/>
      <rect x="74" y="68" width="140" height="14" rx="4" fill="#FFFFFF" fill-opacity="0.35"/>
      <rect x="74" y="102" width="172" height="10" rx="4" fill="#FFFFFF" fill-opacity="0.18"/>
      <rect x="74" y="128" width="120" height="10" rx="4" fill="#FFFFFF" fill-opacity="0.18"/>
      <rect x="74" y="182" width="172" height="2" fill="#FFFFFF" fill-opacity="0.14"/>
      <rect x="74" y="210" width="150" height="20" rx="4" fill="#14F195" fill-opacity="0.65"/>
    </svg>`
  );

function MockCameraPreview() {
  return (
    <View style={styles.mockCamera}>
      <View style={styles.mockCameraReceipt}>
        <View style={styles.mockLineLg} />
        <View style={styles.mockLineSm} />
        <View style={styles.mockLineSm} />
        <View style={styles.mockDivider} />
        <View style={styles.mockLineAccent} />
      </View>
      <Text style={styles.mockCameraLabel}>Live camera slot</Text>
    </View>
  );
}

const noop = () => {};

export function Gallery() {
  const insets = useSafeAreaInsets();
  const [screen, setScreen] = useState<ScreenKey>("Result");
  const [variantId, setVariantId] = useState<string>("idle");
  const [worstCase, setWorstCase] = useState(false);
  const [lastAction, setLastAction] = useState<string>("Tap any control to test callbacks");

  // Interactive local states for previewing mutations cleanly
  const [draftFields, setDraftFields] = useState<ReceiptFields>(receiptKyivDinner);
  const [selectedSig, setSelectedSig] = useState<string | null>(paymentUsdc.signature);
  const [flashState, setFlashState] = useState<"off" | "on">("off");
  const [settingsEmail, setSettingsEmail] = useState(settingsStates.signed_out.email);
  const [settingsAutoSend, setSettingsAutoSend] = useState(true);

  const variants = SCREEN_VARIANTS[screen];

  /** The email field and the Telegram switch are live in the preview; a new state starts from its mock values. */
  const resetSettingsLocal = (id: string, worst: boolean) => {
    const state = settingsStateFor(id, worst);
    setSettingsEmail(state.email);
    setSettingsAutoSend(state.account?.telegram.autoSend ?? true);
  };

  const handleSelectScreen = (next: ScreenKey) => {
    setScreen(next);
    const first = SCREEN_VARIANTS[next][0];
    setVariantId(first.id);
    if (next === "Review") {
      setDraftFields(worstCase ? worstReceipt : receiptKyivDinner);
    }
    if (next === "Capture") {
      setFlashState("off");
    }
    if (next === "Match") {
      setSelectedSig(paymentUsdc.signature);
    }
    if (next === "Settings") {
      resetSettingsLocal(first.id, worstCase);
    }
  };

  const handleSelectVariant = (nextId: string) => {
    setVariantId(nextId);
    if (screen === "Review") {
      if (nextId === "confident") setDraftFields(worstCase ? worstReceipt : receiptKyivDinner);
      if (nextId === "unsure") setDraftFields(worstCase ? worstReceipt : receiptUnsure);
      if (nextId === "manual") setDraftFields(worstCase ? worstReceipt : receiptHotelEur);
    }
    if (screen === "Capture") {
      setFlashState(nextId === "flash_on" ? "on" : "off");
    }
    if (screen === "Match") {
      setSelectedSig(
        nextId === "ready_possible"
          ? paymentSol.signature
          : nextId.startsWith("pasted")
            ? pastedSignature
            : paymentUsdc.signature
      );
    }
    if (screen === "Settings") {
      resetSettingsLocal(nextId, worstCase);
    }
  };

  const activeValuation = worstCase ? worstValuation : mockValuation;
  const activeProof = worstCase ? worstProof : mockProof;
  const activeProofList = useMemo(
    () => (worstCase ? [worstProof, worstNullProof, secondProof] : [mockProof, secondProof]),
    [worstCase]
  );

  const log = (name: string) => () => setLastAction(`Callback: ${name}`);

  const renderPreview = () => {
    switch (screen) {
      case "Result": {
        const signing: ResultScreenProps["signing"] =
          variantId === "uploading"
            ? "uploading"
            : variantId === "awaiting_wallet"
              ? "awaiting_wallet"
              : variantId === "sending"
                ? "sending"
                : variantId === "error"
                  ? "error"
                  : "idle";
        return (
          <ResultScreen
            valuation={activeValuation}
            signing={signing}
            error={variantId === "error" ? mockErrors.sign_rejected : null}
            sampleFile={variantId === "sample_file"}
            onSign={log("onSign")}
            onBack={log("onBack")}
          />
        );
      }

      case "Match": {
        const isPossible = variantId === "ready_possible";
        const isPasted = variantId.startsWith("pasted");
        const state =
          variantId === "loading" || variantId === "pasted_loading"
            ? "loading"
            : variantId === "empty"
              ? "empty"
              : variantId === "error" || variantId === "pasted_error"
                ? "error"
                : "ready";
        const list = isPasted
          ? worstCase
            ? worstPastedCandidates
            : pastedCandidates
          : isPossible
            ? possibleOnlyCandidates
            : mockCandidates;
        return (
          <MatchScreen
            receipt={worstCase ? worstReceipt : receiptKyivDinner}
            state={state}
            candidates={state === "ready" ? list : []}
            selectedSignature={state === "ready" ? selectedSig : null}
            error={
              state === "empty"
                ? mockErrors.no_payments
                : variantId === "pasted_error"
                  ? pastedSignatureError
                  : state === "error"
                    ? mockErrors.rate_unavailable
                    : null
            }
            pastedSignature={isPasted ? pastedSignature : null}
            onSelect={(sig) => {
              setSelectedSig(sig);
              setLastAction(`onSelect(${sig.slice(0, 8)}…)`);
            }}
            onConfirm={log("onConfirm")}
            onRetry={log("onRetry")}
            onBack={log("onBack")}
            onUseSignature={(sig) => setLastAction(`onUseSignature(${sig.slice(0, 8)}…${sig.slice(-4)})`)}
            onClearSignature={log("onClearSignature")}
          />
        );
      }

      case "Review":
        return (
          <ReviewScreen
            imageUri={variantId === "manual" ? null : DEMO_RECEIPT_URI}
            fields={draftFields}
            onChange={(next) => {
              setDraftFields(next);
              setLastAction(`onChange(${next.amount} ${next.currency})`);
            }}
            onConfirm={log("onConfirm")}
            onRetake={log("onRetake")}
          />
        );

      case "Home": {
        const wallet =
          variantId === "connecting"
            ? walletConnecting
            : variantId === "connected_empty" || variantId === "connected_list"
              ? walletConnected
              : walletDisconnected;
        const recent = variantId === "connected_list" ? activeProofList : [];
        return (
          <HomeScreen
            wallet={wallet}
            recentProofs={recent}
            onConnect={log("onConnect")}
            onOpenSettings={log("onOpenSettings")}
            onOpenHistory={log("onOpenHistory")}
            onScan={log("onScan")}
            onTrySample={log("onTrySample")}
            onOpenProof={(id) => setLastAction(`onOpenProof(${id})`)}
          />
        );
      }

      case "Settings": {
        const state = settingsStateFor(variantId, worstCase);
        const account = state.account
          ? { ...state.account, telegram: { ...state.account.telegram, autoSend: settingsAutoSend } }
          : null;
        return (
          <SettingsScreen
            {...state}
            account={account}
            email={settingsEmail}
            onBack={log("onBack")}
            onSignIn={log("onSignIn")}
            onRefresh={log("onRefresh")}
            onDisconnect={log("onDisconnect")}
            onVerifyIdentity={log("onVerifyIdentity")}
            onLinkTelegram={log("onLinkTelegram")}
            onUnlinkTelegram={log("onUnlinkTelegram")}
            onToggleTelegramAutoSend={(next) => {
              setSettingsAutoSend(next);
              setLastAction(`onToggleTelegramAutoSend(${next})`);
            }}
            onChangeEmail={(next) => {
              setSettingsEmail(next);
              setLastAction(`onChangeEmail(${next || "empty"})`);
            }}
            onExport={log("onExport")}
            onExportToTelegram={log("onExportToTelegram")}
            onOpenHistory={log("onOpenHistory")}
            onOpenPrivacy={log("onOpenPrivacy")}
            onOpenTerms={log("onOpenTerms")}
          />
        );
      }

      case "Capture":
        return (
          <CaptureScreen
            cameraSlot={<MockCameraPreview />}
            flash={flashState}
            onToggleFlash={() => {
              setFlashState((prev) => (prev === "on" ? "off" : "on"));
              setLastAction("onToggleFlash");
            }}
            onShoot={log("onShoot")}
            onPickFile={log("onPickFile")}
            onClose={log("onClose")}
          />
        );

      case "Reading": {
        const failed = variantId === "failed";
        return (
          <ReadingScreen
            imageUri={DEMO_RECEIPT_URI}
            steps={
              failed
                ? [
                    { label: "Optimizing receipt photo", state: "done" },
                    { label: "Reading total, date, and currency", state: "failed" },
                    { label: "Checking time zone", state: "waiting" },
                  ]
                : [
                    { label: "Optimizing receipt photo", state: "done" },
                    { label: "Reading total, date, and currency", state: "active" },
                    { label: "Checking time zone", state: "waiting" },
                  ]
            }
            error={failed ? mockErrors.unreadable_receipt : null}
            onRetry={log("onRetry")}
            onEnterByHand={log("onEnterByHand")}
            onCancel={log("onCancel")}
          />
        );
      }

      case "Proof": {
        // "Sealed proof" is a proof from before receipt escrow; every later state holds the receipt file.
        const proof: Proof =
          variantId === "ready"
            ? activeProof
            : { ...activeProof, signer: walletConnected.address ?? undefined, fileStored: true };
        const delivery: ProofScreenProps["delivery"] =
          variantId === "emailing"
            ? "emailing"
            : variantId === "sending_telegram"
              ? "sending_telegram"
              : variantId === "sent_telegram"
                ? "sent_telegram"
                : "idle";
        return (
          <ProofScreen
            proof={proof}
            onShare={log("onShare")}
            onCopyLink={log("onCopyLink")}
            onOpenExplorer={log("onOpenExplorer")}
            onDone={log("onDone")}
            onEmail={log("onEmail")}
            onSendTelegram={variantId === "no_telegram" ? null : log("onSendTelegram")}
            delivery={delivery}
            deliveryError={
              variantId === "delivery_error" ? (worstCase ? worstDeliveryError : mockDeliveryError) : null
            }
          />
        );
      }

      case "History":
        return (
          <HistoryScreen
            proofs={variantId === "empty" ? [] : activeProofList}
            onOpenProof={(id) => setLastAction(`onOpenProof(${id})`)}
            onScan={log("onScan")}
            onBack={log("onBack")}
          />
        );

      case "Errors": {
        const allErrors: UiError[] = Object.values(mockErrors);
        return (
          <ScrollView
            style={styles.errorsScroll}
            contentContainerStyle={styles.errorsContent}
            showsVerticalScrollIndicator={false}
          >
            <Text style={styles.errorsHeading}>All UiError kinds (mocks.errors)</Text>
            {allErrors.map((err) => (
              <ErrorBanner
                key={err.kind}
                error={err}
                onRetry={err.retryable ? log(`retry:${err.kind}`) : noop}
                triggerHaptic={false}
              />
            ))}
          </ScrollView>
        );
      }
    }
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* Compact Dev Gallery Chrome */}
      <View style={styles.chrome}>
        <View style={styles.chromeTop}>
          <Text style={styles.chromeTitle}>CostSnap Gallery</Text>
          <View style={styles.datasetSwitch}>
            <PressableScale
              testID="gallery-dataset-demo"
              onPress={() => {
                setWorstCase(false);
                if (screen === "Review") setDraftFields(receiptKyivDinner);
                if (screen === "Settings") resetSettingsLocal(variantId, false);
              }}
              contentStyle={[styles.switchPill, !worstCase && styles.switchPillActive]}
            >
              <Text style={[styles.switchText, !worstCase && styles.switchTextActive]}>Demo</Text>
            </PressableScale>
            <PressableScale
              testID="gallery-dataset-worst"
              onPress={() => {
                setWorstCase(true);
                if (screen === "Review") setDraftFields(worstReceipt);
                if (screen === "Settings") resetSettingsLocal(variantId, true);
              }}
              contentStyle={[styles.switchPill, worstCase && styles.switchPillWorst]}
            >
              <Text style={[styles.switchText, worstCase && styles.switchTextWorst]}>Worst case</Text>
            </PressableScale>
          </View>
        </View>

        {/* Screen selector strip */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipStrip}
        >
          {SCREEN_ORDER.map((key) => {
            const active = screen === key;
            return (
              <PressableScale
                key={key}
                testID={`gallery-screen-${key}`}
                onPress={() => handleSelectScreen(key)}
                contentStyle={[styles.tabChip, active && styles.tabChipActive]}
              >
                <Text style={[styles.tabText, active && styles.tabTextActive]}>{key}</Text>
              </PressableScale>
            );
          })}
        </ScrollView>

        {/* State variant selector strip */}
        {variants.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipStrip}
          >
            {variants.map((v) => {
              const active = variantId === v.id;
              return (
                <PressableScale
                  key={v.id}
                  testID={`gallery-variant-${v.id}`}
                  onPress={() => handleSelectVariant(v.id)}
                  contentStyle={[styles.varChip, active && styles.varChipActive]}
                >
                  <Text style={[styles.varText, active && styles.varTextActive]}>{v.label}</Text>
                </PressableScale>
              );
            })}
          </ScrollView>
        ) : null}

        <Text style={styles.actionLog} numberOfLines={1}>
          {lastAction}
        </Text>
      </View>

      {/* Active Screen Preview Stage */}
      <View style={styles.stage}>{renderPreview()}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: theme.colors.bg,
  },
  chrome: {
    backgroundColor: theme.colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.borderStrong,
    paddingHorizontal: theme.space.sm,
    paddingTop: theme.space.xs,
    paddingBottom: theme.space.xs,
    gap: 7,
  },
  chromeTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.xs,
  },
  chromeTitle: {
    fontFamily: theme.fonts.monoSemiBold,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textSecondary,
  },
  datasetSwitch: {
    flexDirection: "row",
    backgroundColor: theme.colors.surfaceInset,
    borderRadius: theme.radius.xs,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: 2,
    gap: 2,
  },
  switchPill: {
    paddingHorizontal: theme.space.xs + 2,
    paddingVertical: 4,
    borderRadius: 4,
  },
  switchPillActive: {
    backgroundColor: theme.colors.surfaceElevated,
  },
  switchPillWorst: {
    backgroundColor: theme.colors.warningDim,
  },
  switchText: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: 11,
    color: theme.colors.textMuted,
  },
  switchTextActive: {
    color: theme.colors.textPrimary,
  },
  switchTextWorst: {
    color: theme.colors.warning,
  },
  chipStrip: {
    flexDirection: "row",
    gap: 6,
  },
  tabChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: theme.radius.xs,
    backgroundColor: theme.colors.surfaceInset,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  tabChipActive: {
    backgroundColor: theme.colors.accentGreen,
    borderColor: theme.colors.accentGreen,
  },
  tabText: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: 12,
    color: theme.colors.textSecondary,
  },
  tabTextActive: {
    fontFamily: theme.fonts.sansBold,
    color: theme.colors.textOnAccent,
  },
  varChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: theme.radius.xs,
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  varChipActive: {
    backgroundColor: theme.colors.accentPurpleDim,
    borderColor: theme.colors.accentPurpleBorder,
  },
  varText: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: 11,
    color: theme.colors.textMuted,
  },
  varTextActive: {
    color: theme.colors.accentPurpleText,
  },
  actionLog: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: 10.5,
    color: theme.colors.textMuted,
  },
  stage: {
    flex: 1,
  },
  mockCamera: {
    flex: 1,
    backgroundColor: "#0D0E14",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.space.md,
  },
  mockCameraReceipt: {
    width: 190,
    height: 250,
    borderRadius: theme.radius.sm,
    backgroundColor: "#1B1C28",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
    padding: theme.space.lg,
    gap: theme.space.sm,
    justifyContent: "center",
  },
  mockLineLg: {
    height: 12,
    width: "75%",
    borderRadius: 4,
    backgroundColor: "rgba(255,255,255,0.28)",
  },
  mockLineSm: {
    height: 8,
    width: "55%",
    borderRadius: 4,
    backgroundColor: "rgba(255,255,255,0.15)",
  },
  mockDivider: {
    height: 1,
    backgroundColor: "rgba(255,255,255,0.16)",
    marginVertical: theme.space.xs,
  },
  mockLineAccent: {
    height: 16,
    width: "65%",
    borderRadius: 4,
    backgroundColor: "rgba(20,241,149,0.55)",
  },
  mockCameraLabel: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: 11,
    color: theme.colors.textMuted,
  },
  errorsScroll: {
    flex: 1,
    backgroundColor: theme.colors.bg,
  },
  errorsContent: {
    padding: theme.space.md,
    gap: theme.space.sm,
  },
  errorsHeading: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.subtitle.fontSize,
    color: theme.colors.textPrimary,
    marginBottom: theme.space.xs,
  },
});

export default Gallery;
