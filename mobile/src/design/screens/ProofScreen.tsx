/**
 * ProofScreen — Sealed onchain expense proof (Thermal Seal).
 * Celebrates finality with a crisp proof stamp + success haptic, displays
 * locked fiat valuation, rate granularity, CoinGecko attribution, expandable
 * SHA-256 receipt hash, Solana explorer link, and Share / Copy actions, then Email / Send to Telegram delivery.
 */

import React, { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ProofScreenProps } from "../contract";
import { HeroAmount, InlineAmount } from "../components/AmountText";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { GranularityBadge } from "../components/GranularityBadge";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  MailIcon,
  SendIcon,
  ShareIcon,
  ShieldCheckIcon,
} from "../components/Icons";
import { PressableScale } from "../components/PressableScale";
import { ReceiptSlip, ReceiptTearLine } from "../components/ReceiptSlip";
import { SampleBadge } from "../components/SampleBadge";
import { ScreenHeader } from "../components/ScreenHeader";
import { theme } from "../theme";
import {
  displayMerchant,
  formatIsoDateTime,
  formatIsoTimeInZone,
  formatRatePrice,
  formatReadableDate,
  formatTokenAmount,
  isSampleReceipt,
  shortenMiddle,
} from "../utils/format";

export function ProofScreen({
  proof,
  onShare,
  onCopyLink,
  onOpenExplorer,
  onDone,
  onEmail,
  onSendTelegram,
  delivery,
  deliveryError,
}: ProofScreenProps) {
  const insets = useSafeAreaInsets();
  const [copied, setCopied] = useState(false);
  const [showFullHash, setShowFullHash] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { valuation } = proof;
  const { receipt, payment, rate, valueInReceiptCurrency } = valuation;
  const isSample = isSampleReceipt(receipt);
  const rateTimeLabel = formatIsoTimeInZone(rate.at, receipt.timeZone);

  useEffect(() => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    return () => {
      if (copyTimer.current) {
        clearTimeout(copyTimer.current);
      }
    };
  }, [proof.id]);

  const handleCopyLink = () => {
    void Haptics.selectionAsync().catch(() => {});
    onCopyLink();
    setCopied(true);
    if (copyTimer.current) {
      clearTimeout(copyTimer.current);
    }
    copyTimer.current = setTimeout(() => setCopied(false), 2000);
  };

  const handleToggleHash = () => {
    void Haptics.selectionAsync().catch(() => {});
    setShowFullHash((prev) => !prev);
  };

  const isEmailing = delivery === "emailing";
  const isSendingTelegram = delivery === "sending_telegram";
  const sentTelegram = delivery === "sent_telegram";
  const telegramLabel = isSendingTelegram ? "Sending…" : sentTelegram ? "Sent to Telegram" : "Send to Telegram";

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.headerWrap}>
        <ScreenHeader
          title="Sealed proof"
          rightSlot={
            <View style={styles.headerRight}>
              <View style={styles.networkPill}>
                <View style={styles.networkDot} />
                <Text style={styles.networkText}>{proof.network}</Text>
              </View>
              {isSample ? <SampleBadge /> : null}
            </View>
          }
        />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <ReceiptSlip showSecurityStripe animateEntrance style={styles.slip}>
          {/* Proof Stamp Banner */}
          <View style={styles.sealBanner}>
            <View style={styles.sealCircle}>
              <CheckIcon size={16} color={theme.colors.textOnAccent} />
            </View>
            <View style={styles.sealCopy}>
              <Text style={styles.sealTitle}>Proof signed on Solana</Text>
              <Text style={styles.sealSub}>
                Sealed {formatIsoDateTime(proof.createdAt, receipt.timeZone)}
              </Text>
            </View>
          </View>

          {/* Locked Value */}
          <View style={styles.valueBlock}>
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

            <Text style={styles.rateText}>
              1 {rate.token.symbol} = {formatRatePrice(rate.fiat)} {rate.currency.toUpperCase()}
            </Text>

            <GranularityBadge
              granularity={rate.granularity}
              timeLabel={rateTimeLabel}
              style={styles.granularityBadge}
            />

            <Text style={styles.attribution}>Price data by CoinGecko</Text>
          </View>

          <ReceiptTearLine />

          {/* Verification Metadata */}
          <View style={styles.metaSection}>
            <View style={styles.kvRow}>
              <Text style={styles.kvLabel}>Payment</Text>
              <InlineAmount value={formatTokenAmount(payment.amount, payment.token.symbol)} />
            </View>

            <View style={styles.kvRow}>
              <Text style={styles.kvLabel}>Proof transaction</Text>
              <PressableScale
                onPress={onOpenExplorer}
                accessibilityRole="link"
                accessibilityLabel="Open proof transaction on Solana Explorer"
                contentStyle={styles.linkChip}
              >
                <Text style={styles.linkAddr}>{shortenMiddle(proof.signature, 5, 5)}</Text>
                <Text style={styles.linkWord}>Explorer</Text>
                <ExternalLinkIcon size={13} color={theme.colors.accentPurpleText} />
              </PressableScale>
            </View>

            <PressableScale
              onPress={handleToggleHash}
              accessibilityRole="button"
              accessibilityLabel="Toggle full receipt SHA-256 hash"
              contentStyle={styles.hashRow}
            >
              <View style={styles.hashHeader}>
                <Text style={styles.kvLabel}>Receipt SHA-256</Text>
                <Text style={styles.hashToggle}>
                  {showFullHash ? "Hide" : "Expand"}
                </Text>
              </View>
              <Text style={styles.hashValue} selectable>
                {showFullHash ? proof.receiptHash : shortenMiddle(proof.receiptHash, 10, 10)}
              </Text>
            </PressableScale>

            {proof.fileStored === true ? (
              <View style={styles.fileHeld}>
                <ShieldCheckIcon size={16} color={theme.colors.accentGreen} />
                <Text style={styles.fileHeldText}>Receipt file held by CostSnap</Text>
              </View>
            ) : null}

            <View style={styles.verifyBox}>
              <Text style={styles.verifyLabel}>Public verification link</Text>
              <Text style={styles.verifyUrl} selectable numberOfLines={2}>
                {proof.verifyUrl}
              </Text>
            </View>
          </View>
        </ReceiptSlip>
      </ScrollView>

      <View
        style={[
          styles.footer,
          { paddingBottom: Math.max(insets.bottom, theme.space.md) },
        ]}
      >
        {deliveryError ? <ErrorBanner error={deliveryError} /> : null}

        <Button
          label="Share verification link"
          onPress={onShare}
          variant="primary"
          haptic="light"
          icon={<ShareIcon size={18} color={theme.colors.textOnAccent} />}
        />

        <View style={styles.secondaryRow}>
          <Button
            label={copied ? "Link copied" : "Copy link"}
            onPress={handleCopyLink}
            variant="secondary"
            compact
            icon={
              copied ? (
                <CheckIcon size={16} color={theme.colors.accentGreen} />
              ) : (
                <CopyIcon size={16} color={theme.colors.textPrimary} />
              )
            }
            style={styles.halfBtn}
          />
          <Button
            label="Done"
            onPress={onDone}
            variant="secondary"
            compact
            style={styles.halfBtn}
          />
        </View>

        <View style={styles.secondaryRow}>
          <Button
            label={isEmailing ? "Opening email…" : "Email"}
            onPress={onEmail}
            variant="secondary"
            compact
            loading={isEmailing}
            accessibilityLabel={isEmailing ? "Opening email" : "Email the proof"}
            icon={<MailIcon size={16} color={theme.colors.textPrimary} />}
            style={styles.halfBtn}
          />
          {onSendTelegram ? (
            <Button
              label={telegramLabel}
              onPress={onSendTelegram}
              variant="secondary"
              compact
              loading={isSendingTelegram}
              accessibilityLabel={
                isSendingTelegram
                  ? "Sending the proof to Telegram"
                  : sentTelegram
                    ? "Sent to Telegram. Send the proof again"
                    : "Send the proof to Telegram"
              }
              icon={
                sentTelegram ? (
                  <CheckIcon size={16} color={theme.colors.accentGreen} />
                ) : (
                  <SendIcon size={16} color={theme.colors.textPrimary} />
                )
              }
              style={styles.halfBtn}
            />
          ) : null}
        </View>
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
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.xs,
  },
  networkPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: theme.space.xs,
    paddingVertical: 3,
    borderRadius: theme.radius.xs,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  networkDot: {
    width: 6,
    height: 6,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.accentGreen,
  },
  networkText: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.micro.fontSize,
    color: theme.colors.textSecondary,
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
  sealBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    paddingBottom: theme.space.md,
    marginBottom: theme.space.md,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  sealCircle: {
    width: 32,
    height: 32,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.accentGreen,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  sealCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  sealTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.body.fontSize,
    color: theme.colors.textPrimary,
  },
  sealSub: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.micro.fontSize,
    color: theme.colors.textSecondary,
    fontVariant: ["tabular-nums"],
  },
  valueBlock: {
    gap: theme.space.xs,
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
    color: theme.colors.textMuted,
    fontVariant: ["tabular-nums"],
    flexShrink: 0,
  },
  heroAmount: {
    marginTop: 2,
  },
  rateText: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.monoBody.fontSize,
    color: theme.colors.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  granularityBadge: {
    marginTop: 2,
  },
  attribution: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.micro.fontSize,
    color: theme.colors.textMuted,
  },
  metaSection: {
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
    color: theme.colors.textMuted,
    flexShrink: 0,
  },
  linkChip: {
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
  linkAddr: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textSecondary,
    fontVariant: ["tabular-nums"],
  },
  linkWord: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.accentPurpleText,
  },
  hashRow: {
    backgroundColor: theme.colors.surfaceInset,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.sm,
    padding: theme.space.sm,
    gap: 4,
  },
  hashHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  hashToggle: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.micro.fontSize,
    color: theme.colors.accentPurpleText,
  },
  hashValue: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 17,
    color: theme.colors.textSecondary,
  },
  fileHeld: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.xs,
  },
  fileHeldText: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.caption.fontSize,
    lineHeight: theme.type.caption.lineHeight,
    color: theme.colors.textSecondary,
  },
  verifyBox: {
    backgroundColor: theme.colors.surfaceInset,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.sm,
    padding: theme.space.sm,
    gap: 3,
  },
  verifyLabel: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.micro.fontSize,
    color: theme.colors.textMuted,
  },
  verifyUrl: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 17,
    color: theme.colors.accentGreen,
  },
  footer: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.sm,
    backgroundColor: theme.colors.bg,
    borderTopWidth: 1,
    borderTopColor: theme.colors.borderSubtle,
    gap: theme.space.xs + 2,
  },
  secondaryRow: {
    flexDirection: "row",
    gap: theme.space.xs + 2,
  },
  halfBtn: {
    flex: 1,
  },
});
