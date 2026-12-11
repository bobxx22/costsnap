/**
 * ReadingScreen — Intermediate processing screen between capture and review.
 * Displays the captured receipt as a dimmed backdrop beneath a Thermal Seal
 * progress slip. Handles live step updates and unreadable_receipt recovery.
 */

import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ReadingScreenProps } from "../contract";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { ReceiptSlip } from "../components/ReceiptSlip";
import { ScreenHeader } from "../components/ScreenHeader";
import { StepList } from "../components/StepList";
import { theme } from "../theme";

export function ReadingScreen({
  imageUri,
  steps,
  error,
  onRetry,
  onEnterByHand,
  onCancel,
}: ReadingScreenProps) {
  const insets = useSafeAreaInsets();
  const hasActiveStep = steps.some((step) => step.state === "active");
  const isError = error !== null;

  return (
    <View style={styles.screen}>
      {/* Dimmed receipt photo backdrop */}
      {imageUri ? (
        <Image
          source={{ uri: imageUri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          blurRadius={8}
          accessible={false}
        />
      ) : null}
      <View style={[StyleSheet.absoluteFill, styles.scrim]} pointerEvents="none" />

      <View style={[styles.foreground, { paddingTop: insets.top }]}>
        <View style={styles.headerWrap}>
          <ScreenHeader
            leftAction={{ kind: "close", label: "Cancel", onPress: onCancel }}
          />
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <ReceiptSlip
            showSecurityStripe
            activeSweep={!isError && hasActiveStep}
            animateEntrance
            style={styles.slip}
          >
            <Text style={styles.title}>
              {isError ? "Couldn't read receipt" : "Reading receipt"}
            </Text>
            <Text style={styles.subtitle}>
              {isError
                ? "Retake the photo flat in brighter light, or type the total yourself."
                : "Extracting date, time, total, currency, and venue from your shot."}
            </Text>

            <View style={styles.stepWrap}>
              <StepList steps={steps} />
            </View>
          </ReceiptSlip>

          {error ? (
            <ErrorBanner
              error={error}
              triggerHaptic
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
          {error ? (
            <View style={styles.errorActions}>
              <Button
                label="Enter by hand"
                onPress={onEnterByHand}
                variant="primary"
                haptic="light"
              />
              {error.retryable ? (
                <Button
                  label="Retake or try again"
                  onPress={onRetry}
                  variant="secondary"
                  haptic="light"
                />
              ) : null}
            </View>
          ) : (
            <Button
              label="Enter by hand instead"
              onPress={onEnterByHand}
              variant="ghost"
              compact
            />
          )}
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
  scrim: {
    backgroundColor: theme.colors.scrimStrong,
  },
  foreground: {
    flex: 1,
  },
  headerWrap: {
    paddingHorizontal: theme.space.md,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.lg,
    gap: theme.space.md,
  },
  slip: {
    width: "100%",
  },
  title: {
    fontFamily: theme.fonts.sansBold,
    fontSize: theme.type.title.fontSize,
    lineHeight: theme.type.title.lineHeight,
    letterSpacing: theme.type.title.letterSpacing,
    color: theme.colors.textPrimary,
  },
  subtitle: {
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.bodySmall.fontSize,
    lineHeight: theme.type.bodySmall.lineHeight,
    color: theme.colors.textSecondary,
    marginTop: theme.space.xxs + 2,
  },
  stepWrap: {
    marginTop: theme.space.md,
    paddingTop: theme.space.xs,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  errorBanner: {
    width: "100%",
  },
  footer: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.sm,
  },
  errorActions: {
    gap: theme.space.xs + 2,
  },
});
