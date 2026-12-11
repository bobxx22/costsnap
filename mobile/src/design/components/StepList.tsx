/**
 * Progress step list for ReadingScreen.
 * Status is always encoded with icon + text + color (never color alone).
 */

import React, { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { theme } from "../theme";
import { AlertIcon, CheckIcon } from "./Icons";

export interface StepItem {
  label: string;
  state: "waiting" | "active" | "done" | "failed";
}

function ActivePulseDot() {
  const reduced = useReducedMotion();
  const opacity = useSharedValue(1);

  useEffect(() => {
    if (reduced) {
      opacity.set(1);
      return;
    }
    opacity.set(
      withRepeat(
        withSequence(
          withTiming(0.35, { duration: 520, easing: Easing.inOut(Easing.ease) }),
          withTiming(1, { duration: 520, easing: Easing.inOut(Easing.ease) })
        ),
        -1,
        false
      )
    );
    return () => {
      cancelAnimation(opacity);
    };
  }, [reduced, opacity]);

  const pulseStyle = useAnimatedStyle(() => ({
    opacity: opacity.get(),
  }));

  return (
    <View style={styles.activeRing}>
      <Animated.View style={[styles.activeDot, pulseStyle]} />
    </View>
  );
}

const STATUS_WORD: Record<StepItem["state"], string> = {
  waiting: "Pending",
  active: "Running",
  done: "Done",
  failed: "Failed",
};

export function StepList({ steps }: { steps: StepItem[] }) {
  return (
    <View style={styles.list}>
      {steps.map((step, index) => {
        const isLast = index === steps.length - 1;
        return (
          <View
            key={`${index}-${step.label}`}
            style={[styles.row, !isLast && styles.rowBorder]}
            accessibilityLabel={`${step.label}: ${STATUS_WORD[step.state]}`}
          >
            <View style={styles.iconCol}>
              {step.state === "done" ? (
                <View style={styles.doneCircle}>
                  <CheckIcon size={13} color={theme.colors.textOnAccent} />
                </View>
              ) : step.state === "active" ? (
                <ActivePulseDot />
              ) : step.state === "failed" ? (
                <AlertIcon size={20} color={theme.colors.error} />
              ) : (
                <View style={styles.waitingCircle} />
              )}
            </View>

            <Text
              style={[
                styles.label,
                step.state === "done" && styles.labelDone,
                step.state === "active" && styles.labelActive,
                step.state === "failed" && styles.labelFailed,
              ]}
            >
              {step.label}
            </Text>

            <Text
              style={[
                styles.statusText,
                step.state === "done" && styles.statusDone,
                step.state === "active" && styles.statusActive,
                step.state === "failed" && styles.statusFailed,
              ]}
            >
              {STATUS_WORD[step.state]}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    width: "100%",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: theme.space.sm + 2,
    gap: theme.space.sm,
  },
  rowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.borderSubtle,
  },
  iconCol: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  doneCircle: {
    width: 20,
    height: 20,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.accentGreen,
    alignItems: "center",
    justifyContent: "center",
  },
  activeRing: {
    width: 20,
    height: 20,
    borderRadius: theme.radius.pill,
    borderWidth: 1.5,
    borderColor: theme.colors.accentPurple,
    backgroundColor: theme.colors.accentPurpleDim,
    alignItems: "center",
    justifyContent: "center",
  },
  activeDot: {
    width: 8,
    height: 8,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.accentGreen,
  },
  waitingCircle: {
    width: 18,
    height: 18,
    borderRadius: theme.radius.pill,
    borderWidth: 1.5,
    borderColor: theme.colors.borderStrong,
  },
  label: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.sansRegular,
    fontSize: theme.type.body.fontSize,
    lineHeight: theme.type.body.lineHeight,
    color: theme.colors.textMuted,
  },
  labelDone: {
    color: theme.colors.textSecondary,
  },
  labelActive: {
    fontFamily: theme.fonts.sansSemiBold,
    color: theme.colors.textPrimary,
  },
  labelFailed: {
    fontFamily: theme.fonts.sansSemiBold,
    color: theme.colors.error,
  },
  statusText: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.micro.fontSize,
    lineHeight: theme.type.micro.lineHeight,
    color: theme.colors.textMuted,
    flexShrink: 0,
  },
  statusDone: {
    color: theme.colors.accentGreen,
  },
  statusActive: {
    color: theme.colors.accentPurpleText,
  },
  statusFailed: {
    color: theme.colors.error,
  },
});
