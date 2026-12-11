/**
 * HistoryScreen — Signed proof archive (Thermal Seal).
 * Renders an inviting empty slip when no proofs exist, or a virtualized
 * FlatList for smooth scrolling across large histories.
 */

import React, { useCallback } from "react";
import { FlatList, StyleSheet, Text, View, type ListRenderItem } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { HistoryScreenProps, Proof } from "../contract";
import { InlineAmount } from "../components/AmountText";
import { Button } from "../components/Button";
import { GranularityBadge } from "../components/GranularityBadge";
import { ChevronRightIcon, ReceiptIcon, ScanReticleIcon } from "../components/Icons";
import { PressableScale } from "../components/PressableScale";
import { ReceiptSlip } from "../components/ReceiptSlip";
import { SampleBadge } from "../components/SampleBadge";
import { theme } from "../theme";
import {
  displayMerchant,
  formatFiat,
  formatReadableDate,
  formatTokenAmount,
  isSampleReceipt,
} from "../utils/format";

export function HistoryScreen({ proofs, onOpenProof, onScan }: HistoryScreenProps) {
  const insets = useSafeAreaInsets();
  const countLabel = proofs.length === 1 ? "1 proof" : `${proofs.length} proofs`;

  const renderItem: ListRenderItem<Proof> = useCallback(
    ({ item }) => {
      const { valuation } = item;
      const isSample = isSampleReceipt(valuation.receipt);

      return (
        <PressableScale
          onPress={() => onOpenProof(item.id)}
          accessibilityRole="button"
          accessibilityLabel={`Open proof for ${displayMerchant(valuation.receipt.merchant)}, ${formatFiat(valuation.valueInReceiptCurrency, valuation.receipt.currency)}`}
          contentStyle={styles.row}
        >
          <View style={styles.rowMain}>
            <View style={styles.rowTop}>
              <View style={styles.merchantCol}>
                <Text style={styles.merchant} numberOfLines={2}>
                  {displayMerchant(valuation.receipt.merchant)}
                </Text>
                {isSample ? <SampleBadge /> : null}
              </View>
              <InlineAmount
                value={formatFiat(valuation.valueInReceiptCurrency, valuation.receipt.currency)}
                size="md"
              />
            </View>

            <View style={styles.rowBottom}>
              <Text style={styles.meta} numberOfLines={1}>
                {formatReadableDate(valuation.receipt.date)} ·{" "}
                {formatTokenAmount(valuation.payment.amount, valuation.payment.token.symbol)} ·{" "}
                {item.network}
              </Text>
              <GranularityBadge granularity={valuation.rate.granularity} compact />
            </View>
          </View>

          <ChevronRightIcon size={16} color={theme.colors.textMuted} />
        </PressableScale>
      );
    },
    [onOpenProof]
  );

  const keyExtractor = useCallback((item: Proof) => item.id, []);

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Text style={styles.title}>Proof history</Text>
        <Text style={styles.count}>{countLabel}</Text>
      </View>

      {proofs.length === 0 ? (
        <View style={styles.emptyWrap}>
          <ReceiptSlip showSecurityStripe style={styles.emptySlip}>
            <View style={styles.emptyInner}>
              <View style={styles.emptyIcon}>
                <ReceiptIcon size={24} color={theme.colors.textSecondary} />
              </View>
              <Text style={styles.emptyTitle}>No proofs yet</Text>
              <Text style={styles.emptySub}>
                Snap a paper receipt, match the Solana payment, and lock that minute's rate into a shareable proof.
              </Text>
              <Button
                label="Scan receipt"
                onPress={onScan}
                haptic="light"
                icon={<ScanReticleIcon size={19} color={theme.colors.textOnAccent} />}
                style={styles.emptyBtn}
              />
            </View>
          </ReceiptSlip>
        </View>
      ) : (
        <>
          <FlatList
            data={proofs}
            renderItem={renderItem}
            keyExtractor={keyExtractor}
            contentContainerStyle={styles.listContent}
            ItemSeparatorComponent={() => <View style={styles.separator} />}
            showsVerticalScrollIndicator={false}
          />

          <View
            style={[
              styles.footer,
              { paddingBottom: Math.max(insets.bottom, theme.space.md) },
            ]}
          >
            <Button
              label="Scan receipt"
              onPress={onScan}
              haptic="light"
              icon={<ScanReticleIcon size={19} color={theme.colors.textOnAccent} />}
            />
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: theme.colors.bg,
  },
  header: {
    minHeight: theme.sizes.headerHeight,
    paddingHorizontal: theme.space.md,
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
  title: {
    fontFamily: theme.fonts.sansBold,
    fontSize: 22,
    letterSpacing: -0.5,
    color: theme.colors.textPrimary,
  },
  count: {
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textMuted,
    fontVariant: ["tabular-nums"],
  },
  emptyWrap: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: theme.space.md,
    paddingBottom: theme.space.xxl,
  },
  emptySlip: {
    width: "100%",
  },
  emptyInner: {
    alignItems: "center",
    paddingVertical: theme.space.sm,
    gap: theme.space.sm,
  },
  emptyIcon: {
    width: 48,
    height: 48,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceElevated,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: {
    fontFamily: theme.fonts.sansBold,
    fontSize: theme.type.title.fontSize,
    color: theme.colors.textPrimary,
    textAlign: "center",
  },
  emptySub: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: 20,
    color: theme.colors.textSecondary,
    textAlign: "center",
  },
  emptyBtn: {
    width: "100%",
    marginTop: theme.space.sm,
  },
  listContent: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.xs,
    paddingBottom: theme.space.xl,
  },
  separator: {
    height: theme.space.xs + 2,
  },
  row: {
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
  rowMain: {
    flex: 1,
    minWidth: 0,
    gap: theme.space.xs,
  },
  rowTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
  merchantCol: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.space.xs,
  },
  merchant: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: 19,
    color: theme.colors.textPrimary,
    flexShrink: 1,
  },
  rowBottom: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.xs,
  },
  meta: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.monoRegular,
    fontSize: theme.type.micro.fontSize,
    color: theme.colors.textMuted,
    fontVariant: ["tabular-nums"],
  },
  footer: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.sm,
    backgroundColor: theme.colors.bg,
    borderTopWidth: 1,
    borderTopColor: theme.colors.borderSubtle,
  },
});
