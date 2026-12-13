# CostSnap Design System — Thermal Seal

Visual direction: **Thermal Seal** (*Architectural Ledger Slip*).
App icon: **Receipt in Reticle** (`assets/icon.svg`, `assets/adaptive-icon.svg`).

## 1. Concept

CostSnap connects a physical receipt to an exact Solana payment at that minute's market rate and seals the proof onchain. Rather than looking like a generic dark crypto wallet with identical rounded cards, the primary artifact on screen is an architectural dark receipt slip: perforated top and bottom edges, a single hairline `#9945FF -> #14F195` security band at the top edge, and a dashed tear-line with ticket notches separating the **locked fiat valuation** from the **onchain evidence**.

Every screen has one clear primary action. The hero screen (`Result`) is legible at arm's length.

## 2. Palette

Strictly anchored to the Solana dark palette:

| Token | Hex / Value | Role |
|---|---|---|
| `bg` | `#000000` | Root canvas stage (OLED black) |
| `surface` | `#0B0B0F` | Secondary containers, rows, inputs |
| `slip` | `#101018` | Thermal Seal receipt slip body |
| `surfaceElevated` | `#161622` | Inset comparison cells, active pills |
| `accentGreen` | `#14F195` | Primary CTA fill (`#000000` label, ~14:1), finality, high-precision (`1m`/`5m`) indicator |
| `accentPurple` | `#9945FF` | Brand gradient start, focus ring, strokes (not small body copy) |
| `accentPurpleText` | `#C99BFF` | Accessible lightened purple for small text and tags on dark surfaces (>= 7:1) |
| `warning` | `#F5B841` | Unsure receipt fields, coarse (`daily`) rate granularity, "Possible match" caution |
| `error` | `#FF5C6C` | Error borders, failed step icons, destructive notices (always paired with text + icon) |
| `textPrimary` | `#FFFFFF` | Primary text and hero figures |
| `textSecondary` | `#A8AAB2` | Supporting metadata and labels |
| `textMuted` | `#747684` | Tertiary attribution and subtle hints |
| `border` | `rgba(255,255,255,0.10)` | Hairlines and slip borders |
| `borderStrong` | `rgba(255,255,255,0.18)` | Interactive outlines and active inputs |

### Gradient Discipline

The signature gradient (`#9945FF -> #14F195`) appears at most **once per viewport**: the `3dp` security stripe along the top edge of the primary receipt slip (or scanning bar during `Reading`). Never apply the gradient to body cards, secondary borders, or every heading.

## 3. Typography

Two families from the Expo template: **Geist** (interface & claims) and **Geist Mono** (every number, rate, currency amount, timestamp, address, and hash).

### Font Registration in App Root

`design/` never loads fonts directly. Register these font weights once in the app root layout using `@expo-google-fonts/geist` and `@expo-google-fonts/geist-mono`:

```ts
import {
  Geist_400Regular,
  Geist_500Medium,
  Geist_600SemiBold,
  Geist_700Bold,
} from "@expo-google-fonts/geist";
import {
  GeistMono_400Regular,
  GeistMono_500Medium,
  GeistMono_600SemiBold,
  GeistMono_700Bold,
} from "@expo-google-fonts/geist-mono";
```

### Scale & Rules

- **Hero figure (`Result` / `Proof`):** `GeistMono_700Bold`, `44sp`, line-height `48`, tracking `-1.6`, `tabular-nums`. Always scales down cleanly (`adjustsFontSizeToFit`) rather than truncating huge figures like `1,234,567.89 UAH`.
- **Display headline (`Home`):** `Geist_700Bold`, `28sp`, line-height `32`, tracking `-0.8`, sentence case.
- **Section title:** `Geist_600SemiBold`, `18sp`, line-height `24`, tracking `-0.3`.
- **Body:** `Geist_400Regular`, `15sp`, line-height `22`.
- **Mono data:** `GeistMono_500Medium` / `GeistMono_600SemiBold`, `13–15sp`, `fontVariant: ["tabular-nums"]`.
- **Currency rule:** The ISO currency or token symbol always sits immediately beside the figure (`1,840.91 UAH`, `44.37 USDC`).
- **No decorative all-caps eyebrows** above every heading; sentence case throughout.

