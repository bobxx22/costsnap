/**
 * Tabular Geist Mono currency renderer.
 * Never truncates numbers; currency always stays beside the figure.
 */

import React from "react";
import { StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { theme } from "../theme";
import { fiatDecimals, formatFiatNumber } from "../utils/format";

export interface HeroAmountProps {
  amount: number;
  currency: string;
  style?: StyleProp<ViewStyle>;
}

/** Arm's-length hero figure for Result and Proof screens. Scales cleanly for 7-digit values. */
export function HeroAmount({ amount, currency, style }: HeroAmountProps) {
  const numStr = formatFiatNumber(amount, fiatDecimals(currency));
  const code = currency.trim().toUpperCase() || "USD";

  return (
    <View
      style={[styles.heroRow, style]}
      accessible
      accessibilityLabel={`${numStr} ${code}`}
    >
      <Text
        style={styles.heroText}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.56}
      >
        {numStr}
        <Text style={styles.heroCurrency}> {code}</Text>
      </Text>
    </View>
  );
}

export interface InlineAmountProps {
  value: string;
  tone?: "primary" | "secondary" | "positive" | "purple" | "warning" | "error";
  size?: "md" | "sm" | "lg";
  /** Allow graceful font downscaling for 7-digit worst-case figures without truncating digits. */
  fit?: boolean;
  style?: StyleProp<TextStyle>;
}

export function InlineAmount({
  value,
  tone = "primary",
  size = "md",
  fit = true,
  style,
}: InlineAmountProps) {
  const color =
    tone === "positive"
      ? theme.colors.accentGreen
      : tone === "purple"
        ? theme.colors.accentPurpleText
        : tone === "warning"
          ? theme.colors.warning
          : tone === "error"
            ? theme.colors.error
            : tone === "secondary"
              ? theme.colors.textSecondary
              : theme.colors.textPrimary;

  const sizeStyle =
    size === "lg" ? styles.lg : size === "sm" ? styles.sm : styles.md;

  return (
    <Text
      style={[styles.monoBase, sizeStyle, { color }, style]}
      numberOfLines={1}
      adjustsFontSizeToFit={fit}
      minimumFontScale={0.72}
    >
      {value}
    </Text>
  );
}

const styles = StyleSheet.create({
  heroRow: {
    width: "100%",
    flexDirection: "row",
    alignItems: "baseline",
  },
  heroText: {
    fontFamily: theme.fonts.monoBold,
    fontSize: theme.type.heroNumber.fontSize,
    lineHeight: theme.type.heroNumber.lineHeight,
    letterSpacing: theme.type.heroNumber.letterSpacing,
    color: theme.colors.textPrimary,
    fontVariant: ["tabular-nums"],
    flexShrink: 1,
  },
  heroCurrency: {
    fontFamily: theme.fonts.monoSemiBold,
    fontSize: 20,
    letterSpacing: -0.2,
    color: theme.colors.textSecondary,
  },
  monoBase: {
    fontFamily: theme.fonts.monoSemiBold,
    fontVariant: ["tabular-nums"],
    flexShrink: 0,
  },
  lg: {
    fontSize: theme.type.monoLarge.fontSize,
    lineHeight: theme.type.monoLarge.lineHeight,
    letterSpacing: theme.type.monoLarge.letterSpacing,
  },
  md: {
    fontSize: theme.type.monoBody.fontSize,
    lineHeight: theme.type.monoBody.lineHeight,
    letterSpacing: theme.type.monoBody.letterSpacing,
  },
  sm: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.monoSmall.fontSize,
    lineHeight: theme.type.monoSmall.lineHeight,
  },
});
