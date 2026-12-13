/**
 * Wallet status header pill: disconnected / connecting / connected ("7xKX…gAsU").
 * When connected, a small chevron shows that the pill opens something (Settings on Home); it never disconnects.
 */

import React from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import type { WalletState } from "../contract";
import { theme } from "../theme";
import { shortenMiddle } from "../utils/format";
import { ChevronRightIcon, WalletIcon } from "./Icons";
import { PressableScale } from "./PressableScale";

export interface WalletPillProps {
  wallet: WalletState;
  onPress: () => void;
  /** What a tap does, read out by screen readers, e.g. "Opens settings". */
  accessibilityHint?: string;
}

export function WalletPill({ wallet, onPress, accessibilityHint }: WalletPillProps) {
  const isConnected = wallet.status === "connected";
  const isConnecting = wallet.status === "connecting";

  const displayLabel = isConnected
    ? wallet.label ?? (wallet.address ? shortenMiddle(wallet.address, 4, 4) : "Connected")
    : isConnecting
      ? "Connecting…"
      : "Connect wallet";

  return (
    <PressableScale
      onPress={onPress}
      disabled={isConnecting}
      accessibilityRole="button"
      accessibilityLabel={
        isConnected
          ? `Wallet connected ${displayLabel}`
          : isConnecting
            ? "Connecting wallet"
            : "Connect Solana wallet"
      }
      accessibilityHint={accessibilityHint}
      contentStyle={[
        styles.pill,
        isConnected && styles.pillConnected,
        !isConnected && !isConnecting && styles.pillDisconnected,
      ]}
    >
      {isConnecting ? (
        <ActivityIndicator size="small" color={theme.colors.accentPurpleText} style={styles.indicator} />
      ) : isConnected ? (
        <View style={styles.greenDot} />
      ) : (
        <WalletIcon size={15} color={theme.colors.textSecondary} />
      )}
      <Text
        style={[
          styles.label,
          isConnected ? styles.labelMono : styles.labelSans,
        ]}
        numberOfLines={1}
      >
        {displayLabel}
      </Text>
      {isConnected ? (
        <View style={styles.chevron}>
          <ChevronRightIcon size={13} color={theme.colors.textMuted} />
        </View>
      ) : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  pill: {
    minHeight: 38,
    paddingHorizontal: theme.space.sm,
    paddingVertical: theme.space.xs,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    flexShrink: 0,
  },
  pillConnected: {
    borderColor: theme.colors.borderStrong,
  },
  pillDisconnected: {
    borderColor: theme.colors.accentPurpleBorder,
    backgroundColor: theme.colors.accentPurpleDim,
  },
  greenDot: {
    width: 7,
    height: 7,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.accentGreen,
  },
  indicator: {
    width: 14,
    height: 14,
  },
  label: {
    fontSize: theme.type.caption.fontSize,
    lineHeight: theme.type.caption.lineHeight,
    color: theme.colors.textPrimary,
  },
  labelMono: {
    fontFamily: theme.fonts.monoMedium,
    fontVariant: ["tabular-nums"],
  },
  labelSans: {
    fontFamily: theme.fonts.sansSemiBold,
  },
  chevron: {
    marginLeft: -3,
  },
});
