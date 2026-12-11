/**
 * CaptureScreen — Full-bleed camera framing overlay around `cameraSlot`.
 * Never instantiates camera hardware; renders receipt alignment reticle,
 * flash toggle, file picker (photo or PDF), and tactile shutter control.
 */

import React from "react";
import { StyleSheet, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { CaptureScreenProps } from "../contract";
import { CloseIcon, FileUploadIcon, FlashIcon } from "../components/Icons";
import { PressableScale } from "../components/PressableScale";
import { theme } from "../theme";

export function CaptureScreen({
  cameraSlot,
  flash,
  onToggleFlash,
  onShoot,
  onPickFile,
  onClose,
}: CaptureScreenProps) {
  const insets = useSafeAreaInsets();
  const flashOn = flash === "on";

  const handleShoot = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    onShoot();
  };

  const handleToggleFlash = () => {
    void Haptics.selectionAsync().catch(() => {});
    onToggleFlash();
  };

  return (
    <View style={styles.screen}>
      {/* Live camera surface supplied by app */}
      <View style={StyleSheet.absoluteFill}>{cameraSlot}</View>

      {/* Overlay chrome */}
      <View
        style={[
          styles.overlay,
          {
            paddingTop: insets.top + theme.space.xs,
            paddingBottom: Math.max(insets.bottom, theme.space.lg),
          },
        ]}
        pointerEvents="box-none"
      >
        {/* Top Controls: Close + Flash */}
        <View style={styles.topRow}>
          <PressableScale
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close camera"
            contentStyle={styles.circleBtn}
          >
            <CloseIcon size={20} color={theme.colors.textPrimary} />
          </PressableScale>

          <View style={styles.modePill}>
            <View style={styles.modeDot} />
            <Text style={styles.modeText}>Receipt frame</Text>
          </View>

          <PressableScale
            onPress={handleToggleFlash}
            accessibilityRole="button"
            accessibilityLabel={flashOn ? "Turn flash off" : "Turn flash on"}
            accessibilityState={{ selected: flashOn }}
            contentStyle={[styles.circleBtn, flashOn && styles.flashOnBtn]}
          >
            <FlashIcon
              size={20}
              active={flashOn}
              color={flashOn ? theme.colors.textOnAccent : theme.colors.textPrimary}
            />
          </PressableScale>
        </View>

        {/* Receipt Alignment Reticle */}
        <View style={styles.reticleStage} pointerEvents="none">
          <View style={styles.reticleBox}>
            <View style={[styles.corner, styles.cornerTL]} />
            <View style={[styles.corner, styles.cornerTR]} />
            <View style={[styles.corner, styles.cornerBL]} />
            <View style={[styles.corner, styles.cornerBR]} />

            {/* Subtle horizontal total-area alignment tick */}
            <View style={styles.centerCross} />
          </View>

          <View style={styles.hintPill}>
            <Text style={styles.hintText}>
              Keep total, date, and currency inside the frame
            </Text>
          </View>
        </View>

        {/* Bottom Deck: Pick Photo/PDF + Shutter + Spacer */}
        <View style={styles.bottomDeck}>
          <View style={styles.sideSlot}>
            <PressableScale
              onPress={onPickFile}
              accessibilityRole="button"
              accessibilityLabel="Pick receipt photo or PDF from device"
              contentStyle={styles.pickBtn}
            >
              <FileUploadIcon size={20} color={theme.colors.textPrimary} />
              <Text style={styles.pickLabel}>Photo / PDF</Text>
            </PressableScale>
          </View>

          <PressableScale
            onPress={handleShoot}
            scaleTo={0.94}
            accessibilityRole="button"
            accessibilityLabel="Capture receipt photo"
            contentStyle={styles.shutterOuter}
          >
            <View style={styles.shutterInner} />
          </PressableScale>

          <View style={styles.sideSlot} />
        </View>
      </View>
    </View>
  );
}

const CORNER_SIZE = 26;
const CORNER_WIDTH = 3;

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: theme.colors.cameraBackdrop,
  },
  overlay: {
    flex: 1,
    justifyContent: "space-between",
    paddingHorizontal: theme.space.md,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
  circleBtn: {
    width: theme.sizes.touchMin,
    height: theme.sizes.touchMin,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.scrim,
    borderWidth: 1,
    borderColor: theme.colors.borderStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  flashOnBtn: {
    backgroundColor: theme.colors.accentGreen,
    borderColor: theme.colors.accentGreen,
  },
  modePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: theme.space.sm,
    paddingVertical: 7,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.scrim,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  modeDot: {
    width: 6,
    height: 6,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.accentGreen,
  },
  modeText: {
    fontFamily: theme.fonts.monoMedium,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textPrimary,
  },
  reticleStage: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: theme.space.lg,
    gap: theme.space.md,
  },
  reticleBox: {
    width: "86%",
    maxWidth: 330,
    flex: 1,
    maxHeight: 430,
    minHeight: 220,
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.14)",
    backgroundColor: "rgba(0, 0, 0, 0.08)",
  },
  corner: {
    position: "absolute",
    width: CORNER_SIZE,
    height: CORNER_SIZE,
  },
  cornerTL: {
    top: -1,
    left: -1,
    borderTopWidth: CORNER_WIDTH,
    borderLeftWidth: CORNER_WIDTH,
    borderColor: theme.colors.accentPurple,
    borderTopLeftRadius: theme.radius.md,
  },
  cornerTR: {
    top: -1,
    right: -1,
    borderTopWidth: CORNER_WIDTH,
    borderRightWidth: CORNER_WIDTH,
    borderColor: theme.colors.accentPurple,
    borderTopRightRadius: theme.radius.md,
  },
  cornerBL: {
    bottom: -1,
    left: -1,
    borderBottomWidth: CORNER_WIDTH,
    borderLeftWidth: CORNER_WIDTH,
    borderColor: theme.colors.accentGreen,
    borderBottomLeftRadius: theme.radius.md,
  },
  cornerBR: {
    bottom: -1,
    right: -1,
    borderBottomWidth: CORNER_WIDTH,
    borderRightWidth: CORNER_WIDTH,
    borderColor: theme.colors.accentGreen,
    borderBottomRightRadius: theme.radius.md,
  },
  centerCross: {
    width: 18,
    height: 1,
    backgroundColor: "rgba(255, 255, 255, 0.35)",
  },
  hintPill: {
    paddingHorizontal: theme.space.sm + 2,
    paddingVertical: theme.space.xs,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.scrim,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  hintText: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textPrimary,
    textAlign: "center",
  },
  bottomDeck: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: theme.space.sm,
  },
  sideSlot: {
    flex: 1,
    alignItems: "flex-start",
  },
  pickBtn: {
    minHeight: theme.sizes.touchMin,
    paddingHorizontal: theme.space.sm,
    paddingVertical: theme.space.xs,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.scrim,
    borderWidth: 1,
    borderColor: theme.colors.borderStrong,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  pickLabel: {
    fontFamily: theme.fonts.sansMedium,
    fontSize: theme.type.caption.fontSize,
    color: theme.colors.textPrimary,
  },
  shutterOuter: {
    width: theme.sizes.shutterOuter,
    height: theme.sizes.shutterOuter,
    borderRadius: theme.radius.pill,
    borderWidth: 3,
    borderColor: theme.colors.textPrimary,
    backgroundColor: theme.colors.scrim,
    alignItems: "center",
    justifyContent: "center",
  },
  shutterInner: {
    width: theme.sizes.shutterInner,
    height: theme.sizes.shutterInner,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.accentGreen,
  },
});
