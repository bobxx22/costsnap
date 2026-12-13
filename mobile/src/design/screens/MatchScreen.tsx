/**
 * MatchScreen — Matches the receipt against outgoing wallet payments.
 * States: loading, ready (Strong match or Possible-only caution), empty, error.
 * Shows match confidence strictly in plain words, never raw numeric scores.
 * A quiet row lets the person paste the payment's transaction signature instead of searching around the receipt time.
 */

import React, { useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import type { MatchCandidate, MatchScreenProps } from "../contract";
import { InlineAmount } from "../components/AmountText";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { AlertIcon, CheckIcon, ChevronRightIcon, CloseIcon, ReceiptIcon } from "../components/Icons";
import { PressableScale } from "../components/PressableScale";
import { ReceiptSlip } from "../components/ReceiptSlip";
import { SampleBadge } from "../components/SampleBadge";
import { ScreenHeader } from "../components/ScreenHeader";
import { theme } from "../theme";
import {
  displayMerchant,
  formatFiat,
  formatIsoDateTime,
  formatReadableDate,
  formatTokenAmount,
  formatZoneCity,
  getMatchTier,
  isSampleReceipt,
  isTransactionSignature,
  shortenMiddle,
} from "../utils/format";

function CandidateCard({
  candidate,
  selected,
  timeZone,
  onSelect,
}: {
  candidate: MatchCandidate;
  selected: boolean;
  timeZone: string;
  onSelect: () => void;
}) {
  const { payment, score, reasons } = candidate;
  const { tier, label } = getMatchTier(score);

  const badgeBg =
    tier === "strong"
      ? theme.colors.accentGreenDim
      : tier === "possible"
        ? theme.colors.warningDim
        : theme.colors.surfaceElevated;

  const badgeBorder =
    tier === "strong"
      ? theme.colors.accentGreenBorder
      : tier === "possible"
        ? theme.colors.warningBorder
        : theme.colors.border;

  const badgeText =
    tier === "strong"
      ? theme.colors.accentGreen
      : tier === "possible"
        ? theme.colors.warning
        : theme.colors.textSecondary;

  const handlePress = () => {
    void Haptics.selectionAsync().catch(() => {});
    onSelect();
  };

  return (
    <PressableScale
      onPress={handlePress}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      accessibilityLabel={`${formatTokenAmount(payment.amount, payment.token.symbol)}, ${label}`}
      contentStyle={[styles.candidateCard, selected && styles.candidateSelected]}
    >
      <View style={styles.candidateTop}>
        <View style={styles.candidateLeft}>
          <View style={[styles.radioOuter, selected && styles.radioOuterSelected]}>
            {selected ? <CheckIcon size={12} color={theme.colors.textOnAccent} /> : null}
          </View>
          <View style={styles.candidateTitleCol}>
            <InlineAmount
              value={formatTokenAmount(payment.amount, payment.token.symbol)}
              size="lg"
            />
            <Text style={styles.candidateMeta} numberOfLines={1}>
              {formatIsoDateTime(payment.time, timeZone)} · To {shortenMiddle(payment.to, 4, 4)}
            </Text>
          </View>
        </View>

        <View style={[styles.tierPill, { backgroundColor: badgeBg, borderColor: badgeBorder }]}>
          <View style={[styles.tierDot, { backgroundColor: badgeText }]} />
          <Text style={[styles.tierLabel, { color: badgeText }]} numberOfLines={1}>
            {label}
          </Text>
        </View>
      </View>

      {reasons.length > 0 ? (
        <View style={styles.reasonsList}>
          {reasons.map((reason, idx) => (
            <View key={`${idx}-${reason}`} style={styles.reasonRow}>
              <View style={styles.reasonBullet} />
              <Text style={styles.reasonText}>{reason}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </PressableScale>
  );
}

/** Paste one payment's transaction signature and look up only that transaction. Opens inline from a quiet row. */
function SignatureLookup({
  hasPasted,
  onUseSignature,
}: {
  hasPasted: boolean;
  onUseSignature: (signature: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const trimmed = draft.trim();
  const valid = isTransactionSignature(trimmed);
  const rowLabel = hasPasted
    ? "Paste another transaction signature"
    : "Know the payment? Paste its transaction signature";

  const handleSubmit = () => {
    if (!valid) return;
    onUseSignature(trimmed);
    setDraft("");
    setOpen(false);
  };

  const handleClose = () => {
    setDraft("");
    setOpen(false);
  };

  if (!open) {
    return (
      <PressableScale
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={rowLabel}
        contentStyle={styles.lookupRow}
      >
        <Text style={styles.lookupRowText}>{rowLabel}</Text>
        <ChevronRightIcon size={16} color={theme.colors.textMuted} />
      </PressableScale>
    );
  }

  const hint =
    trimmed.length === 0
      ? "Copy it from your wallet's activity or a Solana explorer: 64 to 90 letters and digits."
      : valid
        ? null
        : "This is not a transaction signature yet: it has 64 to 90 letters and digits, without 0, O, I or l.";

  return (
    <View style={styles.lookupBox}>
      <View style={styles.lookupHeader}>
        <Text style={styles.lookupTitle}>Transaction signature</Text>
        <PressableScale
          onPress={handleClose}
          accessibilityRole="button"
          accessibilityLabel="Close the signature field"
          contentStyle={styles.lookupClose}
        >
          <CloseIcon size={16} color={theme.colors.textSecondary} />
        </PressableScale>
      </View>
      <TextInput
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={handleSubmit}
        placeholder="Paste the signature"
        placeholderTextColor={theme.colors.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        autoFocus
        multiline={false}
        numberOfLines={1}
        returnKeyType="search"
        accessibilityLabel="Transaction signature"
        style={styles.lookupInput}
      />
      {hint ? (
        <Text style={[styles.lookupHint, trimmed.length > 0 && styles.lookupHintWarn]}>{hint}</Text>
      ) : null}
      <Button
        label="Look up"
        onPress={handleSubmit}
        disabled={!valid}
        variant="secondary"
        compact
        haptic="light"
      />
    </View>
  );
}

export function MatchScreen({
  receipt,
  state,
  candidates,
  selectedSignature,
  error,
  pastedSignature,
  onSelect,
  onConfirm,
  onRetry,
  onBack,
  onUseSignature,
  onClearSignature,
}: MatchScreenProps) {
  const insets = useSafeAreaInsets();
  const isSample = isSampleReceipt(receipt);
  const hasStrongMatch = candidates.some((item) => item.score >= 0.8);
  const canConfirm = state === "ready" && Boolean(selectedSignature);
  const isPasted = Boolean(pastedSignature);
  const lookup = <SignatureLookup hasPasted={isPasted} onUseSignature={onUseSignature} />;

  const receiptTimeSummary = receipt.time
    ? `${formatReadableDate(receipt.date)} · ${receipt.time} ${formatZoneCity(receipt.timeZone)}`
    : `${formatReadableDate(receipt.date)} · Time not printed`;

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.headerWrap}>
        <ScreenHeader
          title="Match payment"
          leftAction={{ kind: "back", label: "Edit", onPress: onBack }}
          rightSlot={isSample ? <SampleBadge /> : null}
        />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Target receipt summary bar */}
        <View style={styles.receiptBanner}>
          <View style={styles.receiptBannerIcon}>
            <ReceiptIcon size={18} color={theme.colors.textSecondary} />
          </View>
          <View style={styles.receiptBannerInfo}>
            <Text style={styles.receiptBannerMerchant} numberOfLines={2}>
              {displayMerchant(receipt.merchant)}
            </Text>
            <Text style={styles.receiptBannerSub} numberOfLines={1}>
              {receiptTimeSummary}
            </Text>
          </View>
          <InlineAmount
            value={formatFiat(receipt.amount, receipt.currency)}
            size="md"
          />
        </View>

        {pastedSignature ? (
          <View style={styles.pastedNotice}>
            <View style={styles.pastedCopy}>
              <Text style={styles.pastedTitle}>Showing the transaction you pasted</Text>
              <Text style={styles.pastedSignature} numberOfLines={1}>
                {shortenMiddle(pastedSignature, 8, 8)}
              </Text>
            </View>
            <PressableScale
              onPress={onClearSignature}
              accessibilityRole="button"
              accessibilityLabel="Search around the receipt time"
              contentStyle={styles.pastedLink}
            >
              <Text style={styles.pastedLinkText}>Search around the receipt time</Text>
            </PressableScale>
          </View>
        ) : null}

        {state === "loading" ? (
          <ReceiptSlip showSecurityStripe activeSweep style={styles.stateSlip}>
            <View style={styles.loadingBody}>
              <ActivityIndicator size="small" color={theme.colors.accentGreen} />
              <Text style={styles.stateTitle}>
                {isPasted ? "Reading the transaction" : "Searching outgoing payments"}
              </Text>
              <Text style={styles.stateCopy}>
                {isPasted
                  ? "Reading the transaction you pasted and converting each payment in it at the market rate nearest it."
                  : "Checking your wallet activity near the receipt time and converting each payment at the market rate nearest it."}
              </Text>
            </View>
          </ReceiptSlip>
        ) : null}

        {state === "error" && error ? (
          <View style={styles.errorWrap}>
            <ErrorBanner
              error={error}
              onRetry={error.retryable ? onRetry : undefined}
              retryLabel="Search again"
            />
            <Button
              label="Edit receipt details"
              onPress={onBack}
              variant="secondary"
              compact
            />
            {lookup}
          </View>
        ) : null}

        {state === "empty" ? (
          <ReceiptSlip showSecurityStripe={false} style={styles.stateSlip}>
            <View style={styles.emptyBody}>
              <View style={styles.emptyIconWrap}>
                <AlertIcon size={22} color={theme.colors.textSecondary} />
              </View>
              <Text style={styles.stateTitle}>No payment found</Text>
              <Text style={styles.stateCopy}>
                {error?.message ??
                  "No outgoing payment from this wallet was found near that receipt time."}
              </Text>
              <Text style={styles.emptyHint}>
                {isPasted
                  ? "Check that the transaction was sent from the connected wallet, or search around the receipt time."
                  : "Check the receipt date, time zone, or total, then try again."}
              </Text>
              <View style={styles.emptyActions}>
                <Button label="Edit receipt details" onPress={onBack} variant="primary" compact />
                <Button label="Search again" onPress={onRetry} variant="secondary" compact />
              </View>
            </View>
          </ReceiptSlip>
        ) : null}

        {state === "empty" ? lookup : null}

        {state === "ready" ? (
          <View style={styles.readyWrap}>
            {!hasStrongMatch && candidates.length > 0 ? (
              <View style={styles.cautionBanner} accessibilityRole="alert">
                <AlertIcon size={18} color={theme.colors.warning} />
                <View style={styles.cautionCopy}>
                  <Text style={styles.cautionTitle}>No strong match found</Text>
                  <Text style={styles.cautionText}>
                    A wrong link is worse than none. Verify the time and token amount before selecting a payment.
                  </Text>
                </View>
              </View>
            ) : null}

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>
                {isPasted
                  ? candidates.length === 1
                    ? "1 payment in this transaction"
                    : `${candidates.length} payments in this transaction`
                  : candidates.length === 1
                    ? "1 candidate found"
                    : `${candidates.length} candidates found`}
              </Text>
              {!isPasted || candidates.length > 1 ? (
                <Text style={styles.sectionHint}>{isPasted ? "Best fit first" : "Closest first"}</Text>
              ) : null}
            </View>

            <View style={styles.candidateList}>
              {candidates.map((candidate) => (
                <CandidateCard
                  key={candidate.payment.signature}
                  candidate={candidate}
                  selected={candidate.payment.signature === selectedSignature}
                  timeZone={receipt.timeZone}
                  onSelect={() => onSelect(candidate.payment.signature)}
                />
              ))}
            </View>

            <Text style={styles.attribution}>
              Amounts compared using historical market rates by CoinGecko.
            </Text>

            {lookup}
          </View>
        ) : null}
      </ScrollView>

      {state === "ready" ? (
        <View
          style={[
            styles.footer,
            { paddingBottom: Math.max(insets.bottom, theme.space.md) },
          ]}
        >
          {!canConfirm ? (
            <Text style={styles.footerReason}>Select a payment above to lock its rate.</Text>
          ) : null}
          <Button
            label="Lock rate for payment"
            onPress={onConfirm}
            disabled={!canConfirm}
            haptic="light"
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: theme.colors.bg,
  },
  headerWrap: {
    paddingHorizontal: theme.space.md,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.xs,
    paddingBottom: theme.space.xl,
    gap: theme.space.md,
  },
  receiptBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.space.sm + 2,
    paddingVertical: theme.space.sm,
    gap: theme.space.sm,
  },
  receiptBannerIcon: {
    width: 36,
    height: 36,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.colors.surfaceElevated,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  receiptBannerInfo: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  receiptBannerMerchant: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textPrimary,
  },
  receiptBannerSub: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.micro.fontSize,
    lineHeight: theme.type.micro.lineHeight,
    color: theme.colors.textMuted,
    fontVariant: ["tabular-nums"],
  },
  stateSlip: {
    marginTop: theme.space.xs,
  },
  loadingBody: {
    alignItems: "center",
    paddingVertical: theme.space.xl,
    gap: theme.space.sm,
  },
  emptyBody: {
    alignItems: "center",
    paddingVertical: theme.space.md,
    gap: theme.space.sm,
  },
  emptyIconWrap: {
    width: 44,
    height: 44,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.surfaceElevated,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  stateTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.title.fontSize,
    lineHeight: theme.type.title.lineHeight,
    color: theme.colors.textPrimary,
    textAlign: "center",
  },
  stateCopy: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textSecondary,
    textAlign: "center",
  },
  emptyHint: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.caption.fontSize,
    lineHeight: theme.type.caption.lineHeight,
    color: theme.colors.textMuted,
    textAlign: "center",
  },
  emptyActions: {
    width: "100%",
    gap: theme.space.xs,
    marginTop: theme.space.sm,
  },
  errorWrap: {
    gap: theme.space.sm,
  },
  readyWrap: {
    gap: theme.space.sm,
  },
  cautionBanner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.space.sm,
    backgroundColor: theme.colors.warningDim,
    borderWidth: 1,
    borderColor: theme.colors.warningBorder,
    borderRadius: theme.radius.md,
    padding: theme.space.sm + 2,
  },
  cautionCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  cautionTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    color: theme.colors.warning,
  },
  cautionText: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 17,
    color: theme.colors.textSecondary,
  },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    paddingHorizontal: 2,
  },
  sectionTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    color: theme.colors.textSecondary,
  },
  sectionHint: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.micro.fontSize,
    color: theme.colors.textMuted,
  },
  candidateList: {
    gap: theme.space.sm,
  },
  candidateCard: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    padding: theme.space.md,
    gap: theme.space.sm,
  },
  candidateSelected: {
    backgroundColor: theme.colors.slip,
    borderColor: theme.colors.accentGreen,
  },
  candidateTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
  candidateLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.space.sm,
  },
  radioOuter: {
    width: 22,
    height: 22,
    marginTop: 2,
    borderRadius: theme.radius.pill,
    borderWidth: 1.5,
    borderColor: theme.colors.borderStrong,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  radioOuterSelected: {
    backgroundColor: theme.colors.accentGreen,
    borderColor: theme.colors.accentGreen,
  },
  candidateTitleCol: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  candidateMeta: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.micro.fontSize,
    lineHeight: theme.type.micro.lineHeight,
    color: theme.colors.textSecondary,
    fontVariant: ["tabular-nums"],
  },
  tierPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: theme.space.xs,
    paddingVertical: 4,
    borderRadius: theme.radius.xs,
    borderWidth: 1,
    flexShrink: 0,
  },
  tierDot: {
    width: 6,
    height: 6,
    borderRadius: theme.radius.pill,
  },
  tierLabel: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.micro.fontSize,
    lineHeight: theme.type.micro.lineHeight,
  },
  reasonsList: {
    paddingTop: theme.space.xs,
    borderTopWidth: 1,
    borderTopColor: theme.colors.borderSubtle,
    gap: 5,
  },
  reasonRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.space.xs,
  },
  reasonBullet: {
    width: 4,
    height: 4,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.textMuted,
    marginTop: 7,
    flexShrink: 0,
  },
  reasonText: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 17,
    color: theme.colors.textSecondary,
  },
  attribution: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.micro.fontSize,
    color: theme.colors.textMuted,
    textAlign: "center",
    marginTop: theme.space.xxs,
  },
  pastedNotice: {
    backgroundColor: theme.colors.accentPurpleDim,
    borderWidth: 1,
    borderColor: theme.colors.accentPurpleBorder,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.space.sm + 2,
    paddingTop: theme.space.sm,
  },
  pastedCopy: {
    gap: 3,
  },
  pastedTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textPrimary,
  },
  pastedSignature: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.monoSmall.fontSize,
    lineHeight: theme.type.monoSmall.lineHeight,
    color: theme.colors.textSecondary,
    fontVariant: ["tabular-nums"],
  },
  pastedLink: {
    minHeight: theme.sizes.touchMin,
    justifyContent: "center",
    alignSelf: "flex-start",
  },
  pastedLinkText: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    color: theme.colors.accentPurpleText,
  },
  lookupRow: {
    minHeight: theme.sizes.touchMin,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.xs,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.colors.borderSubtle,
  },
  lookupRowText: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 17,
    color: theme.colors.textSecondary,
  },
  lookupBox: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    padding: theme.space.md,
    paddingTop: theme.space.xs,
    gap: theme.space.sm,
  },
  lookupHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
  lookupTitle: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    color: theme.colors.textPrimary,
  },
  lookupClose: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    marginRight: -theme.space.xs,
  },
  lookupInput: {
    minHeight: theme.sizes.touchMin,
    backgroundColor: theme.colors.surfaceInset,
    borderWidth: 1,
    borderColor: theme.colors.borderStrong,
    borderRadius: theme.radius.sm,
    paddingHorizontal: theme.space.sm + 2,
    paddingVertical: theme.space.xs + 2,
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.monoSmall.fontSize + 1,
    color: theme.colors.textPrimary,
  },
  lookupHint: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 17,
    color: theme.colors.textMuted,
  },
  lookupHintWarn: {
    color: theme.colors.warning,
  },
  footer: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.sm,
    backgroundColor: theme.colors.bg,
    borderTopWidth: 1,
    borderTopColor: theme.colors.borderSubtle,
    gap: theme.space.xs,
  },
  footerReason: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textSecondary,
    textAlign: "center",
  },
});
