/**
 * Tactile pressable wrapper with 120ms UI-thread scale(0.97) feedback.
 * Respects reduced-motion settings, provides generous hitSlop and pressRetentionOffset.
 */

import React, { type ReactNode } from "react";
import { Pressable, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { theme } from "../theme";

const EASE_OUT = Easing.bezier(
  theme.motion.easeOut[0],
  theme.motion.easeOut[1],
  theme.motion.easeOut[2],
  theme.motion.easeOut[3]
);

export interface PressableScaleProps extends Omit<PressableProps, "style" | "children"> {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  scaleTo?: number;
}

export function PressableScale({
  children,
  style,
  contentStyle,
  scaleTo = theme.motion.pressScale,
  disabled,
  onPressIn,
  onPressOut,
  hitSlop = 8,
  pressRetentionOffset = 16,
  ...rest
}: PressableScaleProps) {
  const reduced = useReducedMotion();
  const scale = useSharedValue(1);
  const opacity = useSharedValue(1);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.get() }],
    opacity: opacity.get(),
  }));

  const handlePressIn: PressableProps["onPressIn"] = (event) => {
    if (!disabled) {
      if (reduced) {
        opacity.set(withTiming(0.82, { duration: theme.motion.pressDuration, easing: EASE_OUT }));
      } else {
        scale.set(withTiming(scaleTo, { duration: theme.motion.pressDuration, easing: EASE_OUT }));
      }
    }
    onPressIn?.(event);
  };

  const handlePressOut: PressableProps["onPressOut"] = (event) => {
    if (reduced) {
      opacity.set(withTiming(1, { duration: theme.motion.pressDuration, easing: EASE_OUT }));
    } else {
      scale.set(withTiming(1, { duration: theme.motion.pressDuration, easing: EASE_OUT }));
    }
    onPressOut?.(event);
  };

  return (
    <Pressable
      disabled={disabled}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      hitSlop={hitSlop}
      pressRetentionOffset={pressRetentionOffset}
      style={style}
      {...rest}
    >
      <Animated.View style={[animatedStyle, contentStyle]}>{children}</Animated.View>
    </Pressable>
  );
}
