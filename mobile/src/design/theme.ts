/**
 * CostSnap design tokens — Thermal Seal direction.
 * All components and screens read visual values from this file.
 */

export const theme = {
  colors: {
    bg: "#000000",
    surface: "#0B0B0F",
    slip: "#101018",
    surfaceElevated: "#161622",
    surfaceInset: "#07070C",
    cameraBackdrop: "#050508",

    accentGreen: "#14F195",
    accentGreenDim: "rgba(20, 241, 149, 0.12)",
    accentGreenBorder: "rgba(20, 241, 149, 0.32)",

    accentPurple: "#9945FF",
    accentPurpleText: "#C99BFF",
    accentPurpleDim: "rgba(153, 69, 255, 0.16)",
    accentPurpleBorder: "rgba(153, 69, 255, 0.38)",

    warning: "#F5B841",
    warningDim: "rgba(245, 184, 65, 0.13)",
    warningBorder: "rgba(245, 184, 65, 0.38)",

    error: "#FF5C6C",
    errorDim: "rgba(255, 92, 108, 0.13)",
    errorBorder: "rgba(255, 92, 108, 0.40)",

    textPrimary: "#FFFFFF",
    textSecondary: "#A8AAB2",
    textMuted: "#747684",
    textOnAccent: "#000000",

    border: "rgba(255, 255, 255, 0.10)",
    borderStrong: "rgba(255, 255, 255, 0.18)",
    borderSubtle: "rgba(255, 255, 255, 0.06)",
    dashedDivider: "rgba(255, 255, 255, 0.18)",

    scrim: "rgba(0, 0, 0, 0.72)",
    scrimStrong: "rgba(0, 0, 0, 0.84)",
    gradient: ["#9945FF", "#14F195"] as const,
  },

  fonts: {
    sansRegular: "Geist_400Regular",
    sansMedium: "Geist_500Medium",
    sansSemiBold: "Geist_600SemiBold",
    sansBold: "Geist_700Bold",
    monoRegular: "GeistMono_400Regular",
    monoMedium: "GeistMono_500Medium",
    monoSemiBold: "GeistMono_600SemiBold",
    monoBold: "GeistMono_700Bold",
  },

  type: {
    heroNumber: { fontSize: 42, lineHeight: 48, letterSpacing: -1.6 },
    display: { fontSize: 28, lineHeight: 33, letterSpacing: -0.8 },
    title: { fontSize: 20, lineHeight: 26, letterSpacing: -0.4 },
    subtitle: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2 },
    body: { fontSize: 15, lineHeight: 22, letterSpacing: 0 },
    bodySmall: { fontSize: 13.5, lineHeight: 19, letterSpacing: 0 },
    caption: { fontSize: 12, lineHeight: 16, letterSpacing: 0.1 },
    micro: { fontSize: 11, lineHeight: 15, letterSpacing: 0.2 },
    monoLarge: { fontSize: 18, lineHeight: 24, letterSpacing: -0.4 },
    monoBody: { fontSize: 14, lineHeight: 20, letterSpacing: -0.1 },
    monoSmall: { fontSize: 12, lineHeight: 16, letterSpacing: 0 },
  },

  space: {
    xxs: 4,
    xs: 8,
    sm: 12,
    md: 16,
    lg: 20,
    xl: 24,
    xxl: 32,
    xxxl: 40,
  },

  radius: {
    none: 0,
    xs: 6,
    sm: 8,
    md: 12,
    lg: 16,
    pill: 999,
  },

  sizes: {
    touchMin: 48,
    buttonHeight: 54,
    buttonCompactHeight: 48,
    headerHeight: 52,
    securityStripeHeight: 3,
    sawtoothHeight: 9,
    notchRadius: 10,
    shutterOuter: 76,
    shutterInner: 60,
  },

  motion: {
    pressDuration: 120,
    pressScale: 0.97,
    fastDuration: 180,
    standardDuration: 260,
    enterSpringDuration: 300,
    enterSpringDamping: 1,
    enterScale: 0.97,
    enterOffsetY: 12,
    sweepDuration: 1400,
    easeOut: [0.23, 1, 0.32, 1] as const,
    easeInOut: [0.77, 0, 0.175, 1] as const,
  },
} as const;

export type Theme = typeof theme;
