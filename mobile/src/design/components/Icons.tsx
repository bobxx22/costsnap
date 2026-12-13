/**
 * Custom crisp vector icons for CostSnap (Thermal Seal).
 * Built with react-native-svg for exact stroke weight and zero icon-font flash.
 */

import React from "react";
import Svg, { Circle, Defs, Line, LinearGradient, Path, Rect, Stop } from "react-native-svg";
import { theme } from "../theme";

interface IconProps {
  size?: number;
  color?: string;
}

/** Brand mark: simplified Receipt in Reticle for headers and splash states. */
export function CostSnapMark({ size = 24 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 28 28" fill="none">
      <Defs>
        <LinearGradient id="csMarkGrad" x1="2" y1="2" x2="26" y2="26" gradientUnits="userSpaceOnUse">
          <Stop offset="0%" stopColor={theme.colors.accentPurple} />
          <Stop offset="100%" stopColor={theme.colors.accentGreen} />
        </LinearGradient>
      </Defs>
      <Path
        d="M3 8V5.5A2.5 2.5 0 0 1 5.5 3H8M20 3h2.5A2.5 2.5 0 0 1 25 5.5V8M3 20v2.5A2.5 2.5 0 0 0 5.5 25H8M20 25h2.5a2.5 2.5 0 0 0 2.5-2.5V20"
        stroke="url(#csMarkGrad)"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M9 7.5h10a1 1 0 0 1 1 1v12l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5-2 1.5v-12a1 1 0 0 1 1-1Z"
        fill={theme.colors.surfaceElevated}
        stroke={theme.colors.textPrimary}
        strokeWidth={1.35}
        strokeLinejoin="round"
      />
      <Line x1="11" y1="11.5" x2="17" y2="11.5" stroke={theme.colors.textSecondary} strokeWidth={1.5} strokeLinecap="round" />
      <Line x1="11" y1="15.5" x2="15.5" y2="15.5" stroke={theme.colors.accentGreen} strokeWidth={2} strokeLinecap="round" />
    </Svg>
  );
}

export function ScanReticleIcon({ size = 20, color = theme.colors.textOnAccent }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx={12} cy={12} r={2.75} fill={color} />
    </Svg>
  );
}

export function ArrowLeftIcon({ size = 20, color = theme.colors.textPrimary }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M19 12H5M11 6l-6 6 6 6"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function CloseIcon({ size = 20, color = theme.colors.textPrimary }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M18 6L6 18M6 6l12 12"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function CheckIcon({ size = 18, color = theme.colors.accentGreen }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M5 12.5l4.5 4.5L19 7.5"
        stroke={color}
        strokeWidth={2.25}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function AlertIcon({ size = 18, color = theme.colors.warning }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx={12} cy={12} r={9.25} stroke={color} strokeWidth={1.85} />
      <Line x1={12} y1={7.5} x2={12} y2={13} stroke={color} strokeWidth={2} strokeLinecap="round" />
      <Circle cx={12} cy={16.5} r={1.15} fill={color} />
    </Svg>
  );
}

export function ExternalLinkIcon({ size = 15, color = theme.colors.accentPurpleText }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M14 5h5v5M19 5l-9 9M10 7H6a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-4"
        stroke={color}
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function CopyIcon({ size = 18, color = theme.colors.textPrimary }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x={9} y={9} width={11} height={11} rx={2} stroke={color} strokeWidth={1.85} />
      <Path
        d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"
        stroke={color}
        strokeWidth={1.85}
        strokeLinecap="round"
      />
    </Svg>
  );
}

export function ShareIcon({ size = 18, color = theme.colors.textOnAccent }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 4v11M7.5 8.5L12 4l4.5 4.5M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function FlashIcon({
  size = 20,
  color = theme.colors.textPrimary,
  active = false,
}: IconProps & { active?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M13 2L4.5 13.5H11.5L10.5 22L19.5 10.5H12.5L13 2Z"
        fill={active ? color : "none"}
        stroke={color}
        strokeWidth={1.85}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {!active ? (
        <Line x1={4} y1={4} x2={20} y2={20} stroke={color} strokeWidth={1.85} strokeLinecap="round" />
      ) : null}
    </Svg>
  );
}

export function FileUploadIcon({ size = 20, color = theme.colors.textPrimary }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"
        stroke={color}
        strokeWidth={1.85}
        strokeLinejoin="round"
      />
      <Path d="M14 3v5h5" stroke={color} strokeWidth={1.85} strokeLinejoin="round" />
      <Path d="M12 16v-5M9.5 13.5L12 11l2.5 2.5" stroke={color} strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function WalletIcon({ size = 18, color = theme.colors.textPrimary }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x={3} y={6} width={18} height={13} rx={2.5} stroke={color} strokeWidth={1.85} />
      <Path d="M16 12.5h5" stroke={color} strokeWidth={1.85} strokeLinecap="round" />
      <Circle cx={16.25} cy={12.5} r={1.25} fill={color} />
    </Svg>
  );
}

export function ChevronRightIcon({ size = 18, color = theme.colors.textMuted }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M9 6l6 6-6 6"
        stroke={color}
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function ReceiptIcon({ size = 20, color = theme.colors.textSecondary }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M6 3h12a1 1 0 0 1 1 1v17l-2.33-1.75L14.33 21 12 19.25 9.67 21 7.33 19.25 5 21V4a1 1 0 0 1 1-1Z"
        stroke={color}
        strokeWidth={1.8}
        strokeLinejoin="round"
      />
      <Line x1={8.5} y1={8.5} x2={15.5} y2={8.5} stroke={color} strokeWidth={1.7} strokeLinecap="round" />
      <Line x1={8.5} y1={12.5} x2={13.5} y2={12.5} stroke={color} strokeWidth={1.7} strokeLinecap="round" />
    </Svg>
  );
}

export function ShieldCheckIcon({ size = 20, color = theme.colors.textOnAccent }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 3l7 3v5.5c0 4.6-3 7.8-7 9.5-4-1.7-7-4.9-7-9.5V6l7-3Z"
        stroke={color}
        strokeWidth={2}
        strokeLinejoin="round"
      />
      <Path
        d="M9 12l2 2 4-4.25"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function MailIcon({ size = 18, color = theme.colors.textPrimary }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x={3} y={5.5} width={18} height={13} rx={2.25} stroke={color} strokeWidth={1.85} />
      <Path
        d="M4 7.5l8 5.5 8-5.5"
        stroke={color}
        strokeWidth={1.85}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** Paper plane, for sending to a linked chat. */
export function SendIcon({ size = 18, color = theme.colors.textPrimary }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M20.5 3.5L10 14M20.5 3.5l-6.5 17-4-6.5-6.5-4 17-6.5Z"
        stroke={color}
        strokeWidth={1.85}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
