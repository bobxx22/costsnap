/**
 * Honest rate precision pill. Always displayed alongside every market rate so the
 * interface never implies higher time accuracy than the underlying bucket.
 */

import React from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import type { Granularity } from "../contract";
import { theme } from "../theme";
import { granularityLabel, granularityShort } from "../utils/format";

export interface GranularityBadgeProps {
  granularity: Granularity;
  /** Optional formatted timestamp appended inside the pill, e.g. "21:15 Kyiv". */
  timeLabel?: string;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function GranularityBadge({
  granularity,
  timeLabel,
  compact = false,
  style,
}: GranularityBadgeProps) {
  const isFine = granularity === "1m" || granularity === "5m";
  const isHourly = granularity === "hourly";

  const dotColor = isFine
    ? theme.colors.accentGreen
    : isHourly
      ? theme.colors.accentPurpleText
      : theme.colors.warning;

  const textColor = isFine
    ? theme.colors.accentGreen
    : isHourly
      ? theme.colors.accentPurpleText
      : theme.colors.warning;

  const bgColor = isFine
    ? theme.colors.accentGreenDim
    : isHourly
      ? theme.colors.accentPurpleDim
      : theme.colors.warningDim;

  const borderColor = isFine
    ? theme.colors.accentGreenBorder
    : isHourly
      ? theme.colors.accentPurpleBorder
      : theme.colors.warningBorder;

  const baseText = compact ? granularityShort(granularity) : granularityLabel(granularity);
  const fullText = timeLabel ? `${baseText} · ${timeLabel}` : baseText;

  return (
    <View
      style={[styles.pill, { backgroundColor: bgColor, borderColor }, style]}
      accessibilityLabel={`Rate precision: ${fullText}`}
    >
      <View style={[styles.dot, { backgroundColor: dotColor }]} />
      <Text style={[styles.label, { color: textColor }]} numberOfLines={2}>
        {fullText}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    paddingHorizontal: theme.space.xs + 2,
    paddingVertical: theme.space.xxs + 1,
    borderRadius: theme.radius.xs,
    borderWidth: 1,
    gap: 6,
    maxWidth: "100%",
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: theme.radius.pill,
    flexShrink: 0,
  },
  label: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.micro.fontSize,
    lineHeight: theme.type.micro.lineHeight,
    fontVariant: ["tabular-nums"],
    flexShrink: 1,
  },
});
