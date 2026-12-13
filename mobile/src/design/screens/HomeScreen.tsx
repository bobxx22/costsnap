/**
 * HomeScreen — First screen of CostSnap (Thermal Seal).
 * One main action inside the hero receipt slip, prominent judge path
 * ("Try with a sample receipt"), wallet status chip, and recent proofs list.
 * The connected wallet chip opens Settings (it never disconnects); "All proofs" opens the history.
 */

import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { HomeScreenProps, Proof } from "../contract";
import { InlineAmount } from "../components/AmountText";
import { Button } from "../components/Button";
import {
  ChevronRightIcon,
  CostSnapMark,
  ReceiptIcon,
  ScanReticleIcon,
  WalletIcon,
} from "../components/Icons";
import { PressableScale } from "../components/PressableScale";
import { ReceiptSlip } from "../components/ReceiptSlip";
import { SampleBadge } from "../components/SampleBadge";
import { WalletPill } from "../components/WalletPill";
import { theme } from "../theme";
import {
  displayMerchant,
  formatFiat,
  formatReadableDate,
  formatTokenAmount,
  granularityShort,
  isSampleReceipt,
} from "../utils/format";

function RecentProofRow({ proof, onPress }: { proof: Proof; onPress: () => void }) {
  const { valuation } = proof;
  const isSample = isSampleReceipt(valuation.receipt);

  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Open proof for ${displayMerchant(valuation.receipt.merchant)}, ${formatFiat(valuation.valueInReceiptCurrency, valuation.receipt.currency)}`}
      contentStyle={styles.proofRow}
    >
      <View style={styles.proofLeft}>
        <View style={styles.proofTitleLine}>
          <Text style={styles.proofMerchant} numberOfLines={2}>
            {displayMerchant(valuation.receipt.merchant)}
          </Text>
          {isSample ? <SampleBadge /> : null}
        </View>
        <Text style={styles.proofMeta} numberOfLines={1}>
          {formatReadableDate(valuation.receipt.date)} ·{" "}
          {formatTokenAmount(valuation.payment.amount, valuation.payment.token.symbol)} ·{" "}
          {proof.network}
        </Text>
      </View>

      <View style={styles.proofRight}>
        <InlineAmount
          value={formatFiat(valuation.valueInReceiptCurrency, valuation.receipt.currency)}
          size="md"
        />
        <Text style={styles.proofGranularity}>
          {granularityShort(valuation.rate.granularity)} locked
        </Text>
      </View>

      <View style={styles.proofChevron}>
        <ChevronRightIcon size={16} color={theme.colors.textMuted} />
      </View>
    </PressableScale>
  );
}

export function HomeScreen({
  wallet,
  recentProofs,
  onConnect,
  onOpenSettings,
  onOpenHistory,
  onScan,
  onTrySample,
  onOpenProof,
}: HomeScreenProps) {
  const insets = useSafeAreaInsets();
  const isConnected = wallet.status === "connected";
  const isConnecting = wallet.status === "connecting";

  const proofCountText =
    recentProofs.length === 1 ? "1 signed" : `${recentProofs.length} signed`;

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      {/* Top Brand + Wallet Bar */}
      <View style={styles.topBar}>
        <View style={styles.brandRow}>
          <CostSnapMark size={24} />
          <Text style={styles.brandName}>CostSnap</Text>
        </View>
        <WalletPill
          wallet={wallet}
          onPress={isConnected ? onOpenSettings : onConnect}
          accessibilityHint={isConnected ? "Opens settings" : undefined}
        />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Math.max(insets.bottom, theme.space.lg) + theme.space.md },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Hero Thermal Seal Slip */}
        <ReceiptSlip showSecurityStripe activeSweep={isConnecting} style={styles.heroSlip}>
          <Text style={styles.headline}>
            Snap the receipt.{"\n"}Lock the rate.
          </Text>
          <Text style={styles.subheadline}>
            Tie any paper receipt to the exact Solana payment at the market rate nearest it, then sign a proof.
          </Text>

          <View style={styles.ctaGroup}>
            {isConnected ? (
              <Button
                label="Scan receipt"
                onPress={onScan}
                haptic="light"
                icon={<ScanReticleIcon size={19} color={theme.colors.textOnAccent} />}
              />
            ) : (
              <Button
                label={isConnecting ? "Connecting wallet…" : "Connect wallet"}
                onPress={onConnect}
                loading={isConnecting}
                disabled={isConnecting}
                haptic="light"
                icon={!isConnecting ? <WalletIcon size={19} color={theme.colors.textOnAccent} /> : undefined}
              />
            )}

            <PressableScale
              onPress={onTrySample}
              accessibilityRole="button"
              accessibilityLabel="Try with a sample receipt, works with an empty wallet"
              contentStyle={styles.sampleCard}
            >
              <View style={styles.sampleTextCol}>
                <Text style={styles.sampleTitle}>Try with a sample receipt</Text>
                <Text style={styles.sampleSub}>
                  {isConnected
                    ? "Walk through the full flow with sample data"
                    : "Works with an empty wallet"}
                </Text>
              </View>
              <SampleBadge />
            </PressableScale>
          </View>
        </ReceiptSlip>

        {/* Recent Proofs Section */}
        <View style={styles.recentSection}>
          <View style={styles.recentHeader}>
            <View style={styles.recentTitleGroup}>
              <Text style={styles.recentTitle}>Recent proofs</Text>
              {recentProofs.length > 0 ? (
                <Text style={styles.recentCount}>{proofCountText}</Text>
              ) : null}
            </View>
            <PressableScale
              onPress={onOpenHistory}
              accessibilityRole="button"
              accessibilityLabel="All proofs"
              accessibilityHint="Opens the proof history"
              contentStyle={styles.allProofsLink}
            >
              <Text style={styles.allProofsText}>All proofs</Text>
              <ChevronRightIcon size={14} color={theme.colors.accentPurpleText} />
            </PressableScale>
          </View>

          {recentProofs.length === 0 ? (
            <View style={styles.emptyCard}>
              <View style={styles.emptyIcon}>
                <ReceiptIcon size={20} color={theme.colors.textMuted} />
              </View>
              <View style={styles.emptyCopy}>
                <Text style={styles.emptyTitle}>No proofs signed yet</Text>
                <Text style={styles.emptySub}>
                  {isConnected
                    ? "Scan your first receipt or try the sample receipt above."
                    : "Connect a wallet to scan, or start with the sample receipt above."}
                </Text>
              </View>
            </View>
          ) : (
            <View style={styles.proofList}>
              {recentProofs.map((item) => (
                <RecentProofRow
                  key={item.id}
                  proof={item}
                  onPress={() => onOpenProof(item.id)}
                />
              ))}
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: theme.colors.bg,
  },
  topBar: {
    minHeight: theme.sizes.headerHeight,
    paddingHorizontal: theme.space.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.xs + 2,
    flexShrink: 0,
  },
  brandName: {
    fontFamily: theme.fonts.sansBold,
    fontSize: 18,
    letterSpacing: -0.4,
    color: theme.colors.textPrimary,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.xs,
    gap: theme.space.xl,
  },
  heroSlip: {
    width: "100%",
  },
  headline: {
    fontFamily: theme.fonts.sansBold,
    fontSize: theme.type.display.fontSize,
    lineHeight: theme.type.display.lineHeight,
    letterSpacing: theme.type.display.letterSpacing,
    color: theme.colors.textPrimary,
  },
  subheadline: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: 20,
    color: theme.colors.textSecondary,
    marginTop: theme.space.xs + 2,
  },
  ctaGroup: {
    marginTop: theme.space.lg,
    gap: theme.space.sm,
  },
  sampleCard: {
    minHeight: theme.sizes.buttonHeight,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceInset,
    borderWidth: 1,
    borderColor: theme.colors.borderStrong,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
  sampleTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  sampleTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: 19,
    color: theme.colors.textPrimary,
  },
  sampleSub: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 16,
    color: theme.colors.textMuted,
  },
  recentSection: {
    gap: theme.space.sm,
  },
  recentHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
    paddingLeft: 2,
    marginVertical: -theme.space.xs,
  },
  recentTitleGroup: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "baseline",
    flexWrap: "wrap",
    columnGap: theme.space.xs,
  },
  allProofsLink: {
    minHeight: theme.sizes.touchMin,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingLeft: theme.space.sm,
  },
  allProofsText: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.bodySmall.fontSize,
    color: theme.colors.accentPurpleText,
  },
  recentTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    color: theme.colors.textSecondary,
  },
  recentCount: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textMuted,
    fontVariant: ["tabular-nums"],
  },
  emptyCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.space.sm,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    padding: theme.space.md,
  },
  emptyIcon: {
    width: 38,
    height: 38,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.colors.surfaceElevated,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  emptyCopy: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  emptyTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    color: theme.colors.textPrimary,
  },
  emptySub: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.caption.fontSize,
    lineHeight: 18,
    color: theme.colors.textSecondary,
  },
  proofList: {
    gap: theme.space.xs + 2,
  },
  proofRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm + 2,
    gap: theme.space.sm,
  },
  proofLeft: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  proofTitleLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.xs,
    flexWrap: "wrap",
  },
  proofMerchant: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: 19,
    color: theme.colors.textPrimary,
    flexShrink: 1,
  },
  proofMeta: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.micro.fontSize,
    lineHeight: theme.type.micro.lineHeight,
    color: theme.colors.textMuted,
    fontVariant: ["tabular-nums"],
  },
  proofRight: {
    alignItems: "flex-end",
    flexShrink: 0,
    gap: 2,
  },
  proofGranularity: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.micro.fontSize,
    color: theme.colors.accentGreen,
  },
  proofChevron: {
    flexShrink: 0,
  },
});
