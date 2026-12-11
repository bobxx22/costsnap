/**
 * Explicit SAMPLE indicator for demo receipts so sample data is never mistaken for real spend.
 */

import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { theme } from "../theme";

export function SampleBadge({ label = "SAMPLE" }: { label?: string }) {
  return (
    <View style={styles.badge} accessibilityLabel="Sample receipt">
      <Text style={styles.text}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    paddingHorizontal: theme.space.xs,
    paddingVertical: 3,
    borderRadius: theme.radius.xs,
    backgroundColor: theme.colors.accentPurpleDim,
    borderWidth: 1,
    borderColor: theme.colors.accentPurpleBorder,
    flexShrink: 0,
  },
  text: {
    fontFamily: theme.fonts.monoSemiBold,
    fontSize: theme.type.micro.fontSize,
    lineHeight: theme.type.micro.lineHeight,
    color: theme.colors.accentPurpleText,
    letterSpacing: 0.4,
  },
});
