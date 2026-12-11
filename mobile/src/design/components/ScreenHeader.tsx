/**
 * Consistent Android-safe screen header with >= 48dp touch target on left action.
 */

import React, { type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { theme } from "../theme";
import { ArrowLeftIcon, CloseIcon } from "./Icons";
import { PressableScale } from "./PressableScale";

export interface ScreenHeaderProps {
  title?: string;
  leftAction?: {
    kind: "back" | "close";
    label?: string;
    onPress: () => void;
  };
  rightSlot?: ReactNode;
}

export function ScreenHeader({ title, leftAction, rightSlot }: ScreenHeaderProps) {
  return (
    <View style={styles.row}>
      <View style={styles.left}>
        {leftAction ? (
          <PressableScale
            onPress={leftAction.onPress}
            accessibilityRole="button"
            accessibilityLabel={leftAction.label ?? (leftAction.kind === "back" ? "Go back" : "Close")}
            contentStyle={styles.leftBtn}
          >
            {leftAction.kind === "back" ? (
              <ArrowLeftIcon size={19} color={theme.colors.textSecondary} />
            ) : (
              <CloseIcon size={19} color={theme.colors.textSecondary} />
            )}
            <Text style={styles.leftLabel}>
              {leftAction.label ?? (leftAction.kind === "back" ? "Back" : "Cancel")}
            </Text>
          </PressableScale>
        ) : null}
      </View>

      {title ? (
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
      ) : null}

      <View style={styles.right}>{rightSlot}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: theme.sizes.headerHeight,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
  left: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
  },
  leftBtn: {
    minHeight: theme.sizes.touchMin,
    paddingRight: theme.space.sm,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  leftLabel: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.body.fontSize,
    color: theme.colors.textSecondary,
  },
  title: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: theme.type.subtitle.fontSize,
    color: theme.colors.textPrimary,
    textAlign: "center",
  },
  right: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    flexShrink: 0,
  },
});