## 4. Spacing, Radii & Android Ergonomics

- **Spacing scale (4dp base):** `4, 8, 12, 16, 20, 24, 32, 40`.
- **Screen horizontal gutter:** `16dp`.
- **Radii:** `0dp` on receipt slip top/bottom serrated edges (perforated silhouette), `8dp` for badges & inset cells, `12dp` for buttons & input rows, `999dp` for status pills.
- **Touch targets:** Every button and icon control is `>= 48dp` (primary CTAs `54dp`, header buttons `48x48dp` with `hitSlop`).
- **Safe areas:** Every screen consumes `useSafeAreaInsets()` from `react-native-safe-area-context` for dark Android system bars and gesture navigation pill clearance.

## 5. Motion & Haptics

Motion follows a mechanical, decisive **Thermal Seal** cadence (critically damped, zero decorative bounce):

- **Press feedback (`PressableScale`):** `scale(0.97)` on press-in over `120ms` (`cubic-bezier(0.23, 1, 0.32, 1)`), committed on release. Runs on the UI thread via Reanimated shared values.
- **Hero slip entrance (`Result`, `Proof`):** Single orchestrated mount reveal (`translateY: 12 -> 0`, `scale: 0.97 -> 1`, `opacity: 0 -> 1`, spring `duration: 300ms`, `dampingRatio: 1.0`).
- **Signing & Reading active sweep:** Compositor-only `translateX` shimmer along the `3dp` top gradient bar while `signing === "awaiting_wallet" | "sending"` or `Reading` is active.
- **Haptics (`expo-haptics`):**
  - Selection change (`Match` candidate tap, quick currency chip): `selectionAsync()`.
  - Shutter capture & receipt lock reveal: `impactAsync(Light)`.
  - Sealed proof mount (`ProofScreen`): `notificationAsync(Success)`.
  - Error banner appearance: `notificationAsync(Error)`.
- **Reduced motion:** Every animated component reads `useReducedMotion()` and degrades translations/sweeps to brief opacity crossfades (or instant static states).

## 6. Honesty & Privacy Rules in UI

- **Price granularity is mandatory:** `GranularityBadge` renders next to every rate (`1-minute price`, `5-minute price`, `Hourly price`, `Daily price`) and visually distinguishes coarse buckets (`hourly`/`daily`) from minute buckets (`1m`/`5m`).
- **CoinGecko attribution:** Shown clearly alongside rate data (`Price data by CoinGecko`).
- **No raw match scores:** `MatchCandidate.score` renders strictly as plain words (`Strong match` for `>= 0.8`, `Possible match` for `>= 0.5`, `Low match` below `0.5`). When no strong match exists, the screen prompts the user to verify manually rather than auto-deciding.
- **Privacy reassurance:** Before signing (`Result`) the interface states plainly what is public on Solana for good (wallet, totals, times, payment, rate and the receipt's SHA-256, never the receipt file) and that CostSnap keeps the receipt file privately as evidence. `Proof` says "Receipt file held by CostSnap" only when the proof's `fileStored` is true.
- **Sample receipts:** Receipts marked `SAMPLE` render an explicit `SAMPLE` tag.
- **Plain, direct errors:** No apologies, no judgmental labels about receipts or people, and never silently disabled controls.
- **Checks are evidence, not verdicts:** The Seeker Genesis Token and the passport or ID check are shown as statuses (icon + words + colour). A passed check is "not a 100% guarantee"; a check made in test mode carries a `Test mode` tag.
- **Quiet destructive actions:** "Disconnect wallet" is a `dangerGhost` button (red label, no fill) at the end of its section, never the first or a large target; the app confirms it. Tapping the connected wallet chip opens Settings; it never disconnects.
- **Unavailable, not hidden:** A server feature that is off (`Account.features`) keeps its controls visible but disabled, with "Not available right now" beside them.
