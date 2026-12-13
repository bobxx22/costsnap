/**
 * Primary, secondary, ghost, and danger action buttons.
 * Enforces >= 48dp Android touch height, crisp contrast, and tactile scale feedback.
 * `dangerGhost` is the quiet destructive action (red label, no fill): placed at the end of its section, never as
 * the first or a large target, and always confirmed by the app.
 */

import React, { type ReactNode } from "react";
import { ActivityIndicator, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import * as Haptics from "expo-haptics";
import { theme } from "../theme";
import { PressableScale } from "./PressableScale";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "dangerGhost";

export interface ButtonProps {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  icon?: ReactNode;
  trailing?: ReactNode;
  loading?: boolean;
  disabled?: boolean;
  compact?: boolean;
  haptic?: "none" | "light" | "selection";
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

export function Button({
  label,
  onPress,
  variant = "primary",
  icon,
  trailing,
  loading = false,
  disabled = false,
  compact = false,
  haptic = "none",
  accessibilityLabel,
  style,
}: ButtonProps) {
  const isDisabled = disabled || loading;

  const handlePress = () => {
    if (isDisabled) return;
    if (haptic === "light") {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    } else if (haptic === "selection") {
      void Haptics.selectionAsync().catch(() => {});
    }
    onPress();
  };

  const containerStyle = [
    styles.base,
    compact ? styles.compact : styles.regular,
    variant === "primary" && styles.primary,
    variant === "secondary" && styles.secondary,
    variant === "ghost" && styles.ghost,
    variant === "danger" && styles.danger,
    variant === "dangerGhost" && styles.ghost,
    isDisabled && styles.disabled,
  ];

  const textStyle = [
    styles.label,
    variant === "primary" && styles.labelPrimary,
    variant === "secondary" && styles.labelSecondary,
    variant === "ghost" && styles.labelGhost,
    (variant === "danger" || variant === "dangerGhost") && styles.labelDanger,
  ];

  const spinnerColor = variant === "primary" ? theme.colors.textOnAccent : theme.colors.textPrimary;

  return (
    <PressableScale
      onPress={handlePress}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      style={style}
      contentStyle={containerStyle}
    >
      {loading ? (
        <ActivityIndicator size="small" color={spinnerColor} style={styles.spinner} />
      ) : icon ? (
        <View style={styles.iconSlot}>{icon}</View>
      ) : null}
      <Text style={textStyle} numberOfLines={2}>
        {label}
      </Text>
      {trailing ? <View style={styles.trailingSlot}>{trailing}</View> : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.space.lg,
    gap: theme.space.xs,
  },
  regular: {
    minHeight: theme.sizes.buttonHeight,
    paddingVertical: theme.space.sm,
  },
  compact: {
    minHeight: theme.sizes.buttonCompactHeight,
    paddingVertical: theme.space.xs,
    paddingHorizontal: theme.space.md,
  },
  primary: {
    backgroundColor: theme.colors.accentGreen,
  },
  secondary: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.borderStrong,
  },
  ghost: {
    backgroundColor: "transparent",
  },
  danger: {
    backgroundColor: theme.colors.errorDim,
    borderWidth: 1,
    borderColor: theme.colors.errorBorder,
  },
  disabled: {
    opacity: 0.48,
  },
  label: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.body.fontSize,
    lineHeight: 20,
    letterSpacing: -0.1,
    textAlign: "center",
    flexShrink: 1,
  },
  labelPrimary: {
    fontFamily: theme.fonts.sansBold,
    color: theme.colors.textOnAccent,
  },
  labelSecondary: {
    color: theme.colors.textPrimary,
  },
  labelGhost: {
    color: theme.colors.textSecondary,
  },
  labelDanger: {
    color: theme.colors.error,
  },
  iconSlot: {
    flexShrink: 0,
  },
  trailingSlot: {
    flexShrink: 0,
    marginLeft: theme.space.xxs,
  },
  spinner: {
    marginRight: theme.space.xxs,
  },
});
