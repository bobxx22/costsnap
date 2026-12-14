/**
 * ResultScreen — Hero screen of CostSnap (Thermal Seal).
 * Shows one arm's-length fiat total locked at the rate nearest the payment,
 * explicit granularity + CoinGecko attribution, onchain payment anchor,
 * comparison against day-average / today rates, and signing CTA.
 * Signing runs "uploading" (the receipt file goes to CostSnap) -> "awaiting_wallet" -> "sending".
 * The bundled sample receipt (`sampleFile`) is a public file and nothing is uploaded for it; the helper line says so.
 */

import React, { useEffect } from "react";
import { Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import type { ResultScreenProps } from "../contract";
import { HeroAmount, InlineAmount } from "../components/AmountText";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { GranularityBadge } from "../components/GranularityBadge";
import { ExternalLinkIcon, ShieldCheckIcon } from "../components/Icons";
import { PressableScale } from "../components/PressableScale";
import { ReceiptSlip, ReceiptTearLine } from "../components/ReceiptSlip";
import { SampleBadge } from "../components/SampleBadge";
import { ScreenHeader } from "../components/ScreenHeader";
import { theme } from "../theme";
import {
  displayMerchant,
  formatFiat,
  formatIsoTimeInZone,
  formatRatePrice,
  formatReadableDate,
  formatSignedFiat,
  formatTokenAmount,
  isSampleReceipt,
  shortenMiddle,
} from "../utils/format";

/** The contract's props, plus one optional prop of this screen's own. */
export interface ResultScreenViewProps extends ResultScreenProps {
  /** The receipt is the sample file that comes with the app: public, and nothing is uploaded for it. */
  sampleFile?: boolean;
}

export function ResultScreen({
  valuation,
  signing,
  error,
  onSign,
  onBack,
  sampleFile = false,
}: ResultScreenViewProps) {
  const insets = useSafeAreaInsets();
  const { receipt, payment, rate, valueInReceiptCurrency, gapToReceipt, ifBookedAt } = valuation;

  const isBusy = signing === "uploading" || signing === "awaiting_wallet" || signing === "sending";
  const isSample = isSampleReceipt(receipt);
  const rateTimeLabel = formatIsoTimeInZone(rate.at, receipt.timeZone);
  const paymentTimeLabel = formatIsoTimeInZone(payment.time, receipt.timeZone);
  const showUsdReference = rate.currency.trim().toUpperCase() !== "USD";

  const hasDayAverage = ifBookedAt.dayAverage !== null && Number.isFinite(ifBookedAt.dayAverage);
  const hasToday = ifBookedAt.today !== null && Number.isFinite(ifBookedAt.today);
  const hasComparisons = hasDayAverage || hasToday;

  const dayAvgDelta = hasDayAverage ? (ifBookedAt.dayAverage as number) - valueInReceiptCurrency : null;
  const todayDelta = hasToday ? (ifBookedAt.today as number) - valueInReceiptCurrency : null;

  useEffect(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }, [valuation.payment.signature]);

  const handleOpenExplorer = () => {
    if (!payment.explorerUrl) return;
    void Linking.openURL(payment.explorerUrl).catch(() => {});
  };

  const signButtonLabel =
    signing === "uploading"
      ? "Saving the receipt…"
      : signing === "awaiting_wallet"
        ? "Confirm in wallet…"
        : signing === "sending"
          ? "Writing proof to Solana…"
          : "Sign proof on Solana";

  const signingHelper =
    signing === "uploading"
      ? "Sending the receipt file to CostSnap, where it stays private. Your wallet asks you to sign next."
      : signing === "awaiting_wallet"
        ? "Approve the signature request in your wallet."
        : signing === "sending"
          ? "Submitting receipt hash and locked rate snapshot."
          : sampleFile
            ? "Public on Solana for good: your wallet, the totals, times, payment, rate and the receipt's SHA-256. The sample receipt is a public file that comes with the app; nothing is uploaded."
            : "Public on Solana for good: your wallet, the totals, times, payment, rate and the receipt's SHA-256. CostSnap keeps the receipt file privately as evidence; it is never public.";

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.headerWrap}>
        <ScreenHeader
          leftAction={{ kind: "back", label: "Back", onPress: onBack }}
          rightSlot={isSample ? <SampleBadge label="SAMPLE RECEIPT" /> : null}
        />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <ReceiptSlip
          showSecurityStripe
          activeSweep={isBusy}
          animateEntrance
          style={styles.slip}
        >
          {/* Top Half: Locked Fiat Value & Honest Rate Granularity */}
          <View style={styles.topSection}>
            <View style={styles.merchantRow}>
              <Text style={styles.merchant} numberOfLines={3}>
                {displayMerchant(receipt.merchant)}
              </Text>
              <Text style={styles.dateText}>{formatReadableDate(receipt.date)}</Text>
            </View>

            <HeroAmount
              amount={valueInReceiptCurrency}
              currency={receipt.currency}
              style={styles.heroAmount}
            />

            <View style={styles.rateBlock}>
              <Text style={styles.rateEquation}>
                1 {rate.token.symbol} = {formatRatePrice(rate.fiat)} {rate.currency.toUpperCase()}
                {showUsdReference ? (
                  <Text style={styles.rateUsd}> ({formatRatePrice(rate.usd)} USD)</Text>
                ) : null}
              </Text>

              <GranularityBadge
                granularity={rate.granularity}
                timeLabel={rateTimeLabel}
                style={styles.granularityBadge}
              />

              <Text style={styles.attribution}>Price data by CoinGecko</Text>
            </View>
          </View>

          <ReceiptTearLine />

          {/* Bottom Half: Matched Solana Payment & Why This Minute Matters */}
          <View style={styles.evidenceSection}>
            <View style={styles.kvRow}>
              <Text style={styles.kvLabel}>Solana payment</Text>
              <InlineAmount value={formatTokenAmount(payment.amount, payment.token.symbol)} />
            </View>

            <View style={styles.kvRow}>
              <Text style={styles.kvLabel}>Block time</Text>
              <InlineAmount value={paymentTimeLabel} tone="secondary" size="sm" />
            </View>

            <View style={styles.kvRow}>
              <Text style={styles.kvLabel}>Recipient</Text>
              <PressableScale
                onPress={handleOpenExplorer}
                accessibilityRole="link"
                accessibilityLabel={`Open payment ${shortenMiddle(payment.to, 4, 4)} in Solana Explorer`}
                contentStyle={styles.explorerChip}
              >
                <Text style={styles.explorerAddr}>{shortenMiddle(payment.to, 4, 4)}</Text>
                <Text style={styles.explorerWord}>Explorer</Text>
                <ExternalLinkIcon size={13} color={theme.colors.accentPurpleText} />
              </PressableScale>
            </View>

            <View style={styles.kvRow}>
              <Text style={styles.kvLabel}>Receipt total</Text>
              <View style={styles.receiptTotalCol}>
                <InlineAmount value={formatFiat(receipt.amount, receipt.currency)} />
                <Text
                  style={[
                    styles.gapText,
                    Math.abs(gapToReceipt) <= Math.max(receipt.amount * 0.01, 1)
                      ? styles.gapTight
                      : styles.gapWide,
                  ]}
                >
                  Gap {formatSignedFiat(gapToReceipt, receipt.currency)}
                </Text>
              </View>
            </View>

            {hasComparisons ? (
              <View style={styles.compareBlock}>
                <Text style={styles.compareTitle}>If booked at another rate</Text>
                <View style={styles.compareGrid}>
                  {hasDayAverage ? (
                    <View style={styles.compareCell}>
                      <Text style={styles.compareLabel}>Day average</Text>
                      <InlineAmount
                        value={formatFiat(ifBookedAt.dayAverage as number, receipt.currency)}
                        size="md"
                        style={styles.compareValue}
                      />
                      {dayAvgDelta !== null ? (
                        <InlineAmount
                          value={formatSignedFiat(dayAvgDelta, receipt.currency)}
                          tone={dayAvgDelta < 0 ? "purple" : "positive"}
                          size="sm"
                        />
                      ) : null}
                    </View>
                  ) : null}

                  {hasToday ? (
                    <View style={styles.compareCell}>
                      <Text style={styles.compareLabel}>Today's rate</Text>
                      <InlineAmount
                        value={formatFiat(ifBookedAt.today as number, receipt.currency)}
                        size="md"
                        style={styles.compareValue}
                      />
                      {todayDelta !== null ? (
                        <InlineAmount
                          value={formatSignedFiat(todayDelta, receipt.currency)}
                          tone={todayDelta < 0 ? "purple" : "positive"}
                          size="sm"
                        />
                      ) : null}
                    </View>
                  ) : null}
                </View>
              </View>
            ) : null}
          </View>
        </ReceiptSlip>

        {error ? (
          <ErrorBanner
            error={error}
            onRetry={error.retryable ? onSign : undefined}
            retryLabel="Retry signature"
            style={styles.errorBanner}
          />
        ) : null}
      </ScrollView>

      <View
        style={[
          styles.footer,
          { paddingBottom: Math.max(insets.bottom, theme.space.md) },
        ]}
      >
        <Text style={styles.footerNote}>{signingHelper}</Text>
        <Button
          label={signButtonLabel}
          onPress={onSign}
          loading={isBusy}
          disabled={isBusy}
          haptic="light"
          icon={!isBusy ? <ShieldCheckIcon size={19} color={theme.colors.textOnAccent} /> : undefined}
          accessibilityLabel={signButtonLabel}
        />
      </View>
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
  },
  slip: {
    width: "100%",
  },
  topSection: {
    gap: theme.space.sm,
  },
  merchantRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
  merchant: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textSecondary,
  },
  dateText: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.caption.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textMuted,
    fontVariant: ["tabular-nums"],
    flexShrink: 0,
  },
  heroAmount: {
    marginTop: theme.space.xxs,
  },
  rateBlock: {
    gap: theme.space.xs,
    marginTop: theme.space.xxs,
  },
  rateEquation: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.monoBody.fontSize,
    lineHeight: theme.type.monoBody.lineHeight,
    color: theme.colors.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  rateUsd: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textMuted,
  },
  granularityBadge: {
    marginTop: 2,
  },
  attribution: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.micro.fontSize,
    lineHeight: theme.type.micro.lineHeight,
    color: theme.colors.textMuted,
  },
  evidenceSection: {
    gap: theme.space.sm,
  },
  kvRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
    minHeight: 28,
  },
  kvLabel: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textMuted,
    flexShrink: 0,
  },
  explorerChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: theme.space.xs + 2,
    paddingVertical: theme.space.xxs + 1,
    borderRadius: theme.radius.xs,
    backgroundColor: theme.colors.surfaceInset,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  explorerAddr: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textSecondary,
    fontVariant: ["tabular-nums"],
  },
  explorerWord: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.accentPurpleText,
  },
  receiptTotalCol: {
    alignItems: "flex-end",
    flexShrink: 1,
  },
  gapText: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.micro.fontSize,
    lineHeight: theme.type.micro.lineHeight,
    fontVariant: ["tabular-nums"],
    marginTop: 2,
  },
  gapTight: {
    color: theme.colors.accentGreen,
  },
  gapWide: {
    color: theme.colors.warning,
  },
  compareBlock: {
    marginTop: theme.space.xs,
    paddingTop: theme.space.md,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    gap: theme.space.xs + 2,
  },
  compareTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.caption.fontSize,
    lineHeight: theme.type.caption.lineHeight,
    color: theme.colors.textSecondary,
  },
  compareGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.space.xs + 2,
  },
  compareCell: {
    flexGrow: 1,
    flexBasis: 136,
    minWidth: 136,
    backgroundColor: theme.colors.surfaceInset,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.sm,
    padding: theme.space.sm,
    gap: 3,
  },
  compareLabel: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.micro.fontSize,
    lineHeight: theme.type.micro.lineHeight,
    color: theme.colors.textMuted,
  },
  compareValue: {
    marginTop: 2,
  },
  errorBanner: {
    marginTop: theme.space.md,
  },
  footer: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.sm,
    backgroundColor: theme.colors.bg,
    borderTopWidth: 1,
    borderTopColor: theme.colors.borderSubtle,
    gap: theme.space.xs + 2,
  },
  footerNote: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.micro.fontSize,
    lineHeight: theme.type.micro.lineHeight,
    color: theme.colors.textMuted,
    textAlign: "center",
  },
});
