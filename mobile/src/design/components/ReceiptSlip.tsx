/**
 * Thermal Seal signature container: architectural dark receipt slip with
 * responsive SVG serrated perforation, optional top #9945FF -> #14F195 security
 * band (with compositor sweep when busy), and dashed tear-line with side notches.
 */

import React, { type ReactNode, useEffect, useMemo, useState } from "react";
import { StyleSheet, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { theme } from "../theme";

function buildSawtoothPath(width: number, height: number, edge: "top" | "bottom"): { fill: string; stroke: string } {
  const safeWidth = Math.max(width, 64);
  const toothWidth = 16;
  const teeth = Math.max(8, Math.round(safeWidth / toothWidth));
  const step = safeWidth / teeth;
  const half = step / 2;

  if (edge === "top") {
    let zig = `M 0 ${height}`;
    for (let i = 0; i < teeth; i++) {
      const peakX = (i * step + half).toFixed(2);
      const endX = ((i + 1) * step).toFixed(2);
      zig += ` L ${peakX} 1 L ${endX} ${height}`;
    }
    return {
      fill: `${zig} Z`,
      stroke: zig,
    };
  }

  let zig = `M 0 0`;
  for (let i = 0; i < teeth; i++) {
    const valleyX = (i * step + half).toFixed(2);
    const endX = ((i + 1) * step).toFixed(2);
    zig += ` L ${valleyX} ${height - 1} L ${endX} 0`;
  }
  return {
    fill: `${zig} Z`,
    stroke: zig,
  };
}

function SawtoothEdge({ width, edge }: { width: number; edge: "top" | "bottom" }) {
  const h = theme.sizes.sawtoothHeight;
  const paths = useMemo(() => buildSawtoothPath(width, h, edge), [width, h, edge]);

  return (
    <Svg width={width} height={h} viewBox={`0 0 ${width} ${h}`} style={styles.sawtoothSvg}>
      <Path d={paths.fill} fill={theme.colors.slip} />
      <Path d={paths.stroke} fill="none" stroke={theme.colors.border} strokeWidth={1} />
    </Svg>
  );
}

export interface ReceiptSlipProps {
  children: ReactNode;
  /** Show the single #9945FF -> #14F195 security band at top of slip. */
  showSecurityStripe?: boolean;
  /** Animate a calm sweep along the top security band (e.g. while signing or reading). */
  activeSweep?: boolean;
  /** Play a single critically-damped entrance animation on mount. */
  animateEntrance?: boolean;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
}

export function ReceiptSlip({
  children,
  showSecurityStripe = true,
  activeSweep = false,
  animateEntrance = false,
  style,
  contentStyle,
}: ReceiptSlipProps) {
  const [measuredWidth, setMeasuredWidth] = useState(340);
  const reduced = useReducedMotion();

  const enterOpacity = useSharedValue(animateEntrance ? 0 : 1);
  const enterY = useSharedValue(animateEntrance && !reduced ? theme.motion.enterOffsetY : 0);
  const enterScale = useSharedValue(animateEntrance && !reduced ? theme.motion.enterScale : 1);
  const sweepProgress = useSharedValue(0);

  useEffect(() => {
    if (!animateEntrance) return;
    if (reduced) {
      enterOpacity.set(withTiming(1, { duration: theme.motion.fastDuration }));
      return;
    }
    enterOpacity.set(
      withTiming(1, {
        duration: theme.motion.standardDuration,
        easing: Easing.bezier(...theme.motion.easeOut),
      })
    );
    enterY.set(
      withSpring(0, {
        duration: theme.motion.enterSpringDuration,
        dampingRatio: theme.motion.enterSpringDamping,
      })
    );
    enterScale.set(
      withSpring(1, {
        duration: theme.motion.enterSpringDuration,
        dampingRatio: theme.motion.enterSpringDamping,
      })
    );
  }, [animateEntrance, reduced, enterOpacity, enterScale, enterY]);

  useEffect(() => {
    if (activeSweep && !reduced) {
      sweepProgress.set(0);
      sweepProgress.set(
        withRepeat(
          withTiming(1, {
            duration: theme.motion.sweepDuration,
            easing: Easing.linear,
          }),
          -1,
          false
        )
      );
    } else {
      cancelAnimation(sweepProgress);
      sweepProgress.set(0);
    }
    return () => {
      cancelAnimation(sweepProgress);
    };
  }, [activeSweep, reduced, sweepProgress]);

  const containerAnimStyle = useAnimatedStyle(() => ({
    opacity: enterOpacity.get(),
    transform: [{ translateY: enterY.get() }, { scale: enterScale.get() }],
  }));

  const sweepAnimStyle = useAnimatedStyle(() => {
    const travel = measuredWidth + 96;
    return {
      transform: [{ translateX: -96 + sweepProgress.get() * travel }],
    };
  });

  const handleLayout = (event: LayoutChangeEvent) => {
    const nextW = Math.round(event.nativeEvent.layout.width);
    if (nextW > 0 && Math.abs(nextW - measuredWidth) >= 2) {
      setMeasuredWidth(nextW);
    }
  };

  return (
    <Animated.View style={[containerAnimStyle, style]} onLayout={handleLayout}>
      <SawtoothEdge width={measuredWidth} edge="top" />

      {showSecurityStripe ? (
        <View style={styles.stripeTrack}>
          <LinearGradient
            colors={[theme.colors.accentPurple, theme.colors.accentGreen]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
          {activeSweep && !reduced ? (
            <Animated.View style={[styles.sweepHighlight, sweepAnimStyle]} />
          ) : null}
        </View>
      ) : null}

      <View style={[styles.body, contentStyle]}>{children}</View>

      <SawtoothEdge width={measuredWidth} edge="bottom" />
    </Animated.View>
  );
}

/** Dashed perforation tear-line with semicircular ticket cutout notches on both edges. */
export function ReceiptTearLine({ marginVertical = theme.space.lg }: { marginVertical?: number }) {
  return (
    <View style={[styles.tearRow, { marginVertical }]} accessible={false}>
      <View style={[styles.notch, styles.notchLeft]} />
      <View style={styles.dashTrack}>
        <View style={styles.dashLine} />
      </View>
      <View style={[styles.notch, styles.notchRight]} />
    </View>
  );
}

const styles = StyleSheet.create({
  sawtoothSvg: {
    display: "flex",
  },
  stripeTrack: {
    height: theme.sizes.securityStripeHeight,
    width: "100%",
    overflow: "hidden",
    backgroundColor: theme.colors.accentPurple,
  },
  sweepHighlight: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 88,
    backgroundColor: "rgba(255, 255, 255, 0.58)",
  },
  body: {
    backgroundColor: theme.colors.slip,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: theme.colors.border,
    paddingHorizontal: theme.space.lg,
    paddingVertical: theme.space.lg,
  },
  tearRow: {
    height: theme.sizes.notchRadius * 2,
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: -(theme.space.lg + 1),
  },
  notch: {
    width: theme.sizes.notchRadius,
    height: theme.sizes.notchRadius * 2,
    backgroundColor: theme.colors.bg,
    borderColor: theme.colors.border,
    borderWidth: 1,
  },
  notchLeft: {
    borderLeftWidth: 0,
    borderTopRightRadius: theme.sizes.notchRadius,
    borderBottomRightRadius: theme.sizes.notchRadius,
  },
  notchRight: {
    borderRightWidth: 0,
    borderTopLeftRadius: theme.sizes.notchRadius,
    borderBottomLeftRadius: theme.sizes.notchRadius,
  },
  dashTrack: {
    flex: 1,
    marginHorizontal: theme.space.sm,
    height: 1,
    overflow: "hidden",
    justifyContent: "center",
  },
  dashLine: {
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: theme.colors.dashedDivider,
    marginTop: 1,
  },
});
