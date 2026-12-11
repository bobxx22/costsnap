/**
 * Direct, non-apologetic error surface for any UiError from contract.ts.
 * Always pairs an icon + error border + clear English copy + retry action when retryable.
 */

import React, { useEffect } from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import * as Haptics from "expo-haptics";
import type { UiError } from "../contract";
import { theme } from "../theme";
import { Button } from "./Button";
import { AlertIcon } from "./Icons";

export interface ErrorBannerProps {
  error: UiError;
  onRetry?: () => void;
  retryLabel?: string;
  triggerHaptic?: boolean;
  style?: StyleProp<ViewStyle>;
}

const ERROR_TITLES: Record<UiError["kind"], string> = {
  network: "Connection unavailable",
  unreadable_receipt: "Receipt couldn't be read",
  no_payments: "No matching payment found",
  rate_unavailable: "Historical rate unavailable",
  sign_rejected: "Signature cancelled",
  limit: "Daily limit reached",
  unknown: "Action interrupted",
};

export function ErrorBanner({
  error,
  onRetry,
  retryLabel = "Try again",
  triggerHaptic = true,
  style,
}: ErrorBannerProps) {
  useEffect(() => {
    if (triggerHaptic) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    }
  }, [error.kind, error.message, triggerHaptic]);

  return (
    <View
      style={[styles.box, style]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <View style={styles.row}>
        <View style={styles.iconWrap}>
          <AlertIcon size={18} color={theme.colors.error} />
        </View>
        <View style={styles.copy}>
          <Text style={styles.title}>{ERROR_TITLES[error.kind]}</Text>
          <Text style={styles.message}>{error.message}</Text>
        </View>
      </View>

      {error.retryable && onRetry ? (
        <Button
          label={retryLabel}
          onPress={onRetry}
          variant="danger"
          compact
          haptic="light"
          style={styles.retryBtn}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    backgroundColor: theme.colors.errorDim,
    borderWidth: 1,
    borderColor: theme.colors.errorBorder,
    borderRadius: theme.radius.md,
    padding: theme.space.md,
    gap: theme.space.sm,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.space.sm,
  },
  iconWrap: {
    marginTop: 2,
    flexShrink: 0,
  },
  copy: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  title: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textPrimary,
  },
  message: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textSecondary,
  },
  retryBtn: {
    marginTop: theme.space.xxs,
  },
});
